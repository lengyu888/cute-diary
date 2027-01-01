import { escapeHtml as esc } from './constants.js';
import { diaryTime, dayKey } from './catalog.js';
import { backupSnapshot } from './storage.js';
import { writeZip } from './zip.js';

const title = row => row.title.trim() || '无标题日记';
const stamp = row => diaryTime(row).replace('T',' ');
const md = value => String(value).replace(/([\\`*_{}\[\]()<>#+.!|~&-])/g,'\\$1');
const caption = row => [stamp(row), row.mood, row.weather, ...row.tags.map(t=>'#'+t)].filter(Boolean).join('　');

async function markdown(rows, files, heading) {
  async function* entries() {
    const lines = ['# '+md(heading), ''];
    const paths = new Map();
    for (const [id,rec] of files) {
      const ext = rec.blob.type.split('/')[1]?.split(';')[0] || '';
      const path = 'media/' + (paths.size+1) + '.' + (/^[a-z0-9]{2,8}$/i.test(ext) ? ext : 'bin');
      paths.set(id,path);
      yield [path,rec.blob];
    }
    for (const d of rows) {
      lines.push('## '+md(title(d)), '', md(caption(d)), '', md(d.content).replaceAll('\n','  \n'), '');
      for (const ref of d.media) {
        const label = md(ref.caption || ref.name || '附件');
        lines.push((ref.type==='image'?'!':'')+'['+label+']('+paths.get(ref.id)+')','');
      }
    }
    yield ['diary.md',new Blob([lines.join('\n')])];
  }
  const parts = [];
  await writeZip(entries(),bytes=>parts.push(bytes));
  return new Blob(parts,{type:'application/zip'});
}

function preview(rows, files, heading, book) {
  const panel = document.createElement('section');
  panel.id='printBook';
  panel.className='modal active';
  panel.setAttribute('role','dialog');
  panel.setAttribute('aria-modal','true');
  panel.setAttribute('aria-label','成册预览');
  const urls = new Map();
  function figure(ref) {
    const file = files.get(ref.id);
    if (ref.type==='audio') return `<figure><figcaption>录音 · ${esc(ref.name)}（原件见 Markdown 附件）</figcaption></figure>`;
    const video = ref.type === 'video';
    const blob = video ? file.thumbBlob : file.blob;
    if (blob && !urls.has(ref.id)) urls.set(ref.id,URL.createObjectURL(blob));
    return `<figure>${blob ? `<img alt="" src="${urls.get(ref.id)}">`:''}
      <figcaption>${video?'视频 · ':''}${esc(ref.caption || ref.name)}${video?'（原件见 Markdown 附件）':''}</figcaption></figure>`;
  }
  panel.innerHTML = `<nav><button class="btn btn-paper btn-sm" id="closePrint">返回</button>
    <button id="doPrint" class="btn btn-primary btn-sm" disabled>正在排版…</button></nav>
    <div class="print-paper"><header class="print-cover"><span>${esc(book.cover)}</span>
      <h1>${esc(heading)}</h1><p>${dayKey(rows[0])} — ${dayKey(rows.at(-1))}　共 ${rows.length} 篇</p></header>
    <section class="print-index"><h2>目录</h2>${rows.map((d,i)=>`<p><span>${dayKey(d)}</span>${i+1}. ${esc(title(d))}</p>`).join('')}</section>
    ${rows.map((d,i)=>`<article><h2>${i+1}. ${esc(title(d))}</h2><small>${esc(caption(d))}</small>
      <p>${esc(d.content)}</p>${d.media.map(figure).join('')}</article>`).join('')}</div>`;
  const close = () => {
    panel.remove();
    urls.forEach(url=>URL.revokeObjectURL(url));
    window.removeEventListener('keydown',key,true);
    document.getElementById('settingsModal').inert = false;
    document.getElementById('previewBook')?.focus();
  };
  function key(e) {
    if (e.key==='Escape') { e.stopImmediatePropagation(); close(); }
    if (e.key==='Tab') {
      e.preventDefault();
      e.stopImmediatePropagation();
      const buttons = [...panel.querySelectorAll('button:enabled')];
      (buttons.find(btn=>btn!==document.activeElement) || buttons[0]).focus();
    }
  }
  document.getElementById('settingsModal').inert = true;
  document.body.append(panel);
  window.addEventListener('keydown',key,true);
  panel.querySelector('#closePrint').onclick=close;
  panel.querySelector('#closePrint').focus();
  const print = panel.querySelector('#doPrint');
  Promise.all([...panel.querySelectorAll('img')].map(img=>img.decode().catch(()=>{
    img.replaceWith('图片无法解码，请检查原件');
  }))).then(()=>{
    print.disabled=false;
    print.textContent='打印 / 保存 PDF';
  });
  print.onclick=()=>window.print();
}

export function renderPublication(body, book, rows, { confirm, download, notify, active }) {
  const years = [...new Set(rows.map(d=>dayKey(d).slice(0,4)))].sort().reverse();
  const tags = [...new Set(rows.flatMap(d=>d.tags))].sort();
  body.innerHTML = `<h3>${esc(book.name)} · 年度成册</h3>
    <div class="studio-fields"><div class="studio-pair">
      <label>年份<select id="editionYear">${years.map(y=>`<option>${y}</option>`).join('')}<option value="">全部年份</option></select></label>
      <label>标签<select id="editionTag"><option value="">全部标签</option>${tags.map((t,i)=>`<option value="${i}">${esc(t)}</option>`).join('')}</select></label></div>
      <label class="studio-check"><input type="checkbox" id="editionFavorite"> 只收录收藏</label></div>
    <div id="editionSummary"></div><p class="studio-hint">本册已保存日记，排除草稿、回收站和历史。打印使用照片与视频封面，Markdown 包含原始附件。两种格式均为明文。</p>
    <div class="backup-btn-row"><button class="btn btn-primary btn-sm" id="previewBook">成册预览与打印</button>
    <button class="btn btn-paper btn-sm" id="markdownBook">Markdown 与原附件</button></div>`;
  const get = id=>body.querySelector('#'+id);
  const options=body.querySelector('.studio-fields');
  const print = get('previewBook'), mdButton = get('markdownBook');
  let selection, heading;
  function update() {
    const year=get('editionYear').value;
    const tag=tags[get('editionTag').value];
    const favorite=get('editionFavorite').checked;
    selection=rows.filter(d=>(!year || dayKey(d).startsWith(year)) && (!tag || d.tags.includes(tag)) && (!favorite || d.favorite));
    heading=[book.name, year && year+' 年',tag && '#'+tag,favorite && '收藏'].filter(Boolean).join(' · ');
    print.disabled=mdButton.disabled=!selection.length;
    get('editionSummary').textContent=heading+'　共 '+selection.length+' 篇 · '+selection.reduce((n,d)=>n+d.media.length,0)+' 个附件';
  }
  options.onchange=update;
  update();
  async function publish(asText) {
    const ids=new Set(selection.map(d=>d.id));
    const label=heading;
    if (!await confirm({title:'确认生成明文内容',message:get('editionSummary').textContent+
      '\n文件不受日记本密码保护。请只保存到可信的位置，分享前检查正文与附件。',confirmLabel:asText?'导出明文 ZIP':'开始排版'})) return;
    print.disabled=mdButton.disabled=true;
    try {
      const data=await backupSnapshot(true,null,book.id);
      const selected=data.diaries.filter(d=>ids.has(d.id)).sort((a,b)=>diaryTime(a).localeCompare(diaryTime(b)));
      const only=new Set(selected.flatMap(d=>d.media.map(m=>m.id)));
      const files=new Map();
      for await (const rec of data.attachments({only})) files.set(rec.id,rec);
      if (files.size!==only.size || selected.some(d=>d.pendingMedia?.length)) throw new Error('所选日记有附件缺失，请先补回');
      if (!active(data.revision) || selected.length!==ids.size) throw new Error('内容已变化，请重新选择');
      if (asText) {
        const blob=await markdown(selected,files,label);
        if (active(data.revision) && print.isConnected) download(blob,'cute_diary_markdown.zip');
      } else if (print.isConnected) preview(selected,files,label,book);
    } catch(err) { notify(err.message,'error'); }
    finally { if (print.isConnected) update(); }
  }
  print.onclick=()=>publish(false);
  mdButton.onclick=()=>publish(true);
}
