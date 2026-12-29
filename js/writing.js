import { escapeHtml as esc, toLocalDateTimeInput } from './constants.js';
import { bookId, diaryTime } from './catalog.js';

const el = id => document.getElementById(id);

async function lookUp(show, entries, getDiary, text) {
  const selection = [text.selectionStart,text.selectionEnd,text.selectionDirection];
  const top = text.scrollTop;
  await show({
    title:'翻查本册', message:'只读查看已保存的日记，关闭后继续书写。',
    mount(root) {
      root.innerHTML = `<div class="studio-fields"><input type="search" class="form-input" id="referenceSearch"
        placeholder="按标题、标签或日期查找" aria-label="查找旧文">
        <select id="referenceSelect" aria-label="选择日记"></select>
        <div id="referenceText" tabindex="0"></div></div>`;
      const query=el('referenceSearch'), select=el('referenceSelect'), view=el('referenceText');
      let request=0;
      const read = async () => {
        const current=++request;
        view.textContent=select.value ? '正在翻页…' : '没有找到匹配的日记';
        if (!select.value) return;
        try {
          const row=await getDiary(select.value);
          if (current!==request || !view.isConnected) return;
          view.textContent=row && !row.deletedAt && bookId(row)===bookId(entries.find(d=>d.id===select.value))
            ? row.content || '这篇没有正文' : '日记已变化，请重新打开';
          view.scrollTop=0;
        } catch(err){view.textContent=err.message;}
      };
      select.onchange=read;
      query.oninput=()=>{
        const q=query.value.trim().toLowerCase();
        const matching=entries.filter(d=>[d.title,diaryTime(d),...d.tags].some(v=>(v || '').toLowerCase().includes(q)));
        select.replaceChildren(...matching.map(d=>new Option(diaryTime(d).slice(0,10)+'　'+(d.title||'无标题日记'), d.id)));
        read();
      };
      query.oninput();
    },
    buttons:[{label:'继续书写',variant:'btn-primary'}]
  });
  if (text.isConnected) {
    text.focus({preventScroll:true});
    text.setSelectionRange(...selection);
    text.scrollTop=top;
  }
}

export function attachWriting({ draft, books, show, workspace, saveWorkspace, changed, save, alert, entries, getDiary }) {
  const text = el('diaryContent');
  const date = el('diaryDate');
  const bar = el('writingTools');
  const settings = { size: 17, leading: 1.9 };
  try {
    const saved = JSON.parse(localStorage.getItem('diary-type'));
    if ([15,17,19,22,26].includes(saved?.size)) settings.size = saved.size;
    if ([1.5,1.9,2.3].includes(saved?.leading)) settings.leading = saved.leading;
  } catch { /* 浏览器禁用偏好存储 */ }
  const options = (values, value, unit) => values.map(x =>
    `<option value="${x}" ${x===value?'selected':''}>${x}${unit}</option>`).join('');
  bar.innerHTML = `<button id="focusWriting" aria-pressed="false" type="button" class="text-action">专注</button>
    <select id="writerSize" aria-label="正文字号">${options([15,17,19,22,26],settings.size,' px')}</select>
    <select id="writerLeading" aria-label="正文行距">${options([1.5,1.9,2.3],settings.leading,' 倍')}</select>
    <button class="text-action" id="writerTemplate" type="button">模板</button>
    <select id="editorBook" aria-label="所属手账">${books.map(b=>`<option value="${esc(b.id)}">${esc(b.name)}</option>`).join('')}</select>`;
  el('editorBook').value = bookId(draft);
  el('editorBook').onchange = e => { draft.bookId = e.target.value; changed(); };
  const format = () => {
    text.style.fontSize = settings.size + 'px';
    text.style.lineHeight = String(settings.leading);
    text.style.backgroundSize = '100% ' + settings.leading + 'em';
  };
  format();
  el('writerSize').onchange = el('writerLeading').onchange = () => {
    settings.size = Number(el('writerSize').value);
    settings.leading = Number(el('writerLeading').value);
    format();
    try { localStorage.setItem('diary-type', JSON.stringify(settings)); } catch { /* 仅当前页生效 */ }
  };
  el('focusWriting').onclick = e => {
    const on = document.body.classList.toggle('writing-focus');
    e.currentTarget.setAttribute('aria-pressed', String(on));
    e.currentTarget.textContent = on ? '退出专注' : '专注';
    text.focus({ preventScroll: true });
    text.scrollIntoView({ block: 'nearest' });
  };
  el('writerTemplate').onclick = async () => {
    const items = workspace().templates;
    let name, body, index;
    const result = await show({
      title: '书写模板', message: '保存为纯文本模板，或在光标处插入内容。模板保存在本机，整库迁移时可随偏好带走。',
      mount(root,buttons) {
        root.innerHTML = `<div class="studio-fields"><label>我的模板<select id="templateSelect"><option value="-1">新建模板</option>
          ${items.map((t,i)=>`<option value="${i}">${esc(t.name)}</option>`).join('')}</select></label>
          <input id="templateName" class="form-input" maxlength="40" placeholder="模板名称" aria-label="模板名称">
          <textarea id="templateBody" class="form-input" placeholder="今天发生了什么？" aria-label="模板正文"></textarea></div>`;
        const pick = el('templateSelect');
        const read = () => {
          index = Number(pick.value);
          name = el('templateName').value;
          body = el('templateBody').value;
          buttons.children[1].disabled = index < 0;
          buttons.children[2].disabled = !name.trim() || !body.trim();
          buttons.children[3].disabled = !body.trim();
        };
        pick.onchange = () => {
          el('templateName').value = items[pick.value]?.name || '';
          el('templateBody').value = items[pick.value]?.text || '';
          read();
        };
        root.querySelector('.studio-fields').oninput = read;
        if (items.length) pick.value = '0';
        pick.onchange();
      },
      buttons: [{ label:'取消' },{ label:'删除', value:'remove' },{ label:'保存模板', value:'store',variant:'btn-paper' },
        { label:'插入正文',value:'insert',variant:'btn-primary' }]
    });
    if (!result || !text.isConnected) return;
    if (result === 'insert') {
      text.setRangeText(body, text.selectionStart, text.selectionEnd, 'end');
      text.dispatchEvent(new Event('input'));
      text.focus();
      return;
    }
    const templates = items.slice();
    if (result === 'remove') templates.splice(index,1);
    else templates[index < 0 ? items.length : index] = { name: name.trim(), text: body };
    try {
      await saveWorkspace({ templates });
      alert(result === 'remove' ? '模板已删除' : '模板已保存');
    } catch (err) { alert(err.message,'error'); }
  };
  date.value = diaryTime(draft);
  const fix = el('fixLocalDate');
  fix.hidden = !!draft.localDate;
  fix.onclick = () => {
    draft.localDate = date.value || toLocalDateTimeInput(draft.date);
    fix.hidden = true;
    changed();
  };
  date.addEventListener('change', () => {
    if (date.value && date.validity.valid) {
      draft.localDate = date.value;
      fix.hidden = true;
    }
  });
  el('lookUp').onclick = () => lookUp(show,entries(),getDiary,text);
  el('mobileSave').onclick = save;
}

export function trackKeyboard() {
  const viewport = window.visualViewport;
  const update = () => {
    const inset = viewport ? Math.max(0, innerHeight - viewport.height - viewport.offsetTop) : 0;
    document.documentElement.style.setProperty('--keyboard-gap', Math.round(inset) + 'px');
  };
  viewport?.addEventListener('resize',update);
  viewport?.addEventListener('scroll',update);
  update();
}
