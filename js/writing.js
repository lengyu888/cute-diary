import { escapeHtml as esc, toLocalDateTimeInput } from './constants.js';
import { bookId, diaryTime } from './catalog.js';
import { nextPrompt } from './prompts.js';
import { pickTemplate } from './template-picker.js';
import { pickEmoji } from './emoji-picker.js';
import { displayPreferences, saveDisplayPreferences } from './writer-prefs.js';

const el = id => document.getElementById(id);
const segments = typeof Intl.Segmenter==='function' ? new Intl.Segmenter('zh') : null;

// 忽略空白；带肤色、变体或连接符的组合表情按一个字计数。
export function characterCount(text) {
  if (!/[^\x00-\x7f\u3000-\u9fff]/.test(text)) return text.replace(/\s/g,'').length;
  if (!segments) return Array.from(text.replace(/\s/g,'')).length;
  let count = 0;
  for (const {segment} of segments.segment(text)) if (segment.trim()) count++;
  return count;
}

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
  // 保留选中文字，在选区末尾插入。弹窗里连续点表情时不唤起软键盘。
  function insert(value, questions = false) {
    if (!text.isConnected) return;
    const firstQuestion = questions && !text.value;
    const pos = text.selectionEnd;
    text.dispatchEvent(new Event('beforeinput'));
    text.setRangeText(value,pos,pos,'end');
    text.dispatchEvent(new Event('input',{bubbles:true}));
    if (firstQuestion) {
      const start = text.value.indexOf('\n') + 1;
      text.setSelectionRange(start,start);
      text.scrollTop = 0;
      displayHint(false);
    }
  }
  const focusText = () => {
    if (!text.isConnected || document.querySelector('.modal.active,dialog[open]')) return;
    text.focus({preventScroll:true});
    text.scrollIntoView({block:'nearest'});
  };
  let saving = false, preferred;
  async function pick(picker) {
    if (saving) return;
    const initial = workspace();
    const book = books.find(b => b.id===bookId(draft)) || {id:bookId(draft),name:'当前手账'};
    const {writer, templates, notice, selectedId} = await picker({show,initial,book,insert,preferred});
    if (picker===pickTemplate) preferred=selectedId;
    if (!text.isConnected) return;
    focusText();
    if (!notice && JSON.stringify(writer)===JSON.stringify(initial.writer)) return;
    saving = true;
    try {
      if (initial!==workspace()) throw new Error('其他页面修改了手账，请重新打开面板再试');
      await saveWorkspace(templates ? { writer,templates } : { writer });
      if (notice) alert(notice,'success');
    } catch (err) {
      alert('书写设置未保存，'+err.message,'warning');
    } finally { saving=false; }
  }
  el('writerTemplate').onclick = () => pick(pickTemplate);
  el('writerEmoji').onclick = () => pick(pickEmoji);

  const hint = el('writingPrompt'), promptText = el('promptText');
  function suggest() {
    promptText.textContent = nextPrompt(draft.mood,promptText.textContent);
  }
  let quiet = !!displayPreferences().hidePrompts;
  const auto = el('autoPrompt');
  auto.checked = !quiet;
  auto.onchange = () => {
    quiet = !auto.checked;
    saveDisplayPreferences({hidePrompts:quiet});
    displayHint(!quiet);
  };
  function displayHint(open) {
    hint.hidden = !open;
    el('showPrompt').hidden = open;
    if (open) suggest();
  }
  el('showPrompt').onclick = () => displayHint(true);
  el('hidePrompt').onclick = () => displayHint(false);
  el('nextPrompt').onclick = suggest;
  el('usePrompt').onclick = () => {
    insert(promptText.textContent+'\n');
    displayHint(false);
    focusText();
  };
  el('clearStarter').onclick = () => {
    text.dispatchEvent(new Event('beforeinput'));
    text.value = '';
    text.dispatchEvent(new Event('input',{bubbles:true}));
    displayHint(!quiet);
    focusText();
  };
  displayHint(!text.value && !quiet && !draft.quick);
  const count = () => { el('charCounter').textContent = characterCount(text.value)+' 字'; };
  count();
  text.addEventListener('input',()=>{
    el('clearStarter').hidden = true;
    count();
  });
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
  return suggest;
}

export function trackKeyboard() {
  const viewport = window.visualViewport;
  let frame;
  const update = () => {
    const inset = viewport ? Math.max(0, innerHeight - viewport.height - viewport.offsetTop) : 0;
    document.documentElement.style.setProperty('--view-height', Math.round(viewport?.height || innerHeight)+'px');
    document.documentElement.style.setProperty('--view-top', Math.round(viewport?.offsetTop || 0)+'px');
    document.documentElement.style.setProperty('--keyboard-gap', Math.round(inset) + 'px');
  };
  function revealInput() {
    update();
    if (!viewport || viewport.scale!==1 || innerWidth>=1024 || innerHeight-viewport.height<100) return;
    cancelAnimationFrame(frame);
    frame=requestAnimationFrame(()=>{
      const input=document.activeElement;
      if (!input?.matches('#editorPage input, #diaryContent, #findBar input') || document.querySelector('.modal.active')) return;
      const rect=input.getBoundingClientRect();
      const top=viewport.offsetTop+10;
      const bottom=viewport.offsetTop+viewport.height-70;
      if (rect.top<top) window.scrollBy(0,rect.top-top);
      else if (rect.bottom>bottom) window.scrollBy(0,Math.min(rect.top-top,rect.bottom-bottom));
    });
  }
  viewport?.addEventListener('resize',revealInput);
  document.addEventListener('focusin',revealInput);
  viewport?.addEventListener('scroll',update);
  update();
}
