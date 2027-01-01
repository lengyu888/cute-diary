import { dataUrlToBlob, generateId } from './constants.js';

import { entryFields, validBooks } from './catalog.js';

function check(ok, message) {
  if (!ok) throw new Error('备份文件无效：' + message);
}

function array(value, field) {
  check(value === undefined || Array.isArray(value), field + ' 应为数组');
  return value ?? [];
}

function validId(value) {
  check((typeof value === 'string' && value.trim()) || Number.isSafeInteger(value), '日记或媒体 ID 无效');
  return String(value);
}

function validDate(value) {
  check((typeof value === 'string' || typeof value === 'number') &&
    Number.isFinite(new Date(value).getTime()), '日期无效');
  return value;
}

function decode(url, kind) {
  check(typeof url === 'string' && url.startsWith('data:'), '缺少媒体数据');
  const blob = dataUrlToBlob(url);
  check(blob.size > 0 && (blob.type.startsWith(kind + '/') || blob.type === 'application/octet-stream'),
    '媒体内容为空或类型不符');
  return blob;
}

function mediaMeta(item, source) {
  const type = item.type ?? source?.type;
  check(['image','video','audio'].includes(type), '媒体类型无效');
  check(!source || type === source.type, '同一媒体的类型不一致');
  return {
    id: validId(item.id), type,
    ...(typeof item.caption==='string' && item.caption ? {caption:item.caption} : {}),
    name: String(item.name || source?.name || '媒体文件'),
    size: source?.size ?? item.size ?? 0,
    mimeType: String(item.mimeType || source?.mimeType || ''),
    duration: item.duration ?? source?.duration ?? null
  };
}

// 兼容 dairy.html 的内嵌媒体、旧 v2 轻量备份及完整备份。在开启写事务之前完成解码。
export function parseBackupData(rawJson, archiveFiles = null) {
  const data = typeof rawJson === 'string' ? JSON.parse(rawJson) : rawJson;
  check(Array.isArray(data?.diaries), '缺少 diaries 数组');
  check(data.format === undefined || data.format === 'cute-diary-backup', '无法识别的格式');
  check(data.version === undefined || ['1', '1.0', '2', '2.0', '2.1'].includes(String(data.version)), '不支持的版本');
  check(data.includesMedia === undefined || typeof data.includesMedia === 'boolean', '媒体标记无效');
  const light = data.includesMedia === false;
  const incomplete = data.incomplete === true;
  const records = new Map();
  const diaryIds = new Set();
  const referenced = new Set();

  function addRecord(item) {
    const id = validId(item?.id);
    check(!records.has(id), '媒体 ID 重复');
    const type = item.type || (item.dataUrl?.startsWith('data:video/') ? 'video' : item.dataUrl?.startsWith('data:audio/') ? 'audio' : 'image');
    const blob = archiveFiles ? archiveFiles.get(item.path) : decode(item.dataUrl, type);
    check(blob?.size && (blob.type.startsWith(type + '/') || blob.type === 'application/octet-stream'), '附件内容无效');
    check(!item.size || item.size === blob.size, '媒体大小与备份记录不一致');
    const meta = mediaMeta({ ...item, id, type, size: blob.size, mimeType: item.mimeType || blob.type });
    records.set(id, {
      ...meta, blob,
      thumbBlob: archiveFiles ? archiveFiles.get(item.thumbPath) || null : item.thumbDataUrl ? decode(item.thumbDataUrl, 'image') : null,
      createdAt: validDate(item.createdAt ?? new Date().toISOString())
    });
    return meta;
  }

  array(data.media, 'media').forEach(addRecord);
  const diaries = data.diaries.map(raw => {
    const id = validId(raw?.id);
    check(!diaryIds.has(id), '日记 ID 重复');
    diaryIds.add(id);
    const date = validDate(raw.date ?? raw.createdAt);
    for (const field of ['title', 'content', 'mood', 'weather']) {
      check(raw[field] == null || typeof raw[field] === 'string', field + ' 应为文字');
    }
    const pending = array(raw.pendingMedia, 'pendingMedia').map(validId);
    const media = [];
    for (const item of array(raw.media, '日记 media')) {
      const key = validId(item?.id);
      if (light) {
        pending.push(key); // 旧版轻量文件把附件信息保留在 media 中
      } else {
        const source = records.get(key);
        check(source, '缺少日记引用的媒体，请使用完整的备份文件');
        media.push(mediaMeta(item, source));
      }
    }
    for (const [field, type, label] of [['images', 'image', '照片'], ['videos', 'video', '视频']]) {
      array(raw[field], field).forEach((dataUrl, i) => {
        media.push(addRecord({ id: generateId(type), type, dataUrl, name: label + '_' + (i + 1), createdAt: date }));
      });
    }
    check(light || incomplete || !pending.length, '完整备份仍有待恢复的媒体');
    const ids = media.map(m => m.id);
    check(new Set([...ids, ...pending]).size === ids.length + pending.length, '同一日记中媒体引用重复');
    ids.forEach(key => referenced.add(key));
    return {
      ...(raw.favorite === true ? { favorite: true } : {}),
      ...(raw.pinned === true ? { pinned: true } : {}),
      ...entryFields(raw), id, date, title: raw.title || '', content: raw.content || '',
      mood: raw.mood || '', weather: raw.weather || '',
      tags: array(raw.tags, 'tags').map(t => String(t).trim()).filter(Boolean),
      createdAt: validDate(raw.createdAt ?? date), updatedAt: validDate(raw.updatedAt ?? date),
      media, ...(pending.length ? { pendingMedia: pending } : {})
    };
  });
  check(!light || !records.size, '轻量备份包含媒体数据');
  check(referenced.size === records.size, '存在没有对应日记的媒体');
  const books = validBooks(data.books ?? []);
  return { diaries, mediaRecords: [...records.values()], light, incomplete, books };
}
