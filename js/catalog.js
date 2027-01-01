import { toLocalDateTimeInput } from './constants.js';

export const defaultBook = { id: 'main', name: '我的日记本', cover: '花', theme: 'cute' };
export const covers = ['花','月','山','海','星','叶'];
export const themes = { cute: '草莓可爱', ivory: '米白纸页', forest: '青森手记', night: '月下夜读' };
export const bookId = entry => entry.bookId || 'main';
export const diaryTime = entry => entry.localDate || toLocalDateTimeInput(entry.date);
export const dayKey = entry => diaryTime(entry).slice(0, 10);
export function entryFields(row) {
  const fields = row.excludeMemory===true ? {excludeMemory:true} : {};
  if (row.bookId !== undefined) {
    if (typeof row.bookId !== 'string' || !/^[a-zA-Z0-9_-]{1,120}$/.test(row.bookId)) throw new Error('手账编号无效');
    fields.bookId = row.bookId;
  }
  if (row.localDate !== undefined) {
    const v = row.localDate;
    if (typeof v !== 'string' || !/^\d{4}-\d\d-\d\dT\d\d:\d\d$/.test(v) ||
      !Number.isFinite(Date.parse(v + 'Z')) || new Date(v + 'Z').toISOString().slice(0,16) !== v) {
      throw new Error('归属日期无效');
    }
    fields.localDate = v;
  }
  return fields;
}

export function validBooks(rows) {
  if (!Array.isArray(rows)) throw new Error('手账目录无效');
  const ids = new Set();
  return rows.map(({ id, name, cover, theme }) => {
    if (!id || ids.has(id) || typeof name !== 'string' || !name.trim() || name.length > 48 ||
      !covers.includes(cover) || !Object.hasOwn(themes,theme) || typeof theme !== 'string') throw new Error('手账资料无效');
    entryFields({ bookId: id });
    ids.add(id);
    return { id, name, cover, theme };
  });
}

export function validTemplates(rows) {
  if (!Array.isArray(rows)) throw new Error('模板格式错误');
  const ids = new Set();
  return rows.map(({ name, text, id }, i) => {
    if (typeof name !== 'string' || !name.trim() || typeof text !== 'string' || !text.trim()) {
      throw new Error('请填写模板名称和正文');
    }
    // V4.0 仅有名称和正文，允许同名。首次保存后，改名、删除其他模板都不影响引用。
    if (typeof id !== 'string' || !/^user_[a-zA-Z0-9_-]{1,100}$/.test(id) || ids.has(id)) {
      id = 'user_old_' + i;
      while (ids.has(id)) id += '_';
    }
    ids.add(id);
    return { id, name, text };
  });
}

// 没有分本信息的旧条目隐式归入原本，无需批量改写。
export function catalog(books, rows = [], theme = 'cute') {
  const map = new Map(books.map(b => [b.id,b]));
  if (!map.has('main')) map.set('main', { ...defaultBook, theme });
  for (const row of rows) {
    const id = bookId(row);
    if (!map.has(id)) map.set(id,{ ...defaultBook, id, name: '导入的手账 ' + map.size });
  }
  return [...map.values()];
}
