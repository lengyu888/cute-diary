import { escapeHtml as esc, generateId, formatFileSize as size } from './constants.js';
import { bookId, covers, themes, dayKey } from './catalog.js';
import { getMediaObjectUrl } from './media.js';

const themesList = Object.entries(themes).map(([k,v])=>`<option value="${k}">${v}</option>`).join('');

export function renderShelf(body, { books, active, rows, select, edit, exportBook, notify }) {
  const current = books.find(b => b.id === active);
  body.innerHTML = `<div class="review-line"><h3>我的书架</h3><button class="btn btn-primary btn-sm" id="newBook">新建手账</button></div>
    <p class="studio-hint">每本有独立封面、纸页与筛选条件。所有手账共用本机密码、草稿箱与回收站。</p>
    <div class="shelf">${books.map((b,i)=>`<button class="book-cover" data-book-index="${i}" data-theme="${b.theme}" aria-pressed="${b.id===active}">
      <span class="book-seal">${b.cover}</span><strong>${esc(b.name)}</strong>
      <small>${rows.filter(d=>bookId(d)===b.id).length} 篇　${b.id===active?'正在阅读':'翻开 →'}</small>
    </button>`).join('')}</div>
    <div class="review-line"><strong class="current-book">${esc(current.name)}</strong>
      <button class="text-action" id="editBook">编辑封面</button><button class="text-action" id="exportBook">仅导出这本</button></div>
    <div id="bookForm"></div>`;
  body.querySelectorAll('[data-book-index]').forEach(btn=>btn.onclick=()=>select(books[btn.dataset.bookIndex].id));
  body.querySelector('#exportBook').onclick=()=>exportBook(current);
  function form(item) {
    const root = body.querySelector('#bookForm');
    root.innerHTML = `<form class="studio-fields"><label>书名<input id="bookName" required maxlength="48" value="${esc(item?.name || '')}" placeholder="如，旅行手记"></label>
      <div class="studio-pair"><label>封面印章<select id="bookCover">${covers.map(c=>`<option>${c}</option>`).join('')}</select></label>
      <label>纸页主题<select id="bookTheme">${themesList}</select></label></div>
      <button class="btn btn-primary" id="saveBook">${item?'保存封面':'创建并翻开'}</button></form>`;
    const find = id => root.querySelector('#'+id);
    find('bookTheme').value = item?.theme || 'ivory';
    find('bookCover').value = item?.cover || '山';
    find('bookName').focus();
    root.querySelector('form').onsubmit = async e => {
      e.preventDefault();
      const name = find('bookName').value.trim();
      if (!name || books.some(b=>b.name===name && b.id!==item?.id)) return notify('请使用一个尚未使用的书名','warning');
      find('saveBook').disabled = true;
      try {
        const book = { id:item?.id || generateId('book'), name, cover:find('bookCover').value, theme:find('bookTheme').value };
        await edit(item ? books.map(b=>b.id===item.id?book:b) : [...books,book], book.id);
      } catch (err) { notify(err.message,'error'); }
      finally { if (root.isConnected) find('saveBook').disabled = false; }
    };
  }
  body.querySelector('#newBook').onclick = () => form(null);
  body.querySelector('#editBook').onclick = () => form(current);
}

export function renderAlbum(body, rows, open) {
  const stats = new Map(), seen = new Set(), refs = [];
  const months = new Set();
  let total = 0;
  for (const diary of [...rows].sort((a,b)=>dayKey(a).localeCompare(dayKey(b)))) {
    const month = dayKey(diary).slice(0,7), year = month.slice(0,4);
    for (const m of diary.media) {
      months.add(month);
      refs.push({ m, diary, month });
      if (seen.has(m.id)) continue;
      seen.add(m.id);
      const yearStats = stats.get(year) || { image:0, video:0, audio:0 };
      yearStats[m.type] += Number(m.size) || 0;
      stats.set(year,yearStats);
      total += Number(m.size) || 0;
    }
  }
  body.innerHTML = `<div class="review-line"><h3>本册相册</h3><strong>${seen.size} 个附件 · ${size(total)}</strong></div>
    ${!refs.length ? '<p>给本册的日记添加照片、视频或录音后，就能在这里按月翻看。</p>' : `
    <table class="studio-table"><thead><tr><th>年份</th><th>照片</th><th>视频</th><th>录音</th></tr></thead>
    <tbody>${[...stats].reverse().map(([y,s])=>`<tr><td>${y}</td><td>${size(s.image)}</td><td>${size(s.video)}</td><td>${size(s.audio)}</td></tr>`).join('')}</tbody></table>
    <p class="studio-hint">按原件大小统计，共享附件归入首次出现的年份。点击缩略图可回到原日记。</p>
    <div class="studio-fields"><div class="studio-pair">
      <select id="albumMonth" aria-label="选择月份"><option value="">所有月份</option>${[...months].reverse().map(m=>`<option>${m}</option>`).join('')}</select>
      <select id="albumType" aria-label="附件类型"><option value="">全部附件</option><option value="image">照片</option><option value="video">视频</option><option value="audio">录音</option></select>
    </div><label class="studio-check"><input type="checkbox" id="albumLarge"> 只看大文件（≥ 10 MB）</label></div>
    <div class="album-strip"></div><button class="text-action" id="albumMore">继续浏览</button>`}`;
  if (!refs.length) return;
  const find = id => body.querySelector('#'+id);
  const grid = body.querySelector('.album-strip');
  const more = find('albumMore');
  let page, matches;
  function draw() {
    const group = matches.slice(page*24, ++page*24);
    for (const { m, diary, month } of group) {
      const btn = document.createElement('button');
      btn.innerHTML = `<span>${m.type==='video'?'▶ 视频':m.type==='audio'?'🎙️ 录音':'照片'}</span><small>${month} · ${size(m.size)}</small>
        <strong>${esc(diary.title || m.name)}</strong>`;
      btn.title = m.caption || m.name || '';
      btn.onclick = () => open(diary.id);
      grid.append(btn);
      if (m.type==='audio') continue;
      getMediaObjectUrl(m.id,{thumb:true}).then(url=>{
        if (!url || !btn.isConnected) return;
        const img = new Image();
        img.src = url;
        img.alt = m.name || '附件';
        img.loading = 'lazy';
        btn.firstElementChild.prepend(img);
      }).catch(()=>{btn.firstElementChild.textContent='附件不可用';});
    }
    more.hidden = page*24>=matches.length;
    if (!matches.length) grid.textContent='没有符合条件的附件';
  }
  function filter() {
    page = 0;
    grid.replaceChildren();
    const type = find('albumType').value, month = find('albumMonth').value, large = find('albumLarge').checked;
    matches = refs.filter(r=>(!type || r.m.type===type) && (!month || r.month===month) && (!large || r.m.size>=10*1024**2))
      .sort((a,b)=>large ? b.m.size-a.m.size : dayKey(b.diary).localeCompare(dayKey(a.diary)));
    draw();
  }
  body.querySelector('.studio-fields').onchange = filter;
  more.onclick = draw;
  filter();
}
