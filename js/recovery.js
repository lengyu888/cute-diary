import { escapeHtml as esc, formatDate, formatTime } from './constants.js';
import { diaryTime } from './catalog.js';
import { compareLibrary, sameBlob } from './compare.js';
import { getLibrary, getMediaRecord, getDrafts, getSavedBackupHandle, getMeta, applyImportedData, backupKey, summaryOf } from './storage.js';
import { encodeRecord, decodeRecord } from './vault.js';

const when = date => formatDate(date) + ' ' + formatTime(date);
const labels = { added: '新增', same: '相同', conflict: '有差异', copied: '已留副本' };

function compareText(a,b) {
  let first = 0, end = 0;
  while (first < Math.min(a.length,b.length) && a[first] === b[first]) first++;
  while (end < Math.min(a.length,b.length) - first && a[a.length-end-1] === b[b.length-end-1]) end++;
  return esc(a.slice(0,first)) + '<mark>' + esc(a.slice(first,a.length-end)) + '</mark>' + esc(a.slice(a.length-end));
}

function columns(current, incoming, heading, history = false) {
  const block = (d,other,name) => `<section>
    <small>${name} · ${when(d.time ?? d.updatedAt ?? d.date)}</small>
    <strong>${compareText(d.title || '无标题日记',other.title || '无标题日记')}</strong>
    <p>${compareText(d.content || '',other.content || '')}</p>
    <small>${esc(d.tags.map(t => '#' + t).join(' '))}</small>
    ${history ? '' : `<small>${when(diaryTime(d))}　${esc(d.mood)} ${esc(d.weather)} ${d.favorite ? '★' : ''} ${d.pinned ? '置顶' : ''}</small>
      <small>${d.media.length} 个附件 · ${d.pendingMedia?.length || 0} 个待恢复</small>`}
  </section>`;
  return `<div class="compare-cols">${block(current,incoming,'本机')}${block(incoming,current,heading)}</div>`;
}

export async function historyDialog(diary, show) {
  const versions = diary.history || [];
  let selected = 0;
  const result = await show({
    title: '历史版本',
    message: versions.length ? '恢复后先在编辑器预览，保存才生效。仅还原标题、正文和标签，保留当前附件、心情和日期。' :
      '还没有旧版本。修改并保存文字后可在这里查看。保留数量可在「手账 → 草稿与回收站」中调整。',
    mount: versions.length ? root => {
      root.innerHTML = `<label class="review-line">保存时间
        <select id="versionSelect">${versions.map((v,i) => `<option value="${i}">${i+1} · ${when(v.time)}</option>`).join('')}</select>
      </label><div id="historyCompare"></div>`;
      const draw = () => { root.querySelector('#historyCompare').innerHTML = columns(diary,versions[selected],'历史',true); };
      root.querySelector('select').onchange = e => { selected = Number(e.target.value); draw(); };
      draw();
    } : null,
    buttons: [{ label: '关闭', value: false }, ...(versions.length ? [
      { label: '恢复到编辑器', variant: 'btn-primary', value: true }
    ] : [])]
  });
  return result ? versions[selected] : null;
}

function migrationNote(pack) {
  if (!pack) return '';
  return '整库迁移 · ' + [
    pack.drafts && pack.drafts.length + ' 篇草稿', pack.trashIncluded && pack.trash.length + ' 篇回收站日记',
    pack.historyIncluded && '历史', pack.preferences && '偏好'
  ].filter(Boolean).join(' / ') + '。只有整库恢复会应用这些项目，合并只导入选中的已保存日记。';
}

function previewPanel(root, rows, plan, selection, choices, actions, pack) {
  const count = type => rows.filter(row => row.kind === type).length;
  root.innerHTML = `<div class="import-numbers">
    <span>新增 <b>${count('added')}</b></span><span>相同 <b>${count('same') + count('copied')}</b></span>
    <span>差异 <b>${count('conflict')}</b></span><span>可补附件 <b>${plan.repairs}</b></span>
    <span>文件缺失 <b>${plan.missing}</b></span></div>
    <div class="preview-tools">
      <input id="importQuery" class="form-input" type="search" placeholder="按标题或正文查找" aria-label="查找备份日记">
      <select id="importFilter" aria-label="筛选备份内容">
        <option value="">全部</option><option value="conflict">仅差异</option>
        <option value="added">仅新增</option><option value="repair">可补附件</option>
      </select>
    </div>
    <div class="review-line">
      <label><input type="checkbox" id="selectImportRows"> 全选筛选结果</label>
      <button type="button" class="text-action" id="clearSelection">清空选择</button>
      <span id="selectionInfo"></span>
    </div>
    <div id="previewRows"></div><div class="review-line" id="previewPager"></div>
    <p class="backup-note">${migrationNote(pack)}${pack ? '' : '默认保留本机文字，仅补回明确缺失的附件。采用导入版会替换该篇内容及附件。'}</p>`;
  const el = selector => root.querySelector(selector);
  const list = el('#previewRows');
  const select = el('#selectImportRows');
  let filtered = rows, page = 0;
  const size = 12;
  function update() {
    el('#selectionInfo').textContent = '已选 ' + selection.size + ' / ' + rows.length;
    const n = filtered.filter(r => selection.has(r.entry.id)).length;
    select.checked = !!n && n === filtered.length;
    select.indeterminate = !!n && n !== filtered.length;
    actions.querySelector('.btn-primary').disabled = !selection.size;
    const replace = actions.querySelector('.btn-danger');
    if (replace) replace.disabled = selection.size !== rows.length;
  }
  function draw() {
    const visible = filtered.slice(page*size,(page+1)*size);
    list.innerHTML = visible.map(({ entry, kind, diff, repair }, i) =>
      `<article class="preview-item"><div class="preview-row">
        <label><input class="import-row" type="checkbox" ${selection.has(entry.id) ? 'checked' : ''}>
          <span><strong>${esc(entry.title || '无标题日记')}</strong>
          <small>${formatDate(diaryTime(entry))} · ${labels[kind]}${repair.length ? ' · 可补 ' + repair.length + ' 个附件' : ''}</small></span>
        </label>
        ${kind === 'conflict' ? `<select class="resolution" aria-label="差异处理">
          <option value="keep">保留本机</option><option value="use">采用导入版</option>
          <option value="both">两份都留</option></select>` : ''}
        </div>
        <details><summary>${kind === 'conflict' ? '比较' + diff.join('、') : '预览内容'}</summary><div></div></details>
      </article>`).join('') || '<p class="backup-note">没有匹配的日记</p>';
    [...list.children].forEach((node,i) => {
      if (!visible[i]) return;
      const { entry, local, kind } = visible[i];
      const box = node.querySelector('.import-row');
      box.onchange = () => { if (box.checked) selection.add(entry.id); else selection.delete(entry.id); update(); };
      const picker = node.querySelector('.resolution');
      if (picker) {
        picker.value = choices.get(entry.id) || 'keep';
        picker.onchange = () => { choices.set(entry.id,picker.value); box.checked = true; box.onchange(); };
      }
      const details = node.querySelector('details');
      details.ontoggle = () => {
        details.querySelector('div').innerHTML = !details.open ? '' : kind === 'conflict' ?
          columns(local, entry, '导入') : `<p class="preview-content">${esc(entry.content)}</p>`;
        if (details.open) list.scrollTop += node.getBoundingClientRect().top - list.getBoundingClientRect().top;
      };
    });
    const pager = el('#previewPager');
    pager.hidden = filtered.length <= size;
    pager.innerHTML = `<button class="text-action" ${!page ? 'disabled' : ''}>上一页</button>
      ${page+1} / ${Math.ceil(filtered.length/size)}
      <button class="text-action" ${(page+1)*size >= filtered.length ? 'disabled' : ''}>下一页</button>`;
    pager.firstElementChild.onclick = () => { page--; draw(); };
    pager.lastElementChild.onclick = () => { page++; draw(); };
    list.scrollTop = 0;
    update();
  }
  function filter() {
    const q = el('#importQuery').value.trim().toLowerCase();
    const kind = el('#importFilter').value;
    filtered = rows.filter(r => (!kind || kind === r.kind || (kind === 'repair' && r.repair.length)) &&
      (!q || (r.entry.title + '\n' + r.entry.content).toLowerCase().includes(q)));
    page = 0;
    draw();
  }
  select.onchange = () => {
    for (const { entry } of filtered) {
      if (select.checked) selection.add(entry.id);
      else selection.delete(entry.id);
    }
    draw();
  };
  el('#clearSelection').onclick = () => { selection.clear(); draw(); };
  el('#importQuery').oninput = el('#importFilter').onchange = filter;
  draw();
}

export async function verifyBackup(data) {
  const library = await getLibrary();
  const plan = await compareLibrary(data, library, getMediaRecord);
  return { ...plan, revision: library.revision };
}

// 只在内存中按当前库的编码方式试写、克隆和读回，不触碰本机数据或备份状态。
export async function trialRestore(data) {
  const key=backupKey()?.key || null;
  const pack=data.migration;
  const files=new Map();
  async function roundTrip(store,value) {
    const encoded=await encodeRecord(key,store,value);
    if (store==='drafts') encoded.stamp=value.stamp;
    const read=await decodeRecord(key,store,structuredClone(encoded));
    if (read.id!==value.id) throw new Error('读回的记录不一致');
    return read;
  }
  async function checkFile(before,after) {
    if (!after?.blob?.size || before.type!==after.type || before.size!==after.blob.size ||
        !await sameBlob(before.blob,after.blob) || !await sameBlob(before.thumbBlob,after.thumbBlob)) {
      throw new Error('附件读回校验失败');
    }
  }
  for (const file of data.mediaRecords) {
    const restored=await roundTrip('media',file);
    await checkFile(file,restored);
    files.set(restored.id,restored.type);
  }
  const ids=new Set();
  for (const row of [...data.diaries,...(pack?.trash || [])]) {
    const restored=await roundTrip('diaries',row);
    const summary=await roundTrip('summaries',summaryOf(restored));
    if (ids.has(row.id) || restored.content!==row.content || summary.preview!==row.content.slice(0,140) ||
        restored.media.some(m=>files.get(m.id)!==m.type)) throw new Error('日记有重复、正文或附件不完整');
    ids.add(row.id);
  }
  for (const draft of pack?.drafts || []) {
    const result=await roundTrip('drafts',draft);
    const own=new Map(result.records.map(m=>[m.id,m]));
    if (result.fields.content!==draft.fields.content ||
        result.media.some(m=>(own.get(m.id)?.type || files.get(m.id))!==m.type)) throw new Error('草稿或其附件不完整');
    for (const file of draft.records) await checkFile(file,own.get(file.id));
  }
  const workspace=await roundTrip('workspace',{id:'workspace',books:data.books,templates:pack?.templates,writer:pack?.writer});
  const scope=data.volume ? '缺少分卷，仅检查了选中的部分。' : data.light || data.incomplete ?
    '轻量或不完整备份，缺少的附件无法恢复。' : data.singleBook ? '单本试恢复通过。' : '内存试恢复通过。';
  return scope+'可读取 '+data.diaries.length+' 篇日记、'+files.size+' 个附件'+
    (pack ? '、'+(pack.drafts?.length || 0)+' 篇草稿、'+pack.trash.length+' 篇回收站日记、'+
      (workspace.templates?.length || 0)+' 份自定义模板' : '')+'。本机数据未改动。';
}

export async function reviewImport(data, name, ui) {
  const current = await getLibrary();
  const plan = await compareLibrary(data, current, getMediaRecord);
  const selected = new Set(data.diaries.map(d => d.id));
  const choices = new Map();
  const pack = data.migration;
  const binding = ui.secure ? await getMeta('encryptedFile') || {enabled:false} : await getSavedBackupHandle();
  const warnings = [`${name} · ${data.diaries.length} 篇日记，${data.mediaRecords.length} 个附件。`];
  if (data.volume) warnings.push('分卷不全，缺少第 ' + data.missingParts.join('、') + ' 卷。只能合并已选内容，不能整库恢复。');
  if (data.singleBook) warnings.push('单本备份只合并所选日记，不覆盖其他手账。');
  if (data.completeSet) warnings.push('分卷已齐，共 ' + data.completeSet + ' 卷。');
  if (data.light || data.incomplete) warnings.push('这份备份缺少附件，覆盖可能丢失本机照片和视频。');
  if (data.encrypted && !ui.secure) warnings.push('本机未开启加密，导入后将以明文保存。');
  if (binding.enabled) warnings.push(ui.secure ? '导入内容也可能写入已绑定的加密文件。' : '已开启文件同步，导入内容也可能写入绑定的明文文件。');
  const mode = await ui.show({
    title: '导入预览', message: warnings.join('\n'),
    mount: (root, actions) => previewPanel(root, plan.rows, plan, selected, choices, actions, pack),
    buttons: [
      { label: '取消', value: null },
      { label: '合并所选', value: 'merge', variant: 'btn-primary' },
      ...(!data.singleBook && !data.volume ? [{ label: pack ? '整库恢复' : '覆盖全部数据', value: 'replace', variant: 'btn-danger' }] : [])
    ]
  });
  if (!mode) return;
  let pauseSync = false;
  if (mode === 'replace') {
    const drafts = await getDrafts();
    const count = current.diaries.length + current.trash.length;
    const files = new Set([...current.diaries,...current.trash].flatMap(d => d.media.map(m => m.id)));
    const history = [...current.diaries,...current.trash].reduce((n,d) => n + (d.history?.length || 0),0);
    const scope = `将替换本机 ${current.diaries.length} 篇日记和 ${files.size} 个附件，清空回收站 ${current.trash.length} 篇及 ${history} 个历史版本。` +
      (pack?.drafts ? `现有 ${drafts.length} 篇草稿也将被替换。` : '本机草稿保留。') +
      (pack?.preferences ? '将应用迁移文件中的偏好。' : '');
    const special = current.trash.length > 0 || history > 0 || drafts.length > 0;
    if (count || special || binding.enabled || pack) {
      const explanation = special ? '普通备份不含回收站、历史和草稿。安全副本将使用加密整库迁移。' : '建议先下载一份独立完整备份。';
      const safety = await ui.show({
        title: '覆盖前备份本机日记',
        message: scope + '\n' + explanation + (binding.enabled ? '\n继续同步会重写绑定文件。' : ''),
        mount: binding.enabled ? root => {
          root.innerHTML = '<label class="toggle-chip"><input id="pauseImportSync" type="checkbox" checked> 覆盖后暂停自动同步</label>';
          pauseSync = true;
          root.querySelector('input').onchange = e => { pauseSync = e.target.checked; };
        } : null,
        buttons: [
          { label: '取消', value: null },
          ...(current.trash.length ? [{ label: '返回整理回收站', value: 'organize' }] : []),
          { label: '跳过备份', value: 'skip', variant: 'btn-danger' },
          { label: special ? '下载整库安全副本' : '先下载完整备份', value: 'backup', variant: 'btn-primary' }
        ]
      });
      if (safety === 'organize') return ui.organize();
      if (!safety || (safety === 'backup' && !await ui.backup(special))) return;
      if (!await ui.confirm({
        title: '确认覆盖全部数据',
        message: (safety === 'backup' ? '请先确认安全副本已保存到磁盘。\n' : '') + scope +
          '\n将导入 ' + data.diaries.length + ' 篇日记。' + migrationNote(pack) +
          (pauseSync ? '自动同步将暂停。' : binding.enabled ? '将更新绑定文件。' : '') + '此操作无法撤销。',
        confirmLabel: '确认覆盖', danger: true
      })) return;
    }
  }
  if (ui.busy()) throw new Error('请退出编辑再导入');
  for (const row of plan.rows) {
    if (!selected.has(row.entry.id) || ['same','copied'].includes(row.kind) && !row.repair.length) {
      choices.set(row.entry.id, 'skip');
    }
  }
  return ui.lock(() => applyImportedData({
    ...data, mode, choices, expectedRevision: current.revision, expectedDraftRevision: current.draftRevision,
    bindingToken: binding.token ?? null, bindingEnabled: binding.enabled, pauseSync
  })).then(result => ({ result, mode, pauseSync, preferences: mode === 'replace' && pack?.preferences }));
}
