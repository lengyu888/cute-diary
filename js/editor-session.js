import { escapeHtml as esc, generateId, toLocalDateTimeInput } from './constants.js';
import { dayKey, diaryTime } from './catalog.js';
import { getDiary, getMediaRecord } from './storage.js';
import { differences } from './compare.js';

export function offerContinuation({ entries, draft, state, open, notify }) {
  const slot = document.getElementById('continueToday');
  const today = toLocalDateTimeInput(new Date()).slice(0,10);
  if (state.editorOriginal || state.editorDirty || draft.quick || dayKey(draft)!==today) return;
  const rows = entries.filter(d=>dayKey(d)===today).sort((a,b)=>diaryTime(b).localeCompare(diaryTime(a)));
  if (!rows.length) return;
  slot.hidden = false;
  slot.innerHTML = `<div class="edit-line"><strong>今天已写 ${rows.length} 篇</strong>
    <button id="keepBlank">另写一篇</button>
    <button id="resumeToday">继续编辑</button>
    <button id="appendToday">追加时间段</button></div>
    <select id="todayTarget" aria-label="选择今天的日记"></select>`;
  const select = slot.querySelector('select');
  rows.forEach(row=>select.add(new Option(diaryTime(row).slice(11,16)+'　'+(row.title || row.preview || '无标题日记').slice(0,45),row.id)));
  slot.querySelector('#keepBlank').onclick = () => slot.hidden=true;
  for (const btn of slot.querySelectorAll('#resumeToday,#appendToday')) btn.onclick = async () => {
    try {
      const row = await getDiary(select.value);
      if (!slot.isConnected || state.editorDirty || state.saving) return;
      if (!row || row.deletedAt || dayKey(row)!==today || (row.bookId||'main')!==draft.bookId) {
        return notify('这篇日记已变化，请重新打开','warning');
      }
      open(row.id,row);
      const text = document.getElementById('diaryContent');
      if (btn.id==='appendToday') {
        const time = toLocalDateTimeInput(new Date()).slice(11,16);
        text.value += (text.value ? '\n\n' : '') + '【'+time+'】\n';
        text.dispatchEvent(new Event('input',{bubbles:true}));
      }
      document.getElementById('textEnd').click();
      text.scrollIntoView({block:'center'});
    } catch (err) { notify(err.message,'error'); }
  };
}

// 副本使用独立的附件 ID。原文仍在更新时，任何失败都不修改当前编辑器。
export async function independentAttachments(refs, pending, readOriginal) {
  const records = [], media = [];
  for (const ref of refs) {
    const record = pending.get(ref.id) || await (readOriginal || getMediaRecord)(ref.id);
    if (!record?.blob) throw new Error('附件「'+ref.name+'」已不可用，请先复制正文或移除该附件再另存');
    const id = generateId('media');
    media.push({...ref,id});
    records.push({...record,id});
  }
  return {media,records};
}

export async function resolveConflict(show, local, saved) {
  const live = saved && !saved.deletedAt;
  const section = (label,row) => `<section><strong>${label}</strong>
    <h4>${esc(row.title || '无标题日记')}</h4>
    <small>${esc([diaryTime(row),row.mood,row.weather,...row.tags].filter(Boolean).join(' · '))}</small>
    <p>${esc(row.content)}</p><small>${esc(row.media.map(m=>m.caption || m.name).join('、'))}</small></section>`;
  let merged;
  const action = await show({
    title:'这篇日记已在其他页面更改或删除',
    message:live ? '请对照两版。保留两份会把当前版本另存为新日记。' : '原日记已删除，你可以把这里的内容另存为新日记。',
    mount(root) {
      root.innerHTML = `<div class="compare-cols draft-compare">${section('当前编辑',local)}
        ${live ? section('本机已保存',saved) : ''}</div>`;
      if (!live) return;
      const changed = differences(local,saved);
      root.insertAdjacentHTML('beforeend',`<details id="mergeBox"><summary>对照合并 · ${esc(changed.join('、') || '附件或其他信息')}</summary>
        <p>修改下面的合并稿，返回编辑器检查后再保存。沿用当前标题、时间和心情，合并两版的标签与附件。</p>
        <textarea class="form-input" id="mergedText" aria-label="合并正文"></textarea></details>`);
      const area = root.querySelector('textarea');
      merged = area.value = local.content===saved.content ? local.content : [saved.content,local.content].filter(Boolean).join('\n\n');
      area.oninput = () => merged=area.value;
    },
    buttons:[{label:'继续编辑'},...(live?[{label:'合并到编辑器',value:'merge'}]:[]),
      {label:'保留两份',value:'copy',variant:'btn-primary'}]
  });
  return {action,merged};
}
