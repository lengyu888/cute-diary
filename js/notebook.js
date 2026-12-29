import { escapeHtml, formatDate, getMoodByEmoji } from './constants.js';

import { diaryTime } from './catalog.js';

const themes = {
  cute: ['草莓可爱', '粉色点点 · 奶油纸', '#f9e6ec'],
  ivory: ['米白纸页', '胡桃木 · 细横线', '#e8dece'],
  forest: ['青森手记', '鼠尾草绿 · 方格纸', '#d5e4da'],
  night: ['月下夜读', '深靛蓝 · 微光纸', '#181d2a']
};

export function selectTheme(theme) {
  const root = document.documentElement;
  root.dataset.theme = theme;
  document.querySelector('meta[name=theme-color]').content = themes[theme][2];
  document.querySelectorAll('[data-paper]').forEach(button => {
    button.setAttribute('aria-pressed', String(button.dataset.paper === theme));
  });
}
const initial = document.documentElement.dataset.theme;
selectTheme(Object.hasOwn(themes, initial) ? initial : 'cute');

export function renderThemes(body, change) {
  body.innerHTML = '<div class="papers">' + Object.entries(themes).map(([id, [title, note]]) =>
    `<button class="paper-sample" data-paper="${id}" data-theme="${id}" type="button">
      <span aria-hidden="true"><i></i></span><strong>${title}</strong><small>${note}</small>
    </button>`).join('') + '</div>';
  selectTheme(document.documentElement.dataset.theme);
  body.querySelectorAll('[data-paper]').forEach(button => {
    button.onclick = () => {
      if (change) return change(button.dataset.paper);
      selectTheme(button.dataset.paper);
      try { localStorage.setItem('cute-diary-theme', button.dataset.paper); } catch { /* 当前页仍可用 */ }
    };
  });
}

export function anniversary(entry, now = new Date()) {
  const date = new Date(diaryTime(entry));
  return date.getFullYear() < now.getFullYear() && date.getMonth() === now.getMonth() && date.getDate() === now.getDate();
}

export function renderReview(body, diaries, open, year) {
  const years = [...new Set(diaries.map(d => new Date(diaryTime(d)).getFullYear()))].sort((a,b) => b-a);
  year ??= years[0] ?? new Date().getFullYear();
  const rows = diaries.filter(d => new Date(diaryTime(d)).getFullYear() === year);
  const days = new Set(rows.map(d => formatDate(diaryTime(d))));
  const moods = new Map();
  const months = Array(12).fill(0);
  const today = diaries.filter(d => anniversary(d));
  for (const d of rows) {
    months[new Date(diaryTime(d)).getMonth()]++;
    if (d.mood) moods.set(d.mood, (moods.get(d.mood) || 0) + 1);
  }
  body.innerHTML = `
    <div class="review-line">
      <h3>年度回顾</h3>
      <select id="reviewYear" aria-label="回顾年份">${(years.length ? years : [year]).map(y =>
        `<option value="${y}" ${y === year ? 'selected' : ''}>${y} 年</option>`).join('')}</select>
    </div>
    <p>写了 <strong>${rows.length}</strong> 篇，记录了 <strong>${days.size}</strong> 天，收藏了 <strong>${rows.filter(d => d.favorite).length}</strong> 篇。</p>
    <div class="months">${months.map((n,i) => `<div title="${i+1} 月 · ${n} 篇">
      <small>${n || ''}</small><i style="height:${2 + n * 60 / Math.max(1,...months)}px"></i>${i+1}月</div>`).join('')}</div>
    <h3>心情分布</h3>
    ${[...moods].sort((a,b) => b[1]-a[1]).map(([icon,n]) =>
      `<div class="mood-row"><span>${escapeHtml(icon)} ${getMoodByEmoji(icon)?.label || ''}</span>
       <meter min="0" max="${rows.length}" value="${n}"></meter> ${n} 篇</div>`).join('') || '<p>这一年还没有心情记录。</p>'}
    <h3>那年今日</h3>
    ${today.map((d, i) => `<button class="memory" data-memory="${i}">${formatDate(diaryTime(d))}　${escapeHtml(d.title || '无标题日记')}</button>`).join('') || '<p>往年的今天还没有日记。</p>'}`;
  body.querySelector('select').onchange = e => renderReview(body, diaries, open, Number(e.target.value));
  body.querySelectorAll('[data-memory]').forEach(b => { b.onclick = () => open(today[b.dataset.memory].id); });
}

// 密码只通过原生模态框传给当前操作，结束后清空输入框。
export function askPassword(title, note, { create = false, check, locked = false } = {}) {
  const dialog = document.querySelector('#passwordDialog');
  const form = dialog.querySelector('form');
  const input = dialog.querySelector('#passwordValue');
  const repeat = dialog.querySelector('#passwordRepeat');
  const error = dialog.querySelector('#passwordError');
  const submit = dialog.querySelector('#passwordSubmit');
  const cancel = dialog.querySelector('#passwordCancel');
  dialog.querySelector('#passwordTitle').textContent = title;
  dialog.querySelector('#passwordNote').textContent = note;
  dialog.querySelector('#passwordRepeatLabel').hidden = !create;
  input.autocomplete = create ? 'new-password' : 'current-password';
  repeat.disabled = !create;
  error.textContent = '';
  cancel.hidden = locked;
  submit.textContent = locked ? '解锁' : '确定';
  dialog.showModal();
  input.focus();
  return new Promise(resolve => {
    function done(value) {
      form.reset();
      dialog.close();
      form.onsubmit = dialog.oncancel = cancel.onclick = null;
      resolve(value);
    }
    cancel.onclick = () => done(null);
    dialog.oncancel = event => {
      event.preventDefault();
      if (!locked && !submit.disabled) done(null);
    };
    form.onsubmit = async event => {
      event.preventDefault();
      const password = input.value;
      submit.disabled = cancel.disabled = true;
      try {
        if (create && password.trim().length < 8) throw new Error('请设置至少 8 位密码');
        if (create && password !== repeat.value) throw new Error('两次密码不一致');
        if (check) await check(password);
        done(check ? true : password);
      } catch (err) {
        error.textContent = err.message;
        input.select();
      } finally { submit.disabled = cancel.disabled = false; }
    };
  });
}
