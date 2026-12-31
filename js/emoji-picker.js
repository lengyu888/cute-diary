import { emojiGroups, emojiList } from './emoji.js';
import { rememberItem, toggleItem, writerPrefs } from './writer-prefs.js';

const byIcon = new Map(emojiList.map(e => [e.icon,e]));
const groups = [{icon:'🕘',name:'最近使用'},{icon:'⭐',name:'我的收藏'},...emojiGroups];

export async function pickEmoji({ show, initial, insert }) {
  const writer = writerPrefs(initial.writer,initial.templates);
  let current = writer.emojiRecent.length ? 0 : 2;
  let collecting = false;
  await show({
    title:'插入表情',
    mount(root) {
      root.innerHTML = `<div class="emoji-picker">
        <div class="picker-search">
          <input id="emojiSearch" class="form-input" type="search" aria-label="搜索表情" placeholder="搜索表情，如开心、爱心、猫">
          <button id="collectEmoji" type="button" class="btn btn-paper btn-sm" aria-pressed="false">☆ 收藏表情</button>
        </div>
        <div class="emoji-tabs">${groups.map(({icon,name}) =>
          `<button type="button" title="${name}" aria-label="${name}">${icon}</button>`).join('')}</div>
        <div class="picker-caption"><strong></strong><span role="status"></span></div>
        <div id="emojiChoices"></div></div>`;
      const search = root.querySelector('#emojiSearch');
      const grid = root.querySelector('#emojiChoices');
      const toggle = root.querySelector('#collectEmoji');
      const status = root.querySelector('[role=status]');
      const tabs = [...root.querySelectorAll('.emoji-tabs button')];
      function draw() {
        const q = search.value.trim();
        const group = groups[current].name;
        const rows = q ? emojiList.filter(e=>[e.name,e.icon,e.group].some(x=>x.includes(q))) :
          current===0 ? writer.emojiRecent.map(x=>byIcon.get(x)) :
          current===1 ? writer.emojiStars.map(x=>byIcon.get(x)) :
          emojiList.filter(e=>e.group===group);
        tabs.forEach((btn,i)=>btn.setAttribute('aria-pressed',!q && current===i));
        root.querySelector('strong').textContent = (q ? '搜索结果' : group)+' · '+rows.length;
        status.textContent = collecting ? '点表情收藏或取消收藏' : '可连续插入';
        grid.innerHTML = rows.map(({icon,name}) => {
          const starred = writer.emojiStars.includes(icon);
          const label = collecting ? (starred ? '取消收藏' : '收藏') : '插入';
          return `<button type="button" data-icon="${icon}" data-star="${starred}"
            aria-label="${label}${name}" title="${name}">${icon}</button>`;
        }).join('');
        if (!rows.length) {
          const hint = q ? '没有找到表情，换个词或点上方分类试试。' :
            current===0 ? '用过的表情会出现在这里。' : '点「收藏表情」，再到分类里选择喜欢的表情。';
          grid.innerHTML = '<p class="studio-hint">'+hint+'</p>';
        }
        grid.scrollTop=0;
      }
      tabs.forEach((btn,i) => btn.onclick=()=>{
        search.value='';
        current=i;
        draw();
      });
      search.oninput=draw;
      toggle.onclick=()=>{
        collecting=!collecting;
        toggle.textContent = collecting ? '完成收藏' : '☆ 收藏表情';
        toggle.setAttribute('aria-pressed',collecting);
        draw();
      };
      grid.onclick=e=>{
        const btn=e.target.closest('button');
        if (!btn) return;
        const icon=btn.dataset.icon;
        if (collecting) {
          writer.emojiStars=toggleItem(writer.emojiStars,icon);
          const top=grid.scrollTop;
          draw();
          grid.scrollTop=top;
          [...grid.children].find(b=>b.dataset.icon===icon)?.focus({preventScroll:true});
          status.textContent=icon+(writer.emojiStars.includes(icon)?' 已收藏':' 已取消收藏');
        } else {
          insert(icon);
          writer.emojiRecent=rememberItem(writer.emojiRecent,icon,32);
          status.textContent='已插入 '+icon;
        }
      };
      draw();
    },
    buttons:[{label:'继续书写',variant:'btn-primary'}]
  });
  return { writer };
}
