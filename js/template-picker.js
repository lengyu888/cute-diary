import { escapeHtml as esc, generateId } from './constants.js';
import { templates } from './prompts.js';
import { rememberItem, toggleItem, writerPrefs } from './writer-prefs.js';

export function startingTemplate(workspace, book) {
  const id = workspace.writer?.defaults[book];
  return [...templates,...workspace.templates].find(item => item.id === id);
}

async function editTemplate(show, item) {
  const editing = item && !item.group;
  let name = editing ? item.name : item ? item.name + '（副本）' : '';
  let text = item?.text || '';
  const result = await show({
    title:editing ? '编辑模板' : item ? '另存为我的模板' : '新建模板',
    message:'自定义模板保存在本机。换设备时，在整库迁移中勾选「主题、模板和偏好」。',
    mount(root,buttons) {
      root.innerHTML = `<div class="studio-fields">
        <label>模板名称<input id="templateName" class="form-input" maxlength="40" placeholder="例如，周末小记"></label>
        <label>模板正文<textarea id="templateBody" class="form-input" placeholder="想给自己留几个什么问题？"></textarea></label>
      </div>`;
      const title = root.querySelector('input'), body = root.querySelector('textarea');
      title.value = name;
      body.value = text;
      function read() {
        name = title.value.trim();
        text = body.value;
        buttons.lastElementChild.disabled = !name || !text.trim();
      }
      root.firstElementChild.oninput = read;
      read();
    },
    buttons:[{label:'返回'},{label:'保存模板',value:true,variant:'btn-primary'}]
  });
  if (result) return { id:editing ? item.id : generateId('user'), name, text };
}

export async function pickTemplate({ show, initial, book, insert, preferred }) {
  const custom = initial.templates.slice();
  const all = [...templates,...custom];
  const writer = writerPrefs(initial.writer, custom);
  const find = id => all.find(t => t.id === id);
  let selected = find(preferred) || find(writer.defaults[book.id]) || find(writer.recent[0]) || custom[0] || templates[0];
  let tab = selected.group ? '全部' : '我的';
  let notice;
  const filters = ['全部','日常','情感','成长','回顾','收藏','最近','我的'];

  function mount(root,actions,finish) {
    root.innerHTML = `<div class="template-picker">
      <div class="pick-nav">${filters.map(label=>`<button type="button">${label}</button>`).join('')}
        <button type="button" id="newTemplate">＋ 新建</button></div>
      <div class="template-spread">
        <div id="templateList" aria-label="模板列表"></div>
        <div class="template-right"><div class="template-paper">
          <div class="template-heading"><strong></strong><button class="text-action" id="starTemplate" type="button"></button></div>
          <div id="templatePreview" tabindex="0"></div>
        </div>
        <div class="template-options">
          <button id="defaultTemplate" type="button" class="text-action"></button>
          <button id="editTemplate" type="button" class="text-action"></button>
          <button id="removeTemplate" type="button" class="text-action">删除</button>
        </div>
        <p class="studio-hint" id="templateHint"></p></div>
      </div></div>`;
    const get = selector => root.querySelector(selector);
    const list = get('#templateList'), preview = get('#templatePreview');
    const star = get('#starTemplate'), pin = get('#defaultTemplate');
    const tabs = [...root.querySelectorAll('.pick-nav button:not(#newTemplate)')];
    const items = () => {
      if (tab==='我的') return custom;
      if (tab==='收藏') return writer.favorites.map(find);
      if (tab==='最近') return writer.recent.map(find);
      return all.filter(t=>tab==='全部' || t.group===tab);
    };
    function select(item) {
      selected = item;
      actions.lastElementChild.disabled = !item;
      get('.template-right').hidden = !item;
      if (!item) return;
      for (const btn of list.querySelectorAll('button')) btn.setAttribute('aria-pressed',btn.dataset.id===item.id);
      const starred = writer.favorites.includes(item.id), pinned = writer.defaults[book.id]===item.id;
      get('.template-heading strong').textContent = (item.icon || '✎') + ' ' + item.name;
      preview.textContent = item.text;
      preview.scrollTop = 0;
      star.textContent = starred ? '★ 已收藏' : '☆ 收藏';
      star.setAttribute('aria-pressed',starred);
      pin.textContent = pinned ? '取消本册默认' : '设为本册默认';
      pin.setAttribute('aria-pressed',pinned);
      get('#templateHint').textContent = '「'+book.name+'」新日记默认使用' +
        (find(writer.defaults[book.id])?.name || '空白页')+'。';
      get('#editTemplate').textContent = item.group ? '另存为我的模板' : '编辑';
      get('#removeTemplate').hidden = !!item.group;
    }
    function draw() {
      tabs.forEach(btn => btn.setAttribute('aria-pressed',btn.textContent===tab));
      const rows = items();
      list.innerHTML = rows.map(t=>`<button type="button" data-id="${esc(t.id)}">
        <span>${t.icon || '✎'}</span>${esc(t.name)}</button>`).join('');
      if (!rows.length) {
        list.innerHTML = '<p class="studio-hint">' + ({
          我的:'点「＋ 新建」写一份模板，或将内置模板另存为自己的版本。',
          最近:'插入过的模板会出现在这里。', 收藏:'选中一份模板，点「☆ 收藏」即可收在这里。'
        })[tab] + '</p>';
      }
      select(rows.includes(selected) ? selected : rows[0]);
      const active = list.querySelector('[aria-pressed=true]');
      list.scrollTop = active ? active.offsetTop : 0;
    }
    for (const btn of tabs) btn.onclick = () => { tab=btn.textContent; draw(); };
    list.onclick = e => {
      const btn=e.target.closest('button');
      if (btn) select(find(btn.dataset.id));
    };
    star.onclick = () => {
      writer.favorites = toggleItem(writer.favorites,selected.id);
      if (tab==='收藏') draw();
      else select(selected);
    };
    pin.onclick = () => {
      if (writer.defaults[book.id]===selected.id) delete writer.defaults[book.id];
      else writer.defaults = { ...writer.defaults, [book.id]:selected.id };
      select(selected);
    };
    get('#newTemplate').onclick = () => finish('new');
    get('#editTemplate').onclick = () => finish('edit');
    get('#removeTemplate').onclick = () => finish('remove');
    draw();
  }

  while (true) {
    const result = await show({title:'日记模板', mount,
      buttons:[{label:'关闭'},{label:'插入正文',value:'insert',variant:'btn-primary'}]});
    if (!result) break;
    if (result==='insert') {
      insert(selected.text,!!selected.group);
      writer.recent = rememberItem(writer.recent,selected.id,8);
      break;
    }
    if (result==='remove') {
      if (!await show({title:'删除模板',message:'删除「'+selected.name+'」？已写好的日记不会改变。',
        buttons:[{label:'取消'},{label:'删除模板',value:true,variant:'btn-danger'}]})) continue;
      custom.splice(custom.indexOf(selected),1);
      notice = '模板已删除';
      break;
    }
    const item = await editTemplate(show,result==='edit' ? selected : null);
    if (!item) continue;
    const index = custom.findIndex(t=>t.id===item.id);
    if (index<0) custom.push(item);
    else custom[index] = item;
    selected = item;
    notice = '模板已保存';
    break;
  }
  return { writer:writerPrefs(writer,custom), templates:custom, notice, selectedId:selected?.id };
}
