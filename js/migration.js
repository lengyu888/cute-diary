import { generateId } from './constants.js';
import { entryFields, validTemplates } from './catalog.js';
import { writerPrefs } from './writer-prefs.js';

// 整库迁移只允许显式列出的个人偏好，不接收密钥、同步句柄或备份状态。

function check(value) {
  if (!value) throw new Error('迁移文件中的草稿、历史或设置无效');
}
function date(value) {
  return (typeof value === 'string' || typeof value === 'number') && Number.isFinite(new Date(value).getTime());
}
function textFields(row) {
  check(typeof row?.title === 'string' && typeof row.content === 'string' &&
    Array.isArray(row.tags) && row.tags.every(t => typeof t === 'string'));
  return { title: row.title, content: row.content, tags: row.tags };
}
function fields(row) {
  check(date(row.date) && typeof row.mood === 'string' && typeof row.weather === 'string');
  return { ...textFields(row), ...entryFields(row), date: row.date, mood: row.mood, weather: row.weather };
}
function reference(m) {
  check(typeof m?.id === 'string' && m.id && ['image','video','audio'].includes(m.type));
  check(Number.isFinite(m.size) && m.size > 0 && typeof m.name === 'string');
  return {
    id: m.id, name: m.name, type: m.type, size: m.size, mimeType: String(m.mimeType || ''),
    ...(typeof m.caption==='string' && m.caption ? {caption:m.caption} : {}),
    duration: Number.isFinite(m.duration) ? m.duration : null
  };
}

export function preferences(raw) {
  if (!raw) return null;
  check(['cute','ivory','forest','night'].includes(raw.theme) && ['asc','desc'].includes(raw.sortOrder) &&
    [1,5,15,30,60].includes(raw.idleMinutes) && [0,7,14,30].includes(raw.reminderDays) &&
    [0,3,5,10,20].includes(raw.historyLimit) && typeof raw.autoCompressVideo === 'boolean');
  const { theme, sortOrder, idleMinutes, autoCompressVideo, reminderDays, historyLimit } = raw;
  const prefs={ theme, sortOrder, idleMinutes, autoCompressVideo, reminderDays, historyLimit };
  for (const name of ['hidePrompts','hideRandom']) {
    if (typeof raw[name]==='boolean') prefs[name]=raw[name];
  }
  return prefs;
}

export async function* migrationEntries(scope) {
  const drafts = scope.drafts ? [] : null;
  let serial = 0;
  for (const draft of scope.drafts || []) {
    const records = [];
    for (const rec of draft.records) {
      const { blob, thumbBlob, ...meta } = rec;
      const path = 'drafts/' + serial++;
      yield [path, blob];
      if (thumbBlob) yield [path + '.thumb', thumbBlob];
      records.push({ ...meta, path, blobType: blob.type, thumbType: thumbBlob?.type || null });
    }
    drafts.push({ ...draft, records });
  }
  yield ['migration.json', new Blob([JSON.stringify({ ...scope, drafts })])];
}

export async function parseMigration(files, raw, parsed) {
  const extra = JSON.parse(await files.get('migration.json').text());
  files.delete('migration.json');
  check(typeof extra.trashIncluded === 'boolean' && typeof extra.historyIncluded === 'boolean');
  const prefs = preferences(extra.preferences);
  const active = [], trash = [];
  parsed.diaries.forEach((row, i) => {
    const source = raw[i];
    if (source.history) {
      check(extra.historyIncluded && Array.isArray(source.history) && source.history.length <= 20);
      row.history = source.history.map(v => {
        check(date(v.time));
        return { ...textFields(v), time: v.time };
      });
    }
    if (source.deletedAt !== undefined) {
      check(extra.trashIncluded && Number.isSafeInteger(source.deletedAt) && source.deletedAt > 0);
      trash.push({ ...row, deletedAt: source.deletedAt });
    } else active.push(row);
  });
  const originals = new Map(parsed.diaries.map(d => [d.id, d]));
  const allFiles = new Set(parsed.mediaRecords.map(m => m.id));
  const draftIds = new Set();
  function take(path, type) {
    check(typeof path === 'string' && path.startsWith('drafts/') && files.get(path)?.size);
    const blob = files.get(path);
    files.delete(path);
    return blob.slice(0,blob.size,type);
  }
  const drafts = extra.drafts?.map(d => {
    check(typeof d.id === 'string' && d.id && !draftIds.has(d.id) && date(d.time));
    draftIds.add(d.id);
    const pending = new Set();
    const records = d.records.map(rec => {
      const meta = reference(rec);
      const blob = take(rec.path, rec.blobType || meta.mimeType || 'application/octet-stream');
      const thumbBlob = rec.thumbType ? take(rec.path + '.thumb', rec.thumbType) : null;
      check(!pending.has(meta.id) && meta.size === blob.size && (!thumbBlob || thumbBlob.type.startsWith('image/')));
      check(blob.type.startsWith(meta.type + '/') || blob.type === 'application/octet-stream');
      pending.add(meta.id);
      return { ...meta, blob, thumbBlob, createdAt: d.time };
    });
    const used = new Set();
    const media = d.media.map(ref => {
      const m = reference(ref);
      check(!used.has(m.id) && (pending.has(m.id) || allFiles.has(m.id)));
      used.add(m.id);
      return { ...m, isNew: pending.has(m.id), compressed: !!ref.compressed };
    });
    check([...pending].every(id => used.has(id)));
    let original = null;
    if (d.original) {
      const old = d.original;
      check(typeof old.id === 'string');
      const live = originals.get(old.id);
      const same = live && !live.deletedAt && live.updatedAt === old.updatedAt &&
        JSON.stringify(fields(live)) === JSON.stringify(fields(old)) &&
        JSON.stringify(live.media.map(m => m.id)) === JSON.stringify(old.media.map(m => m.id));
      original = same ? { ...live } : { id: old.id, ...fields(old), media: old.media.map(reference) };
      delete original.history;
    }
    const draft = fields(d.fields);
    if (d.fields.quick===true) draft.quick = true;
    const p = d.fields.position;
    if (p && [p.start,p.end,p.top].every(n=>Number.isFinite(n) && n>=0)) {
      draft.position = {start:p.start,end:p.end,top:p.top};
    }
    return { id: d.id, time: d.time, stamp: generateId('stamp'), original, fields: draft,
      records, media, tagInput: String(d.tagInput || '') };
  }) ?? null;
  parsed.diaries = active;
  const templates = extra.templates ? validTemplates(extra.templates) : null;
  return { preferences: prefs, templates, writer: templates ? writerPrefs(extra.writer, templates) : null,
    trash, drafts, trashIncluded: extra.trashIncluded, historyIncluded: extra.historyIncluded };
}
