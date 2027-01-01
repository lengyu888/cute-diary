import { characterCount } from './writing.js';

const get = id => document.getElementById(id);
export function readingTime(count) {
  return count ? '约 ' + Math.ceil(count / 400) + ' 分钟读完' : '';
}

// 原生 textarea 的 setRangeText 在不同浏览器中不能可靠撤销。保留有限的本页历史，
// 连续键入归为一次，粘贴、模板、表情和替换各占一次。关闭编辑器即释放。
export function attachEditTools(text, draft, drafts) {
  get('editTools').innerHTML = `
    <div class="edit-line">
      <button id="undoText" title="撤销 (Ctrl+Z)" disabled>↶ 撤销</button>
      <button id="redoText" title="重做 (Ctrl+Y)" disabled>↷ 重做</button>
      <button id="toggleFind" aria-expanded="false" aria-controls="findBar">查找替换</button>
      <button id="textStart">开头</button><button id="textEnd">末尾</button>
      <small id="readTime"></small>
    </div>
    <div id="findBar" hidden>
      <div class="studio-pair">
        <input class="form-input" id="findText" aria-label="查找正文" placeholder="查找文字">
        <input class="form-input" id="replaceText" aria-label="替换为" placeholder="替换为">
      </div>
      <div class="edit-line">
        <output id="hits"></output>
        <button id="prevHit">上一个</button><button id="nextHit">下一个</button>
        <button id="changeHit">替换</button><button id="changeAll">全部替换</button>
      </div>
    </div>`;
  const undo = [], redo = [];
  let lastKind, lastTime, replaying = false, before;
  const position = () => ({ start:text.selectionStart, end:text.selectionEnd, top:text.scrollTop });
  const snapshot = () => ({ value:text.value, ...position() });
  const display = pos => {
    text.setSelectionRange(pos.start,pos.end);
    if (Number.isFinite(pos.top)) text.scrollTop = pos.top;
  };
  if (draft.position) display(draft.position);
  let last = snapshot();
  const update = () => {
    get('undoText').disabled = !undo.length;
    get('redoText').disabled = !redo.length;
    get('readTime').textContent = readingTime(Number.parseInt(get('charCounter').textContent,10));
    remember();
    // 正文输入、中文组词和撤销只更新命中数，不抢走光标或改变滚动位置。
    if (!get('findBar').hidden) find(false);
  };
  function remember() {
    if (!text.isConnected) return;
    const pos = position();
    const old = draft.position;
    if (old && old.start === pos.start && old.end === pos.end && old.top === pos.top) return;
    draft.position = pos;
    drafts.moved();
  }
  for (const event of ['scroll','select','keyup','pointerup','selectionchange','blur']) {
    text.addEventListener(event,remember);
  }
  function replay(from,to) {
    if (!from.length) return;
    to.push(snapshot());
    const target = from.pop();
    replaying = true;
    text.value = target.value;
    text.focus({preventScroll:true});
    display(target);
    text.dispatchEvent(new Event('input',{bubbles:true}));
    replaying = false;
  }
  get('undoText').onclick = () => replay(undo,redo);
  get('redoText').onclick = () => replay(redo,undo);
  text.addEventListener('beforeinput', e => {
    if (e.cancelable && ['historyUndo','historyRedo'].includes(e.inputType)) {
      e.preventDefault();
      get(e.inputType==='historyUndo'?'undoText':'redoText').click();
    } else before = snapshot();
  });
  text.addEventListener('input', e => {
    const kind = e.inputType, now = Date.now();
    const prev = before?.value === last.value ? before : last;
    const group = kind && kind===lastKind && (kind==='insertCompositionText' ||
      (['insertText','deleteContentBackward','deleteContentForward'].includes(kind) &&
      now-lastTime < 850 && prev.start===last.end && prev.start===prev.end));
    if (!replaying && prev.value!==text.value) {
      if (!group) undo.push(prev);
      while (undo.length > 60 || (undo.length>1 && undo.length * text.value.length > 4000000)) undo.shift();
      redo.length = 0;
    }
    before = null;
    lastKind = kind;
    lastTime = now;
    last = snapshot();
    update();
  });
  text.addEventListener('compositionend',()=>{ lastKind = null; });
  text.addEventListener('keydown', e => {
    if (e.isComposing || !(e.ctrlKey || e.metaKey) || e.altKey) return;
    const key = e.key.toLowerCase();
    if (!['z','y','f'].includes(key)) return;
    e.preventDefault();
    if (key==='f') showFind(true);
    else get(key==='y' || e.shiftKey ? 'redoText' : 'undoText').click();
  });
  const input = get('findText'), replacement = get('replaceText');
  let hits = [], index = 0;
  function find(select = true) {
    hits = [];
    const q = input.value, value = text.value;
    if (q) {
      for (let i=value.indexOf(q); i!==-1; i=value.indexOf(q,i+q.length)) hits.push(i);
    }
    const caret = text.selectionStart;
    index = select ? 0 : Math.max(0,hits.findIndex(i=>i>=caret));
    showHit(false,select);
  }
  function showHit(focus,select = true) {
    const at = hits[index];
    get('hits').value = hits.length ? (index+1)+' / '+hits.length : '0 处';
    for (const id of ['nextHit','prevHit','changeHit','changeAll']) get(id).disabled=!hits.length;
    if (!hits.length || !select) return;
    if (focus) text.focus({preventScroll:true});
    text.setSelectionRange(at,at+input.value.length);
    // 用同宽的文本框测量换行后的选区位置。
    const mirror = text.cloneNode();
    mirror.removeAttribute('id');
    mirror.style.cssText = text.style.cssText + ';position:absolute;visibility:hidden;min-height:0;height:0;overflow:hidden;width:'+text.offsetWidth+'px';
    mirror.value = text.value.slice(0,at)+'\u200b';
    text.after(mirror);
    text.scrollTop = Math.max(0,mirror.scrollHeight - text.clientHeight/2);
    mirror.remove();
    remember();
  }
  function showFind(open) {
    get('findBar').hidden = !open;
    get('toggleFind').setAttribute('aria-expanded',String(open));
    if (!open) return;
    const selected = text.value.slice(text.selectionStart,text.selectionEnd);
    if (selected && !selected.includes('\n')) input.value=selected;
    find();
    input.focus();
    input.select();
  }
  get('toggleFind').onclick = () => showFind(get('findBar').hidden);
  input.oninput = () => find();
  function step(n) {
    if (!hits.length) return;
    const caret = text.selectionStart;
    const selected = caret===hits[index] && text.selectionEnd===caret+input.value.length;
    if (!selected) index = Math.max(0,hits.findIndex(i=>i>=caret));
    if (selected || n < 0) index = (index+n+hits.length)%hits.length;
    showHit(true);
  }
  get('nextHit').onclick = () => step(1);
  get('prevHit').onclick = () => step(-1);
  input.onkeydown = e => { if (e.key==='Enter' && !e.isComposing) showHit(true); };
  function replace(all) {
    if (!hits.length) return;
    const at = hits[index], end = at+replacement.value.length;
    before = snapshot();
    if (all) text.value = text.value.split(input.value).join(replacement.value);
    else text.setRangeText(replacement.value,at,at+input.value.length,'end');
    text.dispatchEvent(new Event('input',{bubbles:true}));
    if (!all && hits.length) {
      index = Math.max(0,hits.findIndex(i=>i>=end));
      showHit(true);
    }
  }
  get('changeHit').onclick = () => replace(false);
  get('changeAll').onclick = () => replace(true);
  for (const id of ['textStart','textEnd']) get(id).onclick = () => {
    const end = id==='textEnd', n = end ? text.value.length : 0;
    text.focus();
    display({start:n,end:n,top:end?text.scrollHeight:0});
    remember();
  };
  update();
}

export function readingProgress(root, diary, spread) {
  const body = root.querySelector('.view-content');
  const progress = get('readProgress');
  const count = characterCount(diary.content || '');
  get('readingNote').textContent = count ? count+' 字 · '+readingTime(count) : '';
  function update() {
    const wide = spread.matches;
    const box = body.getBoundingClientRect();
    const top = wide ? root.getBoundingClientRect().top : 0;
    const height = wide ? root.clientHeight : window.innerHeight;
    progress.hidden = box.height <= height;
    progress.value = Math.max(0,Math.min(1,(top+height-box.top)/box.height));
  }
  update();
  // 窗口跨过双页断点时，滚动容器会在内页和整个窗口之间变化。
  root.addEventListener('scroll',update,{passive:true});
  window.addEventListener('scroll',update,{passive:true});
  window.addEventListener('resize',update);
  return () => {
    root.removeEventListener('scroll',update);
    window.removeEventListener('scroll',update);
    window.removeEventListener('resize',update);
  };
}
