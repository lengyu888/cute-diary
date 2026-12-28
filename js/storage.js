import { blobToDataUrl, generateId } from './constants.js';
export { parseBackupData } from './backup.js';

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
    tx.onabort = () => reject(tx.error || new Error('数据库操作被中止'));
  });
}

function reqPromise(req) {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error || new Error('数据库请求失败'));
  });
}

// 事务内只等待本事务的 IndexedDB 请求。文件读写和 Base64 转换都在事务外完成。
async function withTransaction(names, mode, action) {
  const db = await openDB();
  const tx = db.transaction(names, mode);
  const done = txDone(tx);
  try {
    const result = await action(tx);
    await done;
    return result;
  } catch (err) {
    // put/add 本身也可能同步抛错，此时之前排队的 clear 等请求不会自动回滚。
    try { tx.abort(); } catch { /* 已中止 */ }
    await done.catch(() => {});
    throw err;
  }
}

function withLibrary(mode, action) {
  return withTransaction([STORE_DIARIES, STORE_MEDIA, STORE_META], mode, tx => action({
    entries: tx.objectStore(STORE_DIARIES),
    media: tx.objectStore(STORE_MEDIA),
    meta: tx.objectStore(STORE_META)
  }));
}

async function readLibrary({ entries, meta }) {
  const [rows, version] = await Promise.all([
    reqPromise(entries.getAll()),
    reqPromise(meta.get('libraryRevision'))
  ]);
  const diaries = rows.map(d => ({
    ...d,
    tags: Array.isArray(d.tags) ? d.tags : [],
    media: Array.isArray(d.media) ? d.media : []
  }));
  return { diaries, revision: version?.value ?? 0 };
}

export function getLibrary() {
  return withLibrary('readonly', readLibrary);
}

export async function getAllDiaries() {
  return (await getLibrary()).diaries;
}

function commitRevision(meta, revision) {
  meta.put({ key: 'libraryRevision', value: revision + 1 });
  return revision + 1;
}

// expected 是打开编辑器/删除确认框时的记录。其他标签页对无关日记的改动可以并存。
export function changeDiary({ expected, diary = null, records = [] }) {
  return withLibrary('readwrite', async stores => {
    const { entries, media, meta } = stores;
    const { diaries, revision } = await readLibrary(stores);
    const id = diary?.id ?? expected.id;
    const current = diaries.find(d => d.id === id) ?? null;
    if (JSON.stringify(current) !== JSON.stringify(expected)) {
      throw new Error('这篇日记已在其他页面更改或删除，请保留修改内容后重新打开');
    }
    const next = diaries.filter(d => d.id !== id);
    if (diary) {
      const existing = new Set(current?.media.map(m => m.id));
      const incoming = new Map(records.map(rec => [rec.id, rec]));
      for (const ref of diary.media) {
        if (existing.has(ref.id)) continue;
        const rec = incoming.get(ref.id);
        if (!isUsableMedia(rec)) throw new Error('新附件不可用，请重新选择照片或视频');
        media.add(rec);
      }
      entries.put(diary);
      next.push(diary);
    } else {
      entries.delete(id);
    }

    // 只处理本次改动涉及的旧附件，其他日记仍引用的附件必须保留。
    const unused = new Set(current?.media.map(m => m.id));
    if (unused.size) {
      next.forEach(d => d.media.forEach(m => unused.delete(m.id)));
      unused.forEach(key => media.delete(key));
    }
    return { diaries: next, revision: commitRevision(meta, revision), removed: [...unused] };
  });
}

export async function getMediaRecord(id) {
  const db = await openDB();
  const tx = db.transaction(STORE_MEDIA, 'readonly');
  return reqPromise(tx.objectStore(STORE_MEDIA).get(id));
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

function setMetadata(values) {
  return withTransaction(STORE_META, 'readwrite', tx => {
    const store = tx.objectStore(STORE_META);
    for (const [key, value] of Object.entries(values)) store.put({ key, value });
  });
}

export function setMeta(key, value) {
  return setMetadata({ [key]: value });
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
  return handle;
}

export async function getSavedBackupHandle() {
  const db = await openDB();
  const store = db.transaction(STORE_META, 'readonly').objectStore(STORE_META);
  const read = async key => (await reqPromise(store.get(key)))?.value;
  const [handle, name, enabled, token, syncedRevision, lastSyncAt] = await Promise.all(
    ['backupFileHandle', 'backupFileName', 'autoSyncEnabled', 'backupToken', 'syncedRevision', 'lastSyncAt'].map(read)
  );
  return { handle, name, enabled: Boolean(enabled), token, syncedRevision, lastSyncAt };
}

export async function setBackupHandle(handle) {
  const token = generateId('binding');
  await setMetadata({
    backupFileHandle: handle, backupFileName: handle?.name || '', backupToken: token,
    autoSyncEnabled: !!handle, syncedRevision: null, lastSyncAt: null
  });
  return token;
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

function isUsableMedia(rec) {
  return rec?.blob instanceof Blob && rec.blob.size > 0 && (!rec.size || rec.size === rec.blob.size);
}

// 在同一个只读事务中获取日记与附件的快照，避免混入另一标签页刚刚提交的不同版本。
async function backupSnapshot(includeMedia) {
  return withLibrary('readonly', async stores => {
    const { diaries, revision } = await readLibrary(stores);
    const ids = new Set();
    const missing = new Set();
    for (const d of diaries) {
      d.media.forEach(m => ids.add(m.id));
      d.pendingMedia?.forEach(id => missing.add(id));
    }
    const records = [];
    if (includeMedia) {
      const values = await Promise.all([...ids].map(id => reqPromise(stores.media.get(id))));
      let i = 0;
      for (const id of ids) {
        const rec = values[i++];
        if (!isUsableMedia(rec)) missing.add(id);
        else records.push(rec);
      }
    }
    return { diaries, revision, records, missing: missing.size };
  });
}

export async function checkMediaIntegrity() {
  const { diaries, records, missing } = await backupSnapshot(true);
  return { count: diaries.length, found: records.length, missing };
}

export async function buildBackupPayload({ includeMedia = true, allowPartial = false, onProgress } = {}) {
  const { diaries, revision, records, missing } = await backupSnapshot(includeMedia);
  const incomplete = includeMedia && missing > 0;
  if (incomplete && !allowPartial) {
    throw new Error(`有 ${missing} 个附件缺失或待恢复，已停止完整备份。请合并原备份，或检查媒体完整性后导出可用内容。`);
  }
  const available = new Set(records.map(rec => rec.id));
  const media = [];
  for (const rec of records) {
    const { blob, thumbBlob, ...meta } = rec;
    media.push({
      ...meta,
      dataUrl: await blobToDataUrl(blob),
      thumbDataUrl: thumbBlob ? await blobToDataUrl(thumbBlob) : null
    });
    onProgress?.(Math.round(media.length / records.length * 100));
  }
  return {
    format: 'cute-diary-backup',
    version: '2.0',
    exportedAt: new Date().toISOString(),
    includesMedia: includeMedia,
    ...(incomplete ? { incomplete: true } : {}),
    revision,
    diaries: diaries.map(d => {
      if (includeMedia && !incomplete) return d;
      const pending = new Set(d.pendingMedia || []);
      const refs = [];
      for (const m of d.media) {
        if (available.has(m.id)) refs.push(m);
        else pending.add(m.id);
      }
      return { ...d, media: refs, pendingMedia: [...pending] };
    }),
    media
  };
}

export async function writeBackupToHandle(handle, payload) {
  if (!payload.includesMedia || payload.incomplete) throw new Error('同步文件只能写入完整备份');
  if (!await verifyHandlePermission(handle)) {
    const err = new Error('需要重新授权本地备份文件的写入权限');
    err.code = 'PERMISSION_REQUIRED';
    throw err;
  }
  const writable = await handle.createWritable();
  try {
    await writable.write(JSON.stringify(payload, null, 2));
    await writable.close();
  } catch (err) {
    try { await writable.abort(); } catch { /* 写入流可能已经关闭 */ }
    throw err;
  }
  const now = new Date().toISOString();
  await setMetadata({ lastSyncAt: now, syncedRevision: payload.revision });
  return now;
}

// 同 ID 的日记只补回明确缺失的附件，保留本机修改及主动移除附件的决定。
async function mergeBackup({ entries, media }, local, incoming, records) {
  const byDiary = new Map(local.map(d => [d.id, d]));
  const files = new Map(records.map(m => [m.id, m]));
  const matches = await Promise.all(records.map(rec => reqPromise(media.get(rec.id))));
  const saved = new Set(matches.filter(isUsableMedia).map(rec => rec.id));
  const imported = new Map();
  const restored = new Set();
  let addedCount = 0;

  function addFile(ref) {
    if (!imported.has(ref.id)) {
      // 新日记与本机文件 ID 碰撞时分配新 ID，不覆盖本机文件。
      const id = saved.has(ref.id) ? generateId('media') : ref.id;
      // 有 ID 却没有可用 Blob 的旧记录也需要补齐。
      media.put({ ...files.get(ref.id), id });
      imported.set(ref.id, id);
    }
    return { ...ref, id: imported.get(ref.id) };
  }

  for (const d of incoming) {
    const current = byDiary.get(d.id);
    if (!current) {
      const entry = { ...d, media: d.media.map(addFile) };
      entries.add(entry);
      byDiary.set(d.id, entry);
      addedCount++;
      continue;
    }
    const pending = new Set(current.pendingMedia || []);
    const linked = new Set(current.media.map(m => m.id));
    for (const ref of d.media) {
      if (pending.delete(ref.id)) {
        const added = addFile(ref);
        current.media.push(added);
        restored.add(added.id);
      } else if (linked.has(ref.id) && !saved.has(ref.id)) {
        // 旧版轻量导入会留下正常引用，却没有对应 Blob。
        restored.add(addFile(ref).id);
      }
    }
    if (pending.size !== (current.pendingMedia?.length || 0)) {
      if (pending.size) current.pendingMedia = [...pending];
      else delete current.pendingMedia;
      entries.put(current);
    }
  }
  return { diaries: [...byDiary.values()], addedCount, repairedCount: restored.size };
}

export async function applyImportedData({ diaries, mediaRecords, mode = 'merge', expectedRevision }) {
  if (!['merge', 'replace'].includes(mode)) throw new Error('未知导入方式');
  const ids = new Set(mediaRecords.map(m => m.id));
  if (ids.size !== mediaRecords.length || mediaRecords.some(m => !isUsableMedia(m)) ||
      new Set(diaries.map(d => d.id)).size !== diaries.length ||
      diaries.some(d => d.media.some(m => !ids.has(m.id)))) {
    throw new Error('日记或媒体重复、缺失，已取消导入');
  }
  return withLibrary('readwrite', async stores => {
    const { entries, media, meta } = stores;
    const { diaries: local, revision } = await readLibrary(stores);
    let result;
    if (mode === 'merge') {
      result = await mergeBackup(stores, local, diaries, mediaRecords);
      if (!result.addedCount && !result.repairedCount) return { ...result, revision };
    } else {
      if (expectedRevision !== undefined && expectedRevision !== revision) {
        throw new Error('确认期间本机日记已变化，请重新检查后再覆盖');
      }
      entries.clear();
      media.clear();
      diaries.forEach(d => entries.add(d));
      mediaRecords.forEach(m => media.add(m));
      result = { diaries, addedCount: diaries.length, repairedCount: 0 };
    }
    // 在提交前核对，异常时仍可中止整批写入。
    const count = await reqPromise(entries.count());
    if (count !== result.diaries.length ||
        (mode === 'replace' && await reqPromise(media.count()) !== mediaRecords.length)) {
      throw new Error('导入数量核对失败');
    }
    return { ...result, revision: commitRevision(meta, revision) };
  });
}
