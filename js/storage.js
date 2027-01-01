import { bookId, validBooks, validTemplates } from './catalog.js';
import { writerPrefs } from './writer-prefs.js';
import { fileJobs } from './jobs.js';
import { blobToDataUrl, generateId } from './constants.js';
export { parseBackupData } from './backup.js';

import { createVault, openVault, encodeRecord, decodeRecord } from './vault.js';

const DB_NAME = 'CuteDiaryDB';
const DB_VERSION = 3;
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
      if (!db.objectStoreNames.contains('summaries')) db.createObjectStore('summaries', { keyPath: 'id' });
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

const stores = [STORE_DIARIES, STORE_MEDIA, STORE_META, 'summaries'];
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
  const [rev, vault, draft, limit] = await Promise.all(
    ['libraryRevision', 'vault', 'draftRevision', 'historyLimit'].map(k => reqPromise(meta.get(k)))
  );
  if (String(vault?.value?.salt) !== String(activeConfig?.salt)) {
    throw new Error('加密设置已变化，请刷新后重新打开');
  }
  return { revision: rev?.value ?? 0, draftRevision: draft?.value ?? 0, historyLimit: limit?.value ?? 5 };
}

async function mapRows(rows, fn) {
  const result = [];
  // 限制并发的 Blob 读取，避免一次性创建数千个解密任务。
  for (let i = 0; i < rows.length; i += 32) {
    result.push(...await Promise.all(rows.slice(i, i + 32).map(row => fn(row))));
  }
  return result;
}

function normalize(d) {
  return { ...d, tags: Array.isArray(d.tags) ? d.tags : [], media: Array.isArray(d.media) ? d.media : [] };
}

export function summaryOf(row) {
  const { content, history, ...fields } = row;
  return { ...fields, preview: (content || '').slice(0, 140) };
}

function encodeSummaries(rows, key = activeKey) {
  return mapRows(rows, row => encodeRecord(key, 'summaries', summaryOf(row)));
}

async function readOne(id) {
  const [raw, versions] = await withTransaction(stores, 'readonly', tx => Promise.all([
    reqPromise(tx.objectStore('diaries').get(id)), version(tx.objectStore('meta'))
  ]));
  const diary = raw ? normalize(await decodeRecord(activeKey, 'diaries', raw)) : null;
  return { diary, ...versions };
}

export async function getDiary(id) {
  return (await readOne(id)).diary;
}

// 回顾只读取所选时段里预览可能被截断的正文。共用一次只读事务，不扫描其他手账。
export async function reviewTexts(ids, revision) {
  const key=activeKey;
  const [rows, current]=await withTransaction(['diaries','meta'],'readonly',tx=>Promise.all([
    Promise.all(ids.map(id=>reqPromise(tx.objectStore('diaries').get(id)))),
    version(tx.objectStore('meta'))
  ]));
  if (current.revision!==revision) throw new Error('日记已更新，请重新打开回顾。');
  return mapRows(rows,async raw=>{
    const row=await decodeRecord(key,'diaries',raw);
    if (!row || row.deletedAt) throw new Error('日记已变化，请重新打开回顾。');
    return row.content || '';
  });
}

async function workspace(raw) {
  if (!raw) return { books: [], templates: [], writer: writerPrefs(), writingRevision:0 };
  const data = await decodeRecord(activeKey, 'workspace', raw.value);
  const templates = validTemplates(data.templates);
  return { books:data.books, templates, writer:writerPrefs(data.writer,templates), writingRevision:raw.writingRevision ?? 0 };
}

async function packWorkspace(value, key = activeKey) {
  const data = { id: 'workspace', books: validBooks(value.books), templates: validTemplates(value.templates) };
  data.writer = writerPrefs(value.writer, data.templates);
  return { key: 'workspace', value: await encodeRecord(key, 'workspace', data) };
}

// 书写偏好只随整库迁移导出。单独记版本，避免每次插入表情都重新同步全部附件。
async function putWorkspace(meta, packed, previous, writingOnly = false) {
  const current = await reqPromise(meta.get('workspace'));
  const revision = current?.writingRevision ?? 0;
  if (revision !== (previous.writingRevision ?? 0)) {
    throw new Error('书写设置已在另一页修改，请重新打开后再试');
  }
  packed.writingRevision = writingOnly ? revision + 1 : revision;
  meta.put(packed);
}

export async function latestWriting(since, revision) {
  const raw = await withTransaction('meta','readonly',async tx => {
    const meta = tx.objectStore('meta');
    if ((await version(meta)).revision !== revision) return;
    return reqPromise(meta.get('workspace'));
  });
  if (raw?.writingRevision > since) return workspace(raw);
}

export async function saveWorkspace(value, revision, writingOnly = false) {
  const packed = await packWorkspace(value);
  return withTransaction('meta', 'readwrite', async tx => {
    const meta = tx.objectStore('meta');
    await verifyVersion(meta, { revision });
    await putWorkspace(meta,packed,value,writingOnly);
    return writingOnly ? revision : commitRevision(meta, revision);
  });
}

export async function getTimeline(retry = true) {
  const [rows, total, current, raw] = await withTransaction(stores, 'readonly', tx => Promise.all([
    reqPromise(tx.objectStore('summaries').getAll()),
    reqPromise(tx.objectStore('diaries').count()), version(tx.objectStore('meta')), reqPromise(tx.objectStore('meta').get('workspace'))
  ]));
  if (rows.length === total) {
    return { ...splitLibrary(await mapRows(rows, row => decodeRecord(activeKey, 'summaries', row)), current.revision),
      workspace: await workspace(raw) };
  }
  // 旧库首次解锁后才建立摘要。空间不足时仍可阅读和导出原始库。
  const source = await snapshot();
  try {
    const index = await encodeSummaries(source.rows);
    await withTransaction(stores, 'readwrite', async tx => {
      await verifyVersion(tx.objectStore('meta'), source);
      const summaries = tx.objectStore('summaries');
      summaries.clear();
      for (const row of index) summaries.put(row);
    });
  } catch (err) {
    if (retry && err.code === 'REVISION_CHANGED') return getTimeline(false);
    if (err.name !== 'QuotaExceededError') throw err;
  }
  return { ...splitLibrary(source.rows.map(summaryOf), source.revision), workspace: source.workspace };
}

export async function searchRows(revision) {
  const [rows, current] = await withTransaction(stores, 'readonly', tx => Promise.all([
    reqPromise(tx.objectStore('diaries').getAll()), version(tx.objectStore('meta'))
  ]));
  if (current.revision !== revision) throw new Error('搜索期间内容已更改，请重试');
  return { rows, key: activeKey };
}

export function withHistory(current, next, limit, manual) {
  const { history: ignored, ...entry } = next;
  const versions = (current?.history || []).slice(0, limit);
  if (limit && manual && current && (current.title !== next.title || current.content !== next.content ||
      JSON.stringify(current.tags) !== JSON.stringify(next.tags))) {
    versions.unshift({
      time: current.updatedAt ?? current.createdAt ?? current.date,
      title: current.title || '', content: current.content || '', tags: [...current.tags]
    });
  }
  return versions.length ? { ...entry, history: versions.slice(0, limit) } : entry;
}

export async function setHistoryLimit(limit) {
  if (![0, 3, 5, 10, 20].includes(limit)) throw new Error('历史数量无效');
  const source = await snapshot();
  const trimmed = source.rows.filter(d => d.history?.length > limit)
    .map(d => withHistory(d, d, limit, false));
  const encoded = await convertRows('diaries', trimmed, activeKey);
  return withTransaction(stores, 'readwrite', async tx => {
    const meta = tx.objectStore('meta');
    await verifyVersion(meta, source);
    for (const row of encoded) tx.objectStore('diaries').put(row);
    meta.put({ key: 'historyLimit', value: limit });
    return commitRevision(meta, source.revision);
  });
}

function splitLibrary(rows, revision) {
  const diaries = [], trash = [];
  for (const row of rows) (row.deletedAt ? trash : diaries).push(row);
  return { diaries, trash, revision };
}

// 先读取同一时刻的 Blob 引用，再在事务外做密码运算，以免 IndexedDB 提前提交。
async function snapshot({ files = false, drafts = false } = {}) {
  const names = drafts ? [...stores, 'drafts'] : stores;
  const [rows, media, saved, versions, raw] = await withTransaction(names, 'readonly', tx => Promise.all([
    reqPromise(tx.objectStore('diaries').getAll()),
    files === true ? reqPromise(tx.objectStore('media').getAll()) :
      files ? Promise.all(files.map(id => reqPromise(tx.objectStore('media').get(id)))) : [],
    drafts ? reqPromise(tx.objectStore('drafts').getAll()) : [],
    version(tx.objectStore('meta')), reqPromise(tx.objectStore('meta').get('workspace'))
  ]));
  const result = await mapRows(rows, async row => normalize(await decodeRecord(activeKey, 'diaries', row)));
  return { rows: result, media, saved, workspace: await workspace(raw), ...versions };
}

export function libraryRevision() {
  return withTransaction('meta', 'readonly', async tx => (await version(tx.objectStore('meta'))).revision);
}

export async function getLibrary() {
  const { rows, revision, draftRevision, workspace } = await snapshot();
  return { ...splitLibrary(rows, revision), draftRevision, books:workspace.books };
}

export async function getAllDiaries() {
  return (await getLibrary()).diaries;
}

async function verifyVersion(meta, expected, checkDraft = false) {
  const current = await version(meta);
  if (current.revision !== expected.revision || (checkDraft && current.draftRevision !== expected.draftRevision)) {
    const err = new Error('操作期间本机数据已变化，请重新检查后再试');
    err.code = 'REVISION_CHANGED';
    throw err;
  }
}

function commitRevision(meta, revision) {
  meta.put({ key: 'libraryRevision', value: revision + 1 });
  return revision + 1;
}

async function convertRows(name, rows, key, readKey = null) {
  if (name === 'diaries') return mapRows([...rows], row => encodeRecord(key, name, row));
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
  const summaries = await encodeSummaries(source.rows, key);
  const media = await convertRows('media', source.media, key, activeKey);
  const drafts = await convertRows('drafts', source.saved, key, activeKey);
  const packed = await packWorkspace(source.workspace, key);
  await withTransaction([...stores, 'drafts'], 'readwrite', async tx => {
    const meta = tx.objectStore('meta');
    await verifyVersion(meta, source, true);
    tx.objectStore('summaries').clear();
    for (const [name, rows] of [['summaries', summaries], ['diaries', entries], ['media', media], ['drafts', drafts]]) {
      const store = tx.objectStore(name);
      for (const row of rows) store.put(row);
    }
    // 旧同步文件是明文。切换加密时清除绑定和凭据，原文件不再写入。
    for (const name of ['backupFileHandle', 'backupFileName', 'autoSyncEnabled', 'backupToken',
      'syncedRevision', 'lastSyncAt']) meta.delete(name);
    await putWorkspace(meta,packed,source.workspace);
    meta.delete('encryptedFile');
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

export async function writeDraft(id, draft, previous, readOriginal) {
  const row = draft ? await encodeRecord(activeKey, 'drafts', { ...draft, id }) : null;
  if (row) row.stamp = generateId('stamp');
  const shared = readOriginal && draft ? draft.media.filter(ref=>!draft.records.some(m=>m.id===ref.id)) : [];
  const names = shared.length ? ['drafts','meta','media'] : ['drafts','meta'];
  try {
    await withTransaction(names, 'readwrite', async tx => {
      // 可能在编辑器打开后、首次自动保存前，另一页已替换了某张照片。
      if (shared.length) {
        const media = tx.objectStore('media');
        const keys = await Promise.all(shared.map(ref=>reqPromise(media.getKey(ref.id))));
        const missing = shared.filter((ref,i)=>keys[i]===undefined);
        if (missing.length) throw Object.assign(new Error('原附件已变化'),{missing});
      }
      await updateDraft(tx, id, row, previous);
    });
  } catch (err) {
    if (!err.missing) throw err;
    const copy=structuredClone(draft);
    await attachDraftFiles(copy,new Set(err.missing.map(ref=>ref.id)),readOriginal);
    return writeDraft(id,copy,previous,readOriginal);
  }
  return row?.stamp ?? null;
}

// 仅保留这个编辑器在打开时读取的 Blob 引用。原件被另一页移除时才需要解密。
export function captureMedia(refs) {
  if (!refs?.length) return null;
  const key=activeKey;
  const source=withTransaction(['media','meta'],'readonly',async tx=>{
    const rows=await Promise.all(refs.map(ref=>reqPromise(tx.objectStore('media').get(ref.id))));
    await version(tx.objectStore('meta'));
    return new Map(rows.filter(Boolean).map(row=>[row.id,row]));
  }).catch(()=>new Map());
  return async (id,preview=false)=>{
    const row=(await source).get(id);
    return row ? decodeRecord(key,'media',row,preview) : getMediaRecord(id,preview);
  };
}

async function protectDrafts(removed, except) {
  if (!removed.size) return [];
  const saved=await withTransaction('drafts','readonly',tx=>reqPromise(tx.objectStore('drafts').getAll()));
  const changed=await retainDraftFiles(saved.filter(row=>row.id!==except),removed,true);
  return convertRows('drafts',changed,activeKey);
}

function writeProtectedDrafts(tx,source,rows) {
  if (!rows.length) return;
  const store=tx.objectStore('drafts');
  rows.forEach(row=>store.put(row));
  tx.objectStore('meta').put({key:'draftRevision',value:source.draftRevision+1});
}

// 普通编辑只读取目标正文。仅移除附件时需要核对其他日记和回收站的共享引用。
export async function changeDiary({ expected, diary = null, records = [], draft = null, manual = true }) {
  const id = diary?.id ?? expected.id;
  const source = await readOne(id);
  const current = source.diary;
  if (JSON.stringify(current) !== JSON.stringify(expected)) {
    throw Object.assign(new Error('这篇日记已在其他页面更改或删除，请保留修改内容后重新打开'), {code:'DIARY_CONFLICT',current});
  }
  const additions = [];
  const unused = new Set(current?.media.map(m => m.id));
  if (diary) {
    diary = withHistory(current, diary, source.historyLimit, manual);
    const existing = new Set(unused);
    const incoming = new Map(records.map(rec => [rec.id, rec]));
    for (const ref of diary.media) {
      unused.delete(ref.id);
      if (existing.has(ref.id)) continue;
      const rec = incoming.get(ref.id);
      if (!isUsableMedia(rec)) throw new Error('新附件不可用，请重新选择附件');
      additions.push(await encodeRecord(activeKey, 'media', rec));
    }
  }
  if (unused.size) {
    const all = await getTimeline();
    for (const d of [...all.diaries, ...all.trash]) {
      if (d.id !== id) d.media.forEach(m => unused.delete(m.id));
    }
  }
  const protectedDrafts=await protectDrafts(unused,draft?.id);
  const row = diary && await encodeRecord(activeKey, 'diaries', diary);
  const summary = diary && await encodeRecord(activeKey, 'summaries', summaryOf(diary));
  return withTransaction([...stores, 'drafts'], 'readwrite', async tx => {
    const meta = tx.objectStore('meta');
    await verifyVersion(meta, source,unused.size>0);
    if (draft) await updateDraft(tx, draft.id, null, draft.stamp);
    writeProtectedDrafts(tx,source,protectedDrafts);
    const media = tx.objectStore('media');
    additions.forEach(rec => media.add(rec));
    for (const [store, value] of [['diaries', row], ['summaries', summary]]) {
      if (value) tx.objectStore(store).put(value);
      else tx.objectStore(store).delete(id);
    }
    unused.forEach(key => media.delete(key));
    return { id, diary, revision: commitRevision(meta, source.revision), removed: [...unused] };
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
  const protectedDrafts=await protectDrafts(unused);
  await withTransaction([...stores,'drafts'], 'readwrite', async tx => {
    const meta = tx.objectStore('meta');
    await verifyVersion(meta, source,unused.size>0);
    writeProtectedDrafts(tx,source,protectedDrafts);
    for (const d of expired) {
      tx.objectStore('diaries').delete(d.id);
      tx.objectStore('summaries').delete(d.id);
    }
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

export function setMetadata(values) {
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
export async function backupSnapshot(includeMedia = true, scope = null, singleBook = null) {
  const source = await snapshot({ files: includeMedia, drafts: !!scope?.drafts });
  const { revision } = source;
  const books = source.workspace.books.filter(b => !singleBook || singleBook === b.id);
  const diaries = source.rows.filter(d => (!d.deletedAt || scope?.trash) && (!singleBook || bookId(d) === singleBook)).map(d => {
    const { history, copiedFrom, ...row } = d;
    if (scope?.history && history) row.history = history;
    return row;
  });
  const migration = scope && {
    trashIncluded: !!scope.trash, historyIncluded: !!scope.history,
    writer: scope.preferences ? source.workspace.writer : null,
    templates: scope.preferences ? source.workspace.templates : null, preferences: scope.preferences || null, drafts: null
  };
  if (scope?.drafts) {
    migration.drafts = await convertRows('drafts', source.saved, null, activeKey);
    const backed = new Set(diaries.flatMap(d => d.media.map(m => m.id)));
    const byId = new Map(source.media.map(m => [m.id, m]));
    for (const draft of migration.drafts) {
      if (draft.original) delete draft.original.history;
      for (const ref of draft.media) {
        if (draft.records.some(r => r.id === ref.id) || backed.has(ref.id)) continue;
        const rec = await decodeRecord(activeKey, 'media', byId.get(ref.id));
        if (!isUsableMedia(rec)) throw new Error('草稿附件缺失，请检查后再迁移');
        draft.records.push(rec);
      }
    }
  }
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
  async function* attachments({ skipDamaged = false, only } = {}) {
    for (const row of records) {
      if (only && !only.has(row.id)) continue;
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
  return { diaries, books, singleBook, revision, records, attachments, missing: missing.size, migration };
}

export async function checkMediaIntegrity() {
  const { diaries, records, attachments, missing } = await backupSnapshot(true);
  let found = 0;
  for await (const rec of attachments({ skipDamaged: true })) if (rec) found++;
  return { count: diaries.length, found, missing: missing + records.length - found };
}

// 在同一份只读快照中核对正文、回收站和草稿的引用。逐件解密，避免同时展开所有影音。
export async function inspectLibrary() {
  const key = activeKey;
  const { rows, saved, media, workspace } = await snapshot({files:true,drafts:true});
  const files = new Map(media.map(m=>[m.id,m]));
  const valid = new Map();
  async function available(ref) {
    if (!valid.has(ref.id)) {
      try {
        const record = await decodeRecord(key,'media',files.get(ref.id));
        valid.set(ref.id,isUsableMedia(record) ? record.type : null);
      } catch { valid.set(ref.id,null); }
    }
    return valid.get(ref.id)===ref.type && !!ref.type;
  }
  let problems=0, draftProblems=0, pending=0, trash=0;
  for (const row of rows) {
    if (row.deletedAt) trash++;
    pending += row.pendingMedia?.length || 0;
    let ok = Number.isFinite(new Date(row.date).getTime()) && typeof (row.content ?? '')==='string';
    for (const ref of row.media) if (!await available(ref)) ok=false;
    if (!ok) problems++;
  }
  for (const raw of saved) {
    try {
      const draft=await decodeRecord(key,'drafts',raw);
      const own=new Map(draft.records.map(m=>[m.id,m]));
      let ok=typeof draft.fields?.content==='string';
      for (const ref of draft.media) {
        const file=own.get(ref.id);
        if (file ? !isUsableMedia(file) || file.type!==ref.type : !await available(ref)) ok=false;
      }
      if (!ok) draftProblems++;
    } catch { draftProblems++; }
  }
  return { diaries:rows.length-trash, trash, drafts:saved.length, templates:workspace.templates.length,
    problems, draftProblems, pending };
}

export async function buildBackupPayload({ includeMedia = true, allowPartial = false, onProgress } = {}) {
  const { diaries, revision, records, attachments, missing, books } = await backupSnapshot(includeMedia);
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
    format: 'cute-diary-backup', ...(books.length ? { books } : {}),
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
    await writable.write(await fileJobs.run('string', payload));
    await writable.close();
  } catch (err) {
    try { await writable.abort(); } catch { /* 写入流可能已经关闭 */ }
    throw err;
  }
  const now = new Date().toISOString();
  await setMetadata({ lastSyncAt: now, syncedRevision: payload.revision });
  return now;
}

// 同 ID 默认只修复缺失的附件。只有用户明确选择采用或保留两份才写入冲突正文。
function mergeBackup(changes, additions, matches, local, incoming, records, choices, limit) {
  const byDiary = new Map(local.map(d => [d.id, d]));
  const files = new Map(records.map(m => [m.id, m]));
  const saved = new Set(matches);
  const imported = new Map();
  const restored = new Set();
  const removed = new Set();
  let addedCount = 0, updatedCount = 0;

  function addFile(ref) {
    if (!imported.has(ref.id)) {
      const id = saved.has(ref.id) ? generateId('media') : ref.id;
      additions.push({ ...files.get(ref.id), id });
      imported.set(ref.id, id);
    }
    return { ...ref, id: imported.get(ref.id) };
  }

  for (const d of incoming) {
    const current = byDiary.get(d.id);
    const choice = choices?.get(d.id) || 'keep';
    if (choice === 'skip') continue;
    if (!current || choice === 'both' || choice === 'use') {
      const { history, ...plain } = d;
      let entry = { ...plain, media: d.media.map(addFile) };
      if (current && choice === 'both') {
        entry.id = generateId('diary');
        entry.copiedFrom = current.id;
      }
      if (current && choice === 'use') {
        // 采用轻量或部分备份中的文字时，仍然保留本机能补齐的原附件。
        if (entry.pendingMedia?.length) {
          const pending = new Set(entry.pendingMedia);
          for (const ref of current.media) {
            if (pending.delete(ref.id)) entry.media.push(ref);
          }
          if (pending.size) entry.pendingMedia = [...pending];
          else delete entry.pendingMedia;
        }
        current.media.forEach(m => removed.add(m.id));
        entry = withHistory(current, entry, limit, true);
        updatedCount++;
      } else addedCount++;
      changes.set(entry.id, entry);
      byDiary.set(entry.id, entry);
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
        restored.add(addFile(ref).id);
      }
    }
    if (pending.size !== (current.pendingMedia?.length || 0)) {
      if (pending.size) current.pendingMedia = [...pending];
      else delete current.pendingMedia;
      changes.set(current.id, current);
    }
  }
  for (const entry of byDiary.values()) entry.media.forEach(m => removed.delete(m.id));
  return { diaries: [...byDiary.values()], addedCount, updatedCount, repairedCount: restored.size, removed };
}

// 编辑旧日记的草稿可能仍引用原图。移除或替换媒体前，把这些引用转成草稿自带的附件。
// 使用新 ID，避免同名 ID 在导入后指向另一张照片。写入与正式库更改使用同一事务。
async function attachDraftFiles(row, removed, read = getMediaRecord) {
  let dirty = false;
  for (const ref of row.media) {
    if (removed && !removed.has(ref.id) || row.records.some(rec => rec.id === ref.id)) continue;
    const record = await read(ref.id);
    if (!isUsableMedia(record)) throw new Error('保留的草稿引用了缺失的附件，请先整理草稿');
    ref.id = generateId('media');
    ref.isNew = true;
    row.records.push({ ...record, id: ref.id });
    dirty = true;
  }
  return dirty;
}

async function retainDraftFiles(saved, removed, keepStamp = false) {
  const changed = [];
  for (const raw of saved) {
    const preview = await decodeRecord(activeKey, 'drafts', raw, true);
    if (!preview.media.some(ref => !removed || removed.has(ref.id))) continue;
    const row = await decodeRecord(activeKey, 'drafts', raw);
    if (await attachDraftFiles(row,removed)) {
      // 仅维护引用时保留编辑会话的版本戳，导入替换则强制旧页面另存。
      changed.push({ ...row, stamp: keepStamp ? row.stamp : generateId('stamp') });
    }
  }
  return changed;
}

export async function applyImportedData({
  diaries, mediaRecords, mode = 'merge', expectedRevision, expectedDraftRevision,
  choices, migration, books = [], pauseSync = false, bindingToken, bindingEnabled, volume, singleBook
}) {
  if (!['merge', 'replace'].includes(mode)) throw new Error('未知导入方式');
  if (mode === 'replace' && (volume || singleBook)) throw new Error('单本或单卷文件只能合并，请选择完整备份进行覆盖');
  const restore = mode === 'replace' ? migration : null;
  if (restore) diaries = [...diaries, ...restore.trash];
  const ids = new Set(mediaRecords.map(m => m.id));
  if (ids.size !== mediaRecords.length || mediaRecords.some(m => !isUsableMedia(m)) ||
      new Set(diaries.map(d => d.id)).size !== diaries.length ||
      diaries.some(d => d.media.some(m => !ids.has(m.id)))) {
    throw new Error('日记或媒体重复、缺失，已取消导入');
  }
  const keepDrafts = !restore?.drafts && (mode === 'replace' || [...(choices?.values() || [])].includes('use'));
  const source = await snapshot({ files: mode === 'merge' && [...ids], drafts: keepDrafts });
  if (expectedRevision !== undefined && expectedRevision !== source.revision ||
      mode === 'replace' && expectedDraftRevision !== undefined && expectedDraftRevision !== source.draftRevision) {
    throw new Error('确认期间本机日记或草稿已变化，请重新检查后再导入');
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
        if (err.code !== 'INVALID_ENCRYPTED_DATA') throw err;
      }
    }
    result = mergeBackup(changes, files, matches, source.rows, diaries, mediaRecords, choices, source.historyLimit);
    if (!result.addedCount && !result.repairedCount && !result.updatedCount) {
      return { ...result, ...splitLibrary(result.diaries, source.revision) };
    }
  } else {
    diaries.forEach(d => changes.set(d.id, d));
    mediaRecords.forEach(m => files.push(m));
    result = { diaries, addedCount: diaries.length, updatedCount: 0, repairedCount: 0 };
  }
  const incomingBooks = validBooks(books);
  const byBook = new Map(source.workspace.books.map(b => [b.id,b]));
  const selectedBooks = new Set([...changes.values()].map(bookId));
  for (const b of incomingBooks) {
    if (mode === 'replace' || (selectedBooks.has(b.id) && !byBook.has(b.id))) byBook.set(b.id,b);
  }
  const packed = await packWorkspace({
    books: [...byBook.values()], templates: restore?.templates ?? source.workspace.templates,
    writer: restore?.templates ? restore.writer : source.workspace.writer
  });
  const summaries = await encodeSummaries([...changes.values()]);
  const rows = await convertRows('diaries', changes.values(), activeKey);
  const encoded = await convertRows('media', files, activeKey);
  const draftRows = restore?.drafts || await retainDraftFiles(source.saved, result.removed);
  const drafts = await convertRows('drafts', draftRows, activeKey);
  return withTransaction([...stores, 'drafts'], 'readwrite', async tx => {
    const meta = tx.objectStore('meta');
    const entries = tx.objectStore('diaries');
    const media = tx.objectStore('media');
    await verifyVersion(meta, source, keepDrafts || !!restore?.drafts);
    const sealed = activeKey && (await reqPromise(meta.get('encryptedFile')))?.value;
    if (bindingToken !== undefined) {
      const token = (activeKey ? sealed?.token : (await reqPromise(meta.get('backupToken')))?.value) ?? null;
      const enabled = activeKey ? !!sealed?.enabled : !!(await reqPromise(meta.get('autoSyncEnabled')))?.value;
      if (bindingToken !== token || (bindingEnabled !== undefined && bindingEnabled !== enabled)) {
        throw new Error('同步绑定已更改，请重新确认导入');
      }
    }
    await putWorkspace(meta,packed,source.workspace);
    if (pauseSync && sealed) meta.put({key:'encryptedFile',value:{...sealed,enabled:false}});
    else if (pauseSync) meta.put({ key: 'autoSyncEnabled', value: false });
    if (mode === 'replace') {
      entries.clear();
      tx.objectStore('summaries').clear();
      media.clear();
      rows.forEach(row => entries.add(row));
      encoded.forEach(m => media.add(m));
      if (restore?.preferences) {
        for (const key of ['autoCompressVideo','reminderDays','sortOrder','historyLimit','idleMinutes']) {
          meta.put({ key, value: restore.preferences[key] });
        }
      }
    } else {
      rows.forEach(row => entries.put(row));
      encoded.forEach(m => media.put(m));
      result.removed.forEach(id => media.delete(id));
    }
    if (restore?.drafts || drafts.length) {
      const store = tx.objectStore('drafts');
      if (restore?.drafts) store.clear();
      drafts.forEach(d => store.put(d));
      meta.put({ key: 'draftRevision', value: source.draftRevision + 1 });
    }
    summaries.forEach(row => tx.objectStore('summaries').put(row));
    if (await reqPromise(entries.count()) !== result.diaries.length ||
        (mode === 'replace' && await reqPromise(media.count()) !== mediaRecords.length)) {
      throw new Error('导入数量核对失败');
    }
    return { ...result, ...splitLibrary(result.diaries, commitRevision(meta, source.revision)) };
  });
}
