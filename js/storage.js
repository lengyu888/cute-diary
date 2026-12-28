import { blobToDataUrl, dataUrlToBlob, generateId } from './constants.js';

const DB_NAME = 'CuteDiaryDB';
const DB_VERSION = 1;
const STORE_DIARIES = 'diaries';
const STORE_MEDIA = 'media';
const STORE_META = 'meta';

let dbPromise = null;

function openDB() {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve, reject) => {
    if (!('indexedDB' in window)) {
      reject(new Error('当前浏览器不支持 IndexedDB，无法启用本地存储'));
      return;
    }
    const request = indexedDB.open(DB_NAME, DB_VERSION);

    request.onupgradeneeded = (event) => {
      const db = event.target.result;
      if (!db.objectStoreNames.contains(STORE_DIARIES)) {
        const diaryStore = db.createObjectStore(STORE_DIARIES, { keyPath: 'id' });
        diaryStore.createIndex('date', 'date', { unique: false });
      }
      if (!db.objectStoreNames.contains(STORE_MEDIA)) {
        db.createObjectStore(STORE_MEDIA, { keyPath: 'id' });
      }
      if (!db.objectStoreNames.contains(STORE_META)) {
        db.createObjectStore(STORE_META, { keyPath: 'key' });
      }
    };

    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error || new Error('打开本地数据库失败'));
  });
  return dbPromise;
}

function txDone(tx) {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error || new Error('数据库操作失败'));
    tx.onabort = () => reject(tx.error || new Error('数据库操作被中止'));
  });
}

function reqPromise(req) {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error || new Error('数据库请求失败'));
  });
}

export async function getAllDiaries() {
  const db = await openDB();
  const tx = db.transaction(STORE_DIARIES, 'readonly');
  const rows = await reqPromise(tx.objectStore(STORE_DIARIES).getAll());
  return (rows || []).map((d) => ({
    ...d,
    tags: Array.isArray(d.tags) ? d.tags : [],
    media: Array.isArray(d.media) ? d.media : []
  }));
}

export async function saveDiaryRecord(diary) {
  const db = await openDB();
  const tx = db.transaction(STORE_DIARIES, 'readwrite');
  tx.objectStore(STORE_DIARIES).put(diary);
  await txDone(tx);
  return diary;
}

export async function deleteDiaryRecord(id) {
  const db = await openDB();
  const tx = db.transaction(STORE_DIARIES, 'readwrite');
  tx.objectStore(STORE_DIARIES).delete(id);
  await txDone(tx);
}

export async function saveMediaRecord(record) {
  const db = await openDB();
  const tx = db.transaction(STORE_MEDIA, 'readwrite');
  tx.objectStore(STORE_MEDIA).put(record);
  await txDone(tx);
  return record;
}

export async function getMediaRecord(id) {
  const db = await openDB();
  const tx = db.transaction(STORE_MEDIA, 'readonly');
  return reqPromise(tx.objectStore(STORE_MEDIA).get(id));
}

export async function deleteMediaRecords(ids) {
  if (!ids || ids.length === 0) return;
  const db = await openDB();
  const tx = db.transaction(STORE_MEDIA, 'readwrite');
  const store = tx.objectStore(STORE_MEDIA);
  ids.forEach((id) => store.delete(id));
  await txDone(tx);
}

export async function gcOrphanMedia(diaries) {
  const usedIds = new Set();
  diaries.forEach((d) => {
    (d.media || []).forEach((m) => usedIds.add(m.id));
  });
  const db = await openDB();
  const tx = db.transaction(STORE_MEDIA, 'readwrite');
  const store = tx.objectStore(STORE_MEDIA);
  const allKeys = await reqPromise(store.getAllKeys());
  let removed = 0;
  allKeys.forEach((key) => {
    if (!usedIds.has(key)) {
      store.delete(key);
      removed += 1;
    }
  });
  await txDone(tx);
  return removed;
}

export async function getMeta(key, fallback = null) {
  try {
    const db = await openDB();
    const tx = db.transaction(STORE_META, 'readonly');
    const result = await reqPromise(tx.objectStore(STORE_META).get(key));
    return result ? result.value : fallback;
  } catch {
    return fallback;
  }
}

export async function setMeta(key, value) {
  const db = await openDB();
  const tx = db.transaction(STORE_META, 'readwrite');
  tx.objectStore(STORE_META).put({ key, value });
  await txDone(tx);
}

export async function getStorageEstimate() {
  if (navigator.storage && typeof navigator.storage.estimate === 'function') {
    try {
      const { usage = 0, quota = 0 } = await navigator.storage.estimate();
      return { usage, quota };
    } catch {
      return null;
    }
  }
  return null;
}

export function isFileSystemAccessSupported() {
  return typeof window !== 'undefined' && typeof window.showSaveFilePicker === 'function';
}

export async function pickBackupFile(suggestedName = 'cute_diary_backup.json') {
  if (!isFileSystemAccessSupported()) {
    throw new Error('当前浏览器不支持直接绑定本地文件，请使用「导出/导入 JSON」备份');
  }
  const handle = await window.showSaveFilePicker({
    suggestedName,
    types: [{ description: '日记备份文件 (JSON)', accept: { 'application/json': ['.json'] } }]
  });
  await setMeta('backupFileHandle', handle);
  await setMeta('backupFileName', handle.name);
  return handle;
}

export async function getSavedBackupHandle() {
  const handle = await getMeta('backupFileHandle', null);
  const name = await getMeta('backupFileName', '');
  return { handle, name };
}

export async function clearBackupHandle() {
  await setMeta('backupFileHandle', null);
  await setMeta('backupFileName', '');
  await setMeta('autoSyncEnabled', false);
}

export async function verifyHandlePermission(handle, request = false) {
  if (!handle || typeof handle.queryPermission !== 'function') return false;
  const opts = { mode: 'readwrite' };
  if ((await handle.queryPermission(opts)) === 'granted') return true;
  if (request && typeof handle.requestPermission === 'function') {
    return (await handle.requestPermission(opts)) === 'granted';
  }
  return false;
}

export async function buildBackupPayload({ diaries, includeMedia = true, onProgress } = {}) {
  const mediaList = [];
  if (includeMedia) {
    const mediaIds = [];
    const seen = new Set();
    diaries.forEach((d) => {
      (d.media || []).forEach((m) => {
        if (!seen.has(m.id)) {
          seen.add(m.id);
          mediaIds.push(m.id);
        }
      });
    });

    for (let i = 0; i < mediaIds.length; i += 1) {
      const id = mediaIds[i];
      const rec = await getMediaRecord(id);
      if (rec && rec.blob) {
        const dataUrl = await blobToDataUrl(rec.blob);
        const thumbDataUrl = rec.thumbBlob ? await blobToDataUrl(rec.thumbBlob) : null;
        mediaList.push({
          id: rec.id,
          type: rec.type,
          mimeType: rec.mimeType || rec.blob.type,
          name: rec.name || '未命名媒体',
          size: rec.size || rec.blob.size,
          duration: rec.duration || null,
          createdAt: rec.createdAt || new Date().toISOString(),
          dataUrl,
          thumbDataUrl
        });
      }
      if (typeof onProgress === 'function') {
        onProgress(Math.round(((i + 1) / Math.max(mediaIds.length, 1)) * 100));
      }
    }
  }

  return {
    format: 'cute-diary-backup',
    version: '2.0',
    exportedAt: new Date().toISOString(),
    includesMedia: includeMedia,
    diaries: diaries.map((d) => ({
      id: d.id,
      title: d.title || '',
      content: d.content || '',
      mood: d.mood || '',
      weather: d.weather || '',
      tags: Array.isArray(d.tags) ? d.tags : [],
      date: d.date,
      createdAt: d.createdAt || d.date,
      updatedAt: d.updatedAt || d.date,
      media: Array.isArray(d.media) ? d.media : []
    })),
    media: mediaList
  };
}

export async function writeBackupToHandle(handle, payload) {
  const granted = await verifyHandlePermission(handle, false);
  if (!granted) {
    const err = new Error('需要重新授权本地备份文件的写入权限');
    err.code = 'PERMISSION_REQUIRED';
    throw err;
  }
  const writable = await handle.createWritable();
  await writable.write(JSON.stringify(payload, null, 2));
  await writable.close();
  const now = new Date().toISOString();
  await setMeta('lastSyncAt', now);
  return now;
}

/**
 * 解析并导入备份 JSON（自动兼容旧版 dairy.html 的 v1 Base64 格式与新版 v2 格式）
 * 返回标准化后的 { diaries, mediaRecords }
 */
export function parseBackupData(rawJson) {
  const data = typeof rawJson === 'string' ? JSON.parse(rawJson) : rawJson;
  if (!data || !Array.isArray(data.diaries)) {
    throw new Error('备份文件格式不正确：缺少 diaries 数组');
  }

  const mediaRecords = [];
  const mediaById = new Map();

  // 新版 v2 media 数组
  if (Array.isArray(data.media)) {
    data.media.forEach((item) => {
      if (!item || !item.id || !item.dataUrl) return;
      const blob = dataUrlToBlob(item.dataUrl);
      const thumbBlob = item.thumbDataUrl ? dataUrlToBlob(item.thumbDataUrl) : null;
      const rec = {
        id: item.id,
        blob,
        thumbBlob,
        type: item.type || (blob.type.startsWith('video/') ? 'video' : 'image'),
        mimeType: item.mimeType || blob.type,
        name: item.name || (blob.type.startsWith('video/') ? '视频' : '图片'),
        size: item.size || blob.size,
        duration: item.duration || null,
        createdAt: item.createdAt || new Date().toISOString()
      };
      mediaRecords.push(rec);
      mediaById.set(rec.id, rec);
    });
  }

  const diaries = data.diaries.map((raw) => {
    const id = raw.id ? String(raw.id) : generateId('diary');
    const date = raw.date || raw.createdAt || new Date().toISOString();
    const mediaMeta = Array.isArray(raw.media)
      ? raw.media.map((m) => ({
        id: m.id,
        type: m.type,
        name: m.name || '媒体文件',
        size: m.size || 0,
        mimeType: m.mimeType || '',
        duration: m.duration || null
      }))
      : [];

    // 兼容旧版 v1 images / videos（内嵌 dataURL）
    if (Array.isArray(raw.images)) {
      raw.images.forEach((imgData, idx) => {
        if (typeof imgData !== 'string' || !imgData.startsWith('data:')) return;
        const mId = generateId('img');
        const blob = dataUrlToBlob(imgData);
        const rec = {
          id: mId,
          blob,
          thumbBlob: null,
          type: 'image',
          mimeType: blob.type || 'image/jpeg',
          name: `照片_${idx + 1}`,
          size: blob.size,
          duration: null,
          createdAt: date
        };
        mediaRecords.push(rec);
        mediaById.set(mId, rec);
        mediaMeta.push({
          id: mId,
          type: 'image',
          name: rec.name,
          size: rec.size,
          mimeType: rec.mimeType,
          duration: null
        });
      });
    }

    if (Array.isArray(raw.videos)) {
      raw.videos.forEach((vidData, idx) => {
        if (typeof vidData !== 'string' || !vidData.startsWith('data:')) return;
        const mId = generateId('vid');
        const blob = dataUrlToBlob(vidData);
        const rec = {
          id: mId,
          blob,
          thumbBlob: null,
          type: 'video',
          mimeType: blob.type || 'video/webm',
          name: `视频_${idx + 1}`,
          size: blob.size,
          duration: null,
          createdAt: date
        };
        mediaRecords.push(rec);
        mediaById.set(mId, rec);
        mediaMeta.push({
          id: mId,
          type: 'video',
          name: rec.name,
          size: rec.size,
          mimeType: rec.mimeType,
          duration: null
        });
      });
    }

    return {
      id,
      title: typeof raw.title === 'string' ? raw.title : '',
      content: typeof raw.content === 'string' ? raw.content : '',
      mood: typeof raw.mood === 'string' ? raw.mood : '',
      weather: typeof raw.weather === 'string' ? raw.weather : '',
      tags: Array.isArray(raw.tags) ? raw.tags.map((t) => String(t).trim()).filter(Boolean) : [],
      date,
      createdAt: raw.createdAt || date,
      updatedAt: raw.updatedAt || date,
      media: mediaMeta
    };
  });

  return { diaries, mediaRecords };
}

export async function applyImportedData({ diaries, mediaRecords, mode = 'merge' }) {
  const db = await openDB();
  let finalDiaries = diaries;
  let addedCount = diaries.length;

  if (mode === 'merge') {
    const existing = await getAllDiaries();
    const existingIds = new Set(existing.map((d) => d.id));
    const newDiaries = diaries.filter((d) => !existingIds.has(d.id));
    addedCount = newDiaries.length;
    finalDiaries = [...existing, ...newDiaries];

    // 只写入被新日记引用的媒体
    const neededMediaIds = new Set();
    newDiaries.forEach((d) => d.media.forEach((m) => neededMediaIds.add(m.id)));
    const filteredMedia = mediaRecords.filter((m) => neededMediaIds.has(m.id));

    const tx = db.transaction([STORE_DIARIES, STORE_MEDIA], 'readwrite');
    const diaryStore = tx.objectStore(STORE_DIARIES);
    const mediaStore = tx.objectStore(STORE_MEDIA);
    newDiaries.forEach((d) => diaryStore.put(d));
    filteredMedia.forEach((m) => mediaStore.put(m));
    await txDone(tx);
  } else {
    const tx = db.transaction([STORE_DIARIES, STORE_MEDIA], 'readwrite');
    const diaryStore = tx.objectStore(STORE_DIARIES);
    const mediaStore = tx.objectStore(STORE_MEDIA);
    diaryStore.clear();
    mediaStore.clear();
    diaries.forEach((d) => diaryStore.put(d));
    mediaRecords.forEach((m) => mediaStore.put(m));
    await txDone(tx);
  }

  return { diaries: finalDiaries, addedCount };
}
