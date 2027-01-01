import { templates } from './prompts.js';
import { emojiList } from './emoji.js';

const icons = new Set(emojiList.map(e => e.icon));

// 两个开关只保存是否隐藏，不保存任何正文或回忆筛选条件。
const switches = {hidePrompts:'diary-hide-prompts', hideRandom:'diary-no-random'};
export function displayPreferences() {
  const result = {};
  try {
    for (const [name,key] of Object.entries(switches)) result[name] = localStorage.getItem(key)==='1';
  } catch { /* 禁用了浏览器偏好存储 */ }
  return result;
}

export function saveDisplayPreferences(prefs) {
  try {
    for (const [name,key] of Object.entries(switches)) {
      if (typeof prefs[name]==='boolean') localStorage.setItem(key,prefs[name]?'1':'0');
    }
  } catch { /* 当前页面的开关仍有效 */ }
}

// 只认当前模板和已知表情。旧库、旧迁移文件缺少偏好时沿用空列表。
export function writerPrefs(raw, custom = []) {
  const ids = new Set([...templates, ...custom].map(t => t.id));
  const list = (items, valid, n = valid.size) => !Array.isArray(items) ? [] :
    [...new Set(items.filter(x => valid.has(x)))].slice(0,n);
  const defaults = Object.entries(raw?.defaults || {}).filter(([book,id]) =>
    /^[a-zA-Z0-9_-]{1,120}$/.test(book) && ids.has(id));
  return {
    defaults: Object.fromEntries(defaults),
    favorites: list(raw?.favorites,ids),
    recent: list(raw?.recent,ids,8),
    emojiStars: list(raw?.emojiStars,icons),
    emojiRecent: list(raw?.emojiRecent,icons,32)
  };
}

export function toggleItem(list, id) {
  return list.includes(id) ? list.filter(other => id !== other) : [id,...list];
}

export function rememberItem(list, id, limit) {
  return [id,...list.filter(other => id !== other)].slice(0,limit);
}
