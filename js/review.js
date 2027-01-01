import { escapeHtml as esc, getMoodByEmoji, toLocalDateTimeInput } from './constants.js';
import { bookId, dayKey, diaryTime } from './catalog.js';
import { getDiary, reviewTexts } from './storage.js';
import { characterCount } from './writing.js';
import { chooseDay } from './search.js';
import { displayPreferences, saveDisplayPreferences } from './writer-prefs.js';

const yearOf = row => dayKey(row).slice(0,4);
const pad = n => String(n).padStart(2,'0');
const label = d => diaryTime(d).replace('T',' ')+'　'+(d.title || d.preview.slice(0,28) || '无标题日记');
const latest = (a,b) => diaryTime(b).localeCompare(diaryTime(a));
// 仅以当前摘要对象为键，不缓存正文。编辑或跨页刷新换掉摘要后，旧计数自动失效。
const wordCounts = new WeakMap();

export function anniversary(entry, now = new Date()) {
  const today = toLocalDateTimeInput(now).slice(0,10);
  return !entry.excludeMemory && yearOf(entry)<today.slice(0,4) && dayKey(entry).slice(5)===today.slice(5);
}

function rank(values) {
  const counts = new Map();
  for (const value of values) if (value) counts.set(value,(counts.get(value)||0)+1);
  return [...counts].sort((a,b)=>b[1]-a[1]);
}

function longestStreak(days) {
  let streak = 0, longest = 0, prev;
  for (const day of [...days].sort()) {
    const current = Date.parse(day+'T00:00:00Z');
    streak = current-prev===86400000 ? streak+1 : 1;
    prev=current;
    longest=Math.max(longest,streak);
  }
  return longest;
}

function statistics(root,rows,counts,open) {
  const days = new Set(rows.map(dayKey));
  const tags = rank(rows.flatMap(d=>d.tags)).slice(0,5);
  const moods = rank(rows.map(d=>d.mood));
  const photos = rows.reduce((n,d)=>n+d.media.filter(m=>m.type==='image').length,0);
  const longest = rows.reduce((best,d)=>(counts.get(d.id)||0)>(counts.get(best?.id)||0)?d:best,null);
  const words = rows.every(d=>counts.has(d.id)) ? rows.reduce((n,d)=>n+counts.get(d.id),0) : null;
  const facts = [[rows.length,'篇日记'],[days.size,'天记录'],[words?.toLocaleString() ?? '…','字正文'],
    [longestStreak(days),'天最长连续'],[photos,'张照片'],[rows.filter(d=>d.favorite).length,'篇收藏']];
  root.innerHTML = `<div class="review-totals">${facts.map(([n,title])=>`<span><strong>${n}</strong>${title}</span>`).join('')}</div>
    ${longest && words!==null ? `<button class="memory" id="longestEntry">最长的一篇 · ${counts.get(longest.id)} 字　${esc(label(longest))} ↗</button>` : ''}
    ${tags.length ? `<p>常用标签　${tags.map(([t,n])=>'#'+esc(t)+' × '+n).join('　')}</p>` : ''}
    ${moods.length ? `<details class="mood-report" open><summary>最常记录　${esc(moods[0][0])} ${getMoodByEmoji(moods[0][0])?.label || ''} · 心情分布</summary>
    ${moods.map(([icon,n])=>`<div class="mood-row"><span>${esc(icon)} ${getMoodByEmoji(icon)?.label || ''}</span>
       <meter min="0" max="${rows.length}" value="${n}"></meter> ${n} 篇</div>`).join('')}</details>` : '<p>这段时间还没有心情记录。</p>'}`;
  const btn=root.querySelector('#longestEntry');
  if (btn) btn.onclick=()=>open(longest);
}

function calendar(root,year,month,mode,rows,counts,options) {
  const groups=new Map();
  for (const row of rows) {
    const day=dayKey(row);
    if (!groups.has(day)) groups.set(day,[]);
    groups.get(day).push(row);
  }
  root.classList.toggle('single-month',!!month);
  const months = month ? [Number(month)] : Array.from({length:12},(_,i)=>i+1);
  root.innerHTML=months.map(m=>{
    const prefix=year+'-'+pad(m)+'-';
    const first=new Date(prefix+'01T00:00:00Z');
    const end=new Date(first);
    end.setUTCMonth(m,0);
    const cells = [];
    for (let day=1;day<=end.getUTCDate();day++) {
      const key=prefix+pad(day), group=groups.get(key);
      const offset=day===1?' style="grid-column-start:'+((first.getUTCDay()+6)%7+1)+'"':'';
      if (!group) { cells.push(`<i${offset}>${day}</i>`); continue; }
      const mood=rank(group.map(d=>d.mood))[0]?.[0] || '';
      const words=group.every(d=>counts.has(d.id)) ? group.reduce((n,d)=>n+counts.get(d.id),0) : null;
      const hint=key+' · '+group.length+' 篇 · '+(words ?? '…')+' 字 '+mood;
      const level=mode==='words' ? (words>=1000?4:words>=400?3:words>=100?2:1) :
        mode==='mood' ? 1 : Math.min(group.length,4);
      cells.push(`<button data-day="${key}" data-level="${level}"${offset} title="${esc(hint)}" aria-label="${esc(hint)}">${mode==='mood' && mood?esc(mood):day}</button>`);
    }
    return `<section><button class="heat-month" data-month="${m}" title="${month?'返回全年':'放大本月'}">${m} 月${month?' · 返回全年':''}</button>
      <div class="heat-days">${[...'一二三四五六日'].map(d=>'<small>'+d+'</small>').join('')}${cells.join('')}</div></section>`;
  }).join('');
  root.onclick=async e=>{
    const picked=e.target.closest('[data-month]')?.dataset.month;
    if (picked) {
      const select=document.getElementById('reviewMonth');
      select.value=month ? '' : pad(picked);
      select.dispatchEvent(new Event('change'));
      document.getElementById('heatHeading').scrollIntoView({block:'start'});
      return;
    }
    const day=e.target.closest('[data-day]')?.dataset.day;
    if (!day) return;
    const entries=groups.get(day);
    if (entries.length===1) return options.open(entries[0]);
    const {selected,create}=await chooseDay(options.show,entries,day);
    if (selected) options.open(entries.find(d=>d.id===selected));
    if (create) options.write(new Date(day+'T12:00'));
  };
}

function randomMemory(root,options) {
  const rows=options.all.filter(d=>!d.excludeMemory);
  const years=[...new Set(rows.map(yearOf))].sort().reverse();
  const get=id=>root.querySelector('#'+id);
  root.innerHTML=`<div class="review-line"><h3>随机回忆</h3>
    <label class="studio-check"><input type="checkbox" id="allowMemory"> 启用随机回忆</label></div>
    <div id="drawPanel">
      <div class="review-line">
        <select id="memoryBook" aria-label="回忆手账"><option value="">所有手账</option></select>
        <select id="memoryYear" aria-label="回忆年份"><option value="">所有年份</option></select>
        <select id="memoryKind" aria-label="回忆范围"><option value="">全部日记</option>
          <option value="star">收藏</option><option value="image">有照片</option>
          <option value="happy">开心时光</option><option value="old">一年前及更早</option></select>
        <button class="btn btn-primary btn-sm" id="drawMemory">🎲 随机回忆</button>
      </div>
      <div id="drawResult" aria-live="polite"></div>
    </div>`;
  const toggle=get('allowMemory'), book=get('memoryBook'), year=get('memoryYear'), kind=get('memoryKind');
  toggle.checked=!displayPreferences().hideRandom;
  for (const b of options.books) book.add(new Option(b.name,b.id));
  book.value=options.book;
  for (const y of years) year.add(new Option(y+' 年',y));
  let previous;
  const reset=()=>{
    get('drawPanel').hidden=!toggle.checked;
    get('drawResult').replaceChildren();
    get('drawMemory').textContent='🎲 随机回忆';
    previous=null;
  };
  toggle.onchange=()=>{
    reset();
    saveDisplayPreferences({hideRandom:!toggle.checked});
  };
  book.onchange=year.onchange=kind.onchange=reset;
  reset();
  get('drawMemory').onclick=()=>{
    const now = new Date();
    const prior = now.getFullYear()-1;
    const cutoff=String(prior)+'-'+toLocalDateTimeInput(now).slice(5,10);
    const filters={
      star:d=>d.favorite, image:d=>d.media.some(m=>m.type==='image'),
      happy:d=>['😄','😊','🥰','🤩'].includes(d.mood), old:d=>dayKey(d)<=cutoff
    };
    let pool=rows.filter(d=>(!book.value || bookId(d)===book.value) && (!year.value || yearOf(d)===year.value)
      && (!kind.value || filters[kind.value](d)));
    const output=get('drawResult');
    if (!pool.length) { output.textContent='这一组还没有回忆，试试其他范围。'; return; }
    if (pool.length>1) pool=pool.filter(d=>d!==previous);
    previous=pool[Math.floor(Math.random()*pool.length)];
    output.innerHTML=`<button class="memory">${esc(label(previous))} ↗</button>
      <p>${esc(previous.preview || '打开日记查看附件')}</p>`;
    output.querySelector('button').onclick=()=>options.open(previous);
    get('drawMemory').textContent='🎲 换一篇';
  };
}

function compareToday(root,diaries,options) {
  const today=toLocalDateTimeInput(new Date()).slice(0,10);
  const past=diaries.filter(d=>anniversary(d)).sort(latest);
  const present=diaries.filter(d=>!d.excludeMemory && dayKey(d)===today).sort(latest);
  root.innerHTML=`<div class="review-line"><h3>那年今日</h3>
    ${past.length ? '<button class="btn btn-paper btn-sm" id="compareToday">两页对读</button>':''}</div>
    ${past.map((d,i)=>`<button class="memory" data-memory="${i}">${esc(label(d))}</button>`).join('') || '<p>往年的今天还没有日记。</p>'}`;
  root.querySelectorAll('[data-memory]').forEach(b=>b.onclick=()=>options.open(past[b.dataset.memory]));
  if (!past.length) return;
  root.querySelector('#compareToday').onclick=async()=>{
    let selected=past[0];
    const action=await options.show({
      title:'那年今日 · 两页对读',
      mount(body) {
        body.innerHTML='<div class="compare-cols date-pair"><section></section><section></section></div>';
        body.querySelectorAll('section').forEach((page,i)=>{
          const rows=i?present:past;
          page.innerHTML=`<strong>${i?'今天':'往年'}</strong><select aria-label="${i?'今天':'往年'}的日记"></select><p tabindex="0"></p>`;
          const select=page.querySelector('select'), p=page.querySelector('p');
          rows.forEach(d=>select.add(new Option(label(d),d.id)));
          if (!rows.length) { select.hidden=true; p.textContent='今天还没有可对读的日记。'; return; }
          select.onchange=async()=>{
            const row=rows[select.selectedIndex];
            if (!i) selected=row;
            p.textContent='正在翻页…';
            try {
              const d=await getDiary(row.id);
              if (select.value!==row.id || !p.isConnected) return;
              p.textContent=!d || d.deletedAt || d.excludeMemory?'这篇已不在回忆中。':d.content || '没有正文';
              p.scrollTop=0;
            } catch (err) { p.textContent=err.message; }
          };
          select.onchange();
        });
      },
      buttons:[{label:'返回'},{label:'读原文',value:'open'},{label:'写给过去的自己',value:'write',variant:'btn-primary'}]
    });
    if (action==='open') options.open(selected);
    if (action==='write') options.write(new Date(), '写给 '+dayKey(selected)+' 的自己：\n\n');
  };
}

export function renderReview(body, diaries, options) {
  const years=[...new Set(diaries.map(yearOf))].sort().reverse();
  if (!years.length) years.push(String(new Date().getFullYear()));
  body.innerHTML=`<nav class="review-index" aria-label="回顾目录">
      <button data-jump="overview">总览</button><button data-jump="randomMemory">随机回忆</button>
      <button data-jump="pastToday">那年今日</button><button data-jump="heatHeading">书写日历</button>
    </nav>
    <div class="review-line"><h3 id="reviewTitle">年度回顾</h3>
    <select id="reviewYear" aria-label="回顾年份"></select>
    <select id="reviewMonth" aria-label="回顾月份"><option value="">全年</option></select></div>
    <div id="reviewStats"></div>
    <div class="months"></div>
    <div id="randomMemory"></div><div id="pastToday"></div>
    <div class="review-line" id="heatHeading"><h3>书写日历</h3>
      <select id="heatMode" aria-label="日历着色"><option value="count">按篇数</option>
        <option value="words">按字数</option><option value="mood">按心情</option></select></div>
    <p class="studio-hint" id="heatLegend"></p>
    <div class="heat-year"></div>`;
  const find=s=>body.querySelector(s);
  find('.review-index').onclick=e=>{
    const id=e.target.closest('button')?.dataset.jump;
    if (!id) return;
    if (id==='overview') body.closest('.dialog-card').scrollTop=0;
    else find('#'+id).scrollIntoView({block:'start'});
  };
  const year=find('#reviewYear'), month=find('#reviewMonth'), mode=find('#heatMode');
  for (const y of years) year.add(new Option(y+' 年',y));
  for (let i=1;i<=12;i++) month.add(new Option(i+' 月',pad(i)));
  randomMemory(find('#randomMemory'),options);
  compareToday(find('#pastToday'),diaries,options);
  let seq=0;
  async function draw() {
    const request=++seq;
    const subset=diaries.filter(d=>yearOf(d)===year.value);
    const rows=subset.filter(d=>!month.value || dayKey(d).slice(5,7)===month.value);
    const months=Array(12).fill(0);
    for (const d of subset) months[Number(dayKey(d).slice(5,7))-1]++;
    find('#reviewTitle').textContent=month.value?'月度回顾':'年度回顾';
    find('.months').innerHTML=months.map((n,i)=>`<div><button type="button" data-report-month="${pad(i+1)}"
      aria-label="${i+1} 月，${n} 篇" aria-pressed="${pad(i+1)===month.value}">
      <small>${n || ''}</small><i style="height:${2+n*52/Math.max(1,...months)}px"></i>${i+1}月</button></div>`).join('');
    find('#heatHeading h3').textContent=year.value+' 年书写日历';
    find('#heatLegend').textContent=({count:'颜色从浅到深表示 1 篇、2 篇、3 篇、4 篇及以上',words:'字数分为不足 100、100–399、400–999、1000 及以上四档',mood:'显示当天最常记录的心情'})[mode.value]+'。点有颜色的日期读日记。'+(month.value?'':'点月份放大查看。');
    const paint=()=>{
      statistics(find('#reviewStats'),rows,counts,options.open);
      calendar(find('.heat-year'),year.value,month.value,mode.value,rows,counts,options);
    };
    // 旧版只保存了 140 字预览，短篇可直接计数，长篇按需分批读取。
    const pending=[], counts=new Map();
    for (const d of rows) {
      if (!wordCounts.has(d) && d.preview.length<140) wordCounts.set(d,characterCount(d.preview));
      if (wordCounts.has(d)) counts.set(d.id,wordCounts.get(d));
      else pending.push(d);
    }
    paint();
    try {
      for (let i=0;i<pending.length;i+=32) {
        const batch=pending.slice(i,i+32);
        const texts=await reviewTexts(batch.map(d=>d.id),options.revision);
        if (!year.isConnected || seq!==request) return;
        batch.forEach((d,i)=>{
          const count=characterCount(texts[i]);
          wordCounts.set(d,count);
          counts.set(d.id,count);
        });
      }
      if (pending.length) paint();
    } catch (err) {
      if (year.isConnected && seq===request) {
        find('#heatLegend').textContent='字数统计未完成。'+err.message;
        options.notify(err.message,'warning');
      }
    }
  }
  year.onchange=month.onchange=mode.onchange=draw;
  find('.months').onclick=e=>{
    const picked=e.target.closest('[data-report-month]')?.dataset.reportMonth;
    if (!picked) return;
    month.value=month.value===picked ? '' : picked;
    draw();
    body.closest('.dialog-card').scrollTop=0;
  };
  draw();
}
