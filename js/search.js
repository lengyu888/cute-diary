import { escapeHtml as esc, MOODS, formatTime } from './constants.js';
import { diaryTime, dayKey } from './catalog.js';

export function accepts(d, filter) {
  const day = dayKey(d);
  return (!filter.from || day >= filter.from) && (!filter.to || day <= filter.to) &&
    (!filter.media || d.media.some(m => m.type === filter.media)) &&
    (!filter.tags || filter.tags.every(tag => d.tags.includes(tag)));
}

export function filterNote(f) {
  return [f.from && f.from + ' 起', f.to && '截至 ' + f.to, f.media === 'image' ? '含照片' : f.media === 'audio' ? '含录音' : f.media ? '含视频' : '',
    ...(f.tags || []).map(t=>'#'+t)].filter(Boolean).join(' · ');
}

export async function pickFilters(show, state, rows) {
  const f = state.filters;
  const tags = [...new Set([...(f.tags || []), ...rows.flatMap(d=>d.tags)])].sort();
  let result;
  const action = await show({
    title:'筛选日记', message:'在当前手账中查找同时满足以下条件的日记。',
    mount(root,buttons) {
      root.innerHTML = `<div class="studio-fields">
        <div class="studio-pair"><label>开始日期<input type="date" id="filterFrom" value="${esc(f.from)}"></label>
        <label>结束日期<input type="date" id="filterTo" value="${esc(f.to)}"></label></div>
        <div class="studio-pair"><label>附件<select id="filterMedia"><option value="">全部附件</option>
        <option value="image">含照片</option><option value="video">含视频</option><option value="audio">含录音</option></select></label>
        <label>心情<select id="filterMood"><option value="">全部心情</option>${MOODS.map(m=>`<option value="${m.emoji}">${m.emoji} ${m.label}</option>`).join('')}</select></label></div>
        <label class="studio-check"><input id="filterFavorites" type="checkbox" ${state.collection==='favorite'?'checked':''}> 只看收藏</label>
        <p>同时包含以下标签</p><div class="tag-options">${tags.map((t,i)=>`<label><input type="checkbox" value="${i}" ${f.tags?.includes(t)?'checked':''}> ${esc(t)}</label>`).join('') || '本册还没有标签'}</div>
        <small id="rangeError" role="status"></small></div>`;
      const get = id => root.querySelector('#'+id);
      get('filterMedia').value = f.media || '';
      get('filterMood').value = state.moodFilter;
      const read = () => {
        const from = get('filterFrom').value, to = get('filterTo').value;
        const invalid = from && to && from > to;
        buttons.lastElementChild.disabled = !!invalid;
        get('rangeError').textContent = invalid ? '结束日期不能早于开始日期' : '';
        result = {
          moodFilter:get('filterMood').value, collection:get('filterFavorites').checked ? 'favorite' : '',
          filters: { from, to, media:get('filterMedia').value, tags:[...root.querySelectorAll('.tag-options :checked')].map(n=>tags[n.value]) }
        };
      };
      root.firstElementChild.oninput = read;
      read();
    },
    buttons:[{label:'取消'}, {label:'清空条件',value:'clear'}, {label:'应用筛选',value:'apply',variant:'btn-primary'}]
  });
  if (!action) return false;
  Object.assign(state, action === 'clear' ? { filters:{}, moodFilter:'',collection:'' } : result, { tagFilter:'' });
  return true;
}

export function snippet(text, query) {
  const q = query.trim().toLowerCase();
  const at = q ? text.toLowerCase().indexOf(q) : -1;
  if (at < 0) return esc(text);
  const start = Math.max(0, at - 22);
  const end = at + q.length;
  return (start ? '…':'') + esc(text.slice(start,at)) + '<mark>' + esc(text.slice(at,end)) + '</mark>' + esc(text.slice(end,end+88));
}

export async function chooseDay(show, rows, label) {
  let selected;
  const action = await show({
    title:label, message: '当天共有 ' + rows.length + ' 篇日记',
    mount(root,buttons) {
      root.innerHTML = rows.map((d,i)=>`<button class="memory" data-pick-day="${i}">${esc(formatTime(diaryTime(d)))}　${esc(d.title || d.preview.slice(0,32) || '无标题日记')}</button>`).join('');
      root.querySelectorAll('button').forEach(btn=>btn.onclick=()=>{
        selected = rows[btn.dataset.pickDay].id;
        buttons.firstElementChild.click();
      });
    },
    buttons:[{label:'取消'},{label:'再写一篇',value:'new',variant:'btn-primary'}]
  });
  return { selected, create:action==='new' };
}
