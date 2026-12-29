import { blobToDataUrl, generateId } from './constants.js';
export { parseBackupData } from './backup.js';

import { createVault, openVault, encodeRecord, decodeRecord } from './vault.js';

const DB_NAME = 'CuteDiaryDB';
const DB_VERSION = 2;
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
      if (!db.objectStoreNames.contains('drafts')) db.createObjectStore('drafts', { keyPath: 'id' });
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

    request.onblocked = () => {
      document.querySelector('.loading-sheet').textContent = '请先保存并关闭其他旧版日记页面，以完成升级。';
    };
    request.onsuccess = () => {
      request.result.onversionchange = () => request.result.close();
      resolve(request.result);
    };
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

const stores = [STORE_DIARIES, STORE_MEDIA, STORE_META];
let activeKey = null;
let activeConfig = null;

export function isEncrypted() { return !!activeKey; }
export function backupKey() {
  return activeKey ? { key: activeKey, salt: activeConfig.salt } : null;
}
export function vaultConfig() {
  return withTransaction('meta', 'readonly', async tx => (await reqPromise(tx.objectStore('meta').get('vault')))?.value);
}

export async function unlock(password) {
  const config = await vaultConfig();
  if (!config) throw new Error('加密设置已更改，请刷新页面');
  activeKey = await openVault(config, password);
  activeConfig = config;
}

async function version(meta) {
  const [rev, vault, draft] = await Promise.all(
    ['libraryRevision', 'vault', 'draftRevision'].map(k => reqPromise(meta.get(k)))
  );
  if (String(vault?.value?.salt) !== String(activeConfig?.salt)) {
    throw new Error('加密设置已变化，请刷新后重新打开');
  }
  return { revision: rev?.value ?? 0, draftRevision: draft?.value ?? 0 };
}

function splitLibrary(rows, revision) {
  const diaries = [], trash = [];
  for (const row of rows) (row.deletedAt ? trash : diaries).push(row);
  return { diaries, trash, revision };
}

// 先读取同一时刻的 Blob 引用，再在事务外做密码运算，以免 IndexedDB 提前提交。
async function snapshot({ files = false, drafts = false } = {}) {
  const names = drafts ? [...stores, 'drafts'] : stores;
  const [rows, media, saved, versions] = await withTransaction(names, 'readonly', tx => Promise.all([
    reqPromise(tx.objectStore('diaries').getAll()),
    files === true ? reqPromise(tx.objectStore('media').getAll()) :
      files ? Promise.all(files.map(id => reqPromise(tx.objectStore('media').get(id)))) : [],
    drafts ? reqPromise(tx.objectStore('drafts').getAll()) : [],
    version(tx.objectStore('meta'))
  ]));
  const result = [];
  for (const row of rows) {
    const d = await decodeRecord(activeKey, 'diaries', row);
    result.push({ ...d, tags: Array.isArray(d.tags) ? d.tags : [], media: Array.isArray(d.media) ? d.media : [] });
  }
  return { rows: result, media, saved, ...versions };
}

export function libraryRevision() {
  return withTransaction('meta', 'readonly', async tx => (await version(tx.objectStore('meta'))).revision);
}

export async function getLibrary() {
  const { rows, revision } = await snapshot();
  return splitLibrary(rows, revision);
}

export async function getAllDiaries() {
  return (await getLibrary()).diaries;
}

async function verifyVersion(meta, expected, checkDraft = false) {
  const current = await version(meta);
  if (current.revision !== expected.revision || (checkDraft && current.draftRevision !== expected.draftRevision)) {
    throw new Error('操作期间本机数据已变化，请重新检查后再试');
  }
}

function commitRevision(meta, revision) {
  meta.put({ key: 'libraryRevision', value: revision + 1 });
  return revision + 1;
}

async function convertRows(name, rows, key, readKey = null) {
  const result = [];
  for (const row of rows) {
    if (!row) continue;
    const plain = readKey ? await decodeRecord(readKey, name, row) : row;
    const encoded = await encodeRecord(key, name, plain);
    if (name === 'drafts') encoded.stamp = row.stamp;
    result.push(encoded);
  }
  return result;
}

export async function changePassword(current, next) {
  if (activeKey) await openVault(activeConfig, current);
  const { config, key } = next == null ? { config: null, key: null } : await createVault(next);
  const source = await snapshot({ files: true, drafts: true });
  const entries = await convertRows('diaries', source.rows, key);
  const media = await convertRows('media', source.media, key, activeKey);
  const drafts = await convertRows('drafts', source.saved, key, activeKey);
  await withTransaction([...stores, 'drafts'], 'readwrite', async tx => {
    const meta = tx.objectStore('meta');
    await verifyVersion(meta, source, true);
    for (const [name, rows] of [['diaries', entries], ['media', media], ['drafts', drafts]]) {
      const store = tx.objectStore(name);
      for (const row of rows) store.put(row);
    }
    // 旧同步文件是明文。切换加密时清除绑定和凭据，原文件不再写入。
    for (const name of ['backupFileHandle', 'backupFileName', 'autoSyncEnabled', 'backupToken',
      'syncedRevision', 'lastSyncAt']) meta.delete(name);
    meta.put({ key: 'vault', value: config });
    commitRevision(meta, source.revision);
  });
  activeKey = key;
  activeConfig = config;
}

export function draftCount() {
  return withTransaction('drafts', 'readonly', tx => reqPromise(tx.objectStore('drafts').count()));
}

export async function getDrafts() {
  const [rows] = await withTransaction(['drafts', 'meta'], 'readonly', tx => Promise.all([
    reqPromise(tx.objectStore('drafts').getAll()), version(tx.objectStore('meta'))
  ]));
  const summaries = [];
  for (const row of rows) {
    const { id, stamp, time, fields, media } = await decodeRecord(activeKey, 'drafts', row, true);
    summaries.push({ id, stamp, time, fields, media });
  }
  return summaries.sort((a,b) => b.time - a.time);
}

export async function loadDraft(id) {
  const [row] = await withTransaction(['drafts', 'meta'], 'readonly', tx => Promise.all([
    reqPromise(tx.objectStore('drafts').get(id)), version(tx.objectStore('meta'))
  ]));
  if (!row) throw new Error('草稿已被删除或保存');
  return decodeRecord(activeKey, 'drafts', row);
}

async function updateDraft(tx, id, row, previous) {
  const meta = tx.objectStore('meta');
  const drafts = tx.objectStore('drafts');
  const { draftRevision } = await version(meta);
  const saved = await reqPromise(drafts.get(id));
  if ((saved?.stamp ?? null) !== previous) {
    const err = new Error('草稿在另一页已更新，请另存一份');
    err.code = 'DRAFT_CONFLICT';
    throw err;
  }
  if (row && !!activeKey !== (row.body instanceof Blob)) throw new Error('加密状态已变化，请重试');
  if (row) drafts.put(row);
  else drafts.delete(id);
  meta.put({ key: 'draftRevision', value: draftRevision + 1 });
}

export async function writeDraft(id, draft, previous) {
  const row = draft ? await encodeRecord(activeKey, 'drafts', { ...draft, id }) : null;
  if (row) row.stamp = generateId('stamp');
  await withTransaction(['drafts', 'meta'], 'readwrite', tx => updateDraft(tx, id, row, previous));
  return row?.stamp ?? null;
}

// expected 是打开编辑器/确认框时的记录。回收站也持有附件，永久删除才释放。
export async function changeDiary({ expected, diary = null, records = [], draft = null }) {
  const source = await snapshot();
  const id = diary?.id ?? expected.id;
  const current = source.rows.find(d => d.id === id) ?? null;
  if (JSON.stringify(current) !== JSON.stringify(expected)) {
    throw new Error('这篇日记已在其他页面更改或删除，请保留修改内容后重新打开');
  }
  const next = source.rows.filter(d => d.id !== id);
  const additions = [];
  if (diary) {
    const existing = new Set(current?.media.map(m => m.id));
    const incoming = new Map(records.map(rec => [rec.id, rec]));
    for (const ref of diary.media) {
      if (existing.has(ref.id)) continue;
      const rec = incoming.get(ref.id);
      if (!isUsableMedia(rec)) throw new Error('新附件不可用，请重新选择照片或视频');
      additions.push(await encodeRecord(activeKey, 'media', rec));
    }
    next.push(diary);
  }
  const unused = new Set(current?.media.map(m => m.id));
  for (const d of next) for (const m of d.media) unused.delete(m.id);
  const row = diary && await encodeRecord(activeKey, 'diaries', diary);
  return withTransaction([...stores, 'drafts'], 'readwrite', async tx => {
    const meta = tx.objectStore('meta');
    await verifyVersion(meta, source);
    if (draft) await updateDraft(tx, draft.id, null, draft.stamp);
    const media = tx.objectStore('media');
    additions.forEach(rec => media.add(rec));
    if (row) tx.objectStore('diaries').put(row);
    else tx.objectStore('diaries').delete(id);
    unused.forEach(key => media.delete(key));
    return { ...splitLibrary(next, commitRevision(meta, source.revision)), removed: [...unused] };
  });
}

export const RETENTION = 30 * 86400000;
export async function purgeExpired() {
  const source = await snapshot();
  const expired = source.rows.filter(d => d.deletedAt && Date.now() - d.deletedAt >= RETENTION);
  if (!expired.length) return false;
  const expiredIds = new Set(expired.map(d => d.id));
  const unused = new Set(expired.flatMap(d => d.media.map(m => m.id)));
  for (const row of source.rows) if (!expiredIds.has(row.id)) row.media.forEach(m => unused.delete(m.id));
  await withTransaction(stores, 'readwrite', async tx => {
    const meta = tx.objectStore('meta');
    await verifyVersion(meta, source);
    expired.forEach(d => tx.objectStore('diaries').delete(d.id));
    unused.forEach(id => tx.objectStore('media').delete(id));
    commitRevision(meta, source.revision);
  });
  return true;
}

export async function getMediaRecord(id, preview = false) {
  const [row] = await withTransaction(['media', 'meta'], 'readonly', tx => Promise.all([
    reqPromise(tx.objectStore('media').get(id)), version(tx.objectStore('meta'))
  ]));
  return decodeRecord(activeKey, 'media', row, preview);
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
  if (handle && (activeKey || await vaultConfig())) throw new Error('加密状态下无法绑定明文文件');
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

// 流式导出保留快照中的文件引用，按需读取并释放单个明文附件。
export async function backupSnapshot(includeMedia = true) {
  const source = await snapshot({ files: includeMedia });
  const { diaries, revision } = splitLibrary(source.rows, source.revision);
  const ids = new Set(), missing = new Set();
  for (const d of diaries) {
    d.media.forEach(m => ids.add(m.id));
    d.pendingMedia?.forEach(id => missing.add(id));
  }
  const records = [];
  if (includeMedia) {
    const byId = new Map(source.media.map(m => [m.id, m]));
    for (const id of ids) {
      const rec = byId.get(id);
      if (!rec || (!activeKey && !isUsableMedia(rec))) missing.add(id);
      else records.push(rec);
    }
  }
  const key = activeKey;
  async function* attachments({ skipDamaged = false } = {}) {
    for (const row of records) {
      let rec;
      try {
        rec = await decodeRecord(key, 'media', row);
        if (!isUsableMedia(rec)) throw new Error('附件不完整');
      } catch (err) {
        if (skipDamaged) continue;
        throw new Error('附件读取失败，请先检查媒体完整性。' + err.message);
      }
      yield rec;
    }
  }
  return { diaries, revision, records, attachments, missing: missing.size };
}

export async function checkMediaIntegrity() {
  const { diaries, records, attachments, missing } = await backupSnapshot(true);
  let found = 0;
  for await (const rec of attachments({ skipDamaged: true })) if (rec) found++;
  return { count: diaries.length, found, missing: missing + records.length - found };
}

export async function buildBackupPayload({ includeMedia = true, allowPartial = false, onProgress } = {}) {
  const { diaries, revision, records, attachments, missing } = await backupSnapshot(includeMedia);
  let incomplete = includeMedia && missing > 0;
  if (incomplete && !allowPartial) {
    throw new Error(`有 ${missing} 个附件缺失或待恢复，已停止完整备份。请合并原备份，或检查媒体完整性后导出可用内容。`);
  }
  const available = new Set();
  const media = [];
  for await (const rec of attachments({ skipDamaged: allowPartial })) {
    available.add(rec.id);
    const { blob, thumbBlob, ...meta } = rec;
    media.push({
      ...meta,
      dataUrl: await blobToDataUrl(blob),
      thumbDataUrl: thumbBlob ? await blobToDataUrl(thumbBlob) : null
    });
    onProgress?.(Math.round(media.length / records.length * 100));
  }
  incomplete ||= media.length !== records.length;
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
  if (activeKey || await vaultConfig()) throw new Error('已开启加密，无法写入明文文件');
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
function mergeBackup(changes, additions, matches, local, incoming, records) {
  const byDiary = new Map(local.map(d => [d.id, d]));
  const files = new Map(records.map(m => [m.id, m]));
  const saved = new Set(matches);
  const imported = new Map();
  const restored = new Set();
  let addedCount = 0;

  function addFile(ref) {
    if (!imported.has(ref.id)) {
      // 新日记与本机文件 ID 碰撞时分配新 ID，不覆盖本机文件。
      const id = saved.has(ref.id) ? generateId('media') : ref.id;
      // 有 ID 却没有可用 Blob 的旧记录也需要补齐。
      additions.push({ ...files.get(ref.id), id });
      imported.set(ref.id, id);
    }
    return { ...ref, id: imported.get(ref.id) };
  }

  for (const d of incoming) {
    const current = byDiary.get(d.id);
    if (!current) {
      const entry = { ...d, media: d.media.map(addFile) };
      changes.set(entry.id, entry);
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
      changes.set(current.id, current);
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
  const source = await snapshot({ files: mode === 'merge' && [...ids] });
  if (mode === 'replace' && expectedRevision !== undefined && expectedRevision !== source.revision) {
    throw new Error('确认期间本机日记已变化，请重新检查后再覆盖');
  }
  const changes = new Map();
  const files = [];
  let result;
  if (mode === 'merge') {
    const matches = [];
    for (const row of source.media) {
      if (!row) continue;
      try {
        const rec = await decodeRecord(activeKey, 'media', row);
        if (isUsableMedia(rec)) matches.push(rec.id);
      } catch (err) {
        // 已通过本机密码校验。认证失败的附件允许用匹配的完整备份修复。
        if (err.code !== 'INVALID_ENCRYPTED_DATA') throw err;
      }
    }
    result = mergeBackup(changes, files, matches, source.rows, diaries, mediaRecords);
    if (!result.addedCount && !result.repairedCount) {
      return { ...result, ...splitLibrary(result.diaries, source.revision) };
    }
  } else {
    diaries.forEach(d => changes.set(d.id, d));
    mediaRecords.forEach(m => files.push(m));
    result = { diaries, addedCount: diaries.length, repairedCount: 0 };
  }
  const rows = await convertRows('diaries', changes.values(), activeKey);
  const encoded = await convertRows('media', files, activeKey);
  return withTransaction(stores, 'readwrite', async tx => {
    const meta = tx.objectStore('meta');
    const entries = tx.objectStore('diaries');
    const media = tx.objectStore('media');
    await verifyVersion(meta, source);
    if (mode === 'replace') {
      entries.clear();
      media.clear();
      rows.forEach(row => entries.add(row));
      encoded.forEach(m => media.add(m));
    } else {
      rows.forEach(row => entries.put(row));
      encoded.forEach(m => media.put(m));
    }
    if (await reqPromise(entries.count()) !== result.diaries.length ||
        (mode === 'replace' && await reqPromise(media.count()) !== mediaRecords.length)) {
      throw new Error('导入数量核对失败');
    }
    return { ...result, ...splitLibrary(result.diaries, commitRevision(meta, source.revision)) };
  });
}
