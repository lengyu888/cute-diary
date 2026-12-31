import { templates } from './prompts.js';
import { emojiList } from './emoji.js';

const icons = new Set(emojiList.map(e => e.icon));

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
