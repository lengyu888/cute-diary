import { decodeRecord } from './vault.js';
import { parseBackupData } from './backup.js';

// 加密库的全文索引只存在于专用线程，锁定或切换版本时可整体释放。
let index;
async function compute({ kind, payload }) {
  if (kind === 'parse') return parseBackupData(await payload.text());
  if (kind === 'string') return JSON.stringify(payload);
  if (kind === 'json') return new Blob([JSON.stringify(payload)], { type: 'application/json' });
  if (kind === 'index') {
    const records = [];
    for (let i = 0; i < payload.rows.length; i += 32) {
      const group = await Promise.all(payload.rows.slice(i, i + 32).map(async row => {
        const d = await decodeRecord(payload.key, 'diaries', row);
        return [d.id, d.content || ''];
      }));
      records.push(...group);
    }
    index = { revision: payload.revision, records: new Map(records) };
    return;
  }
  if (kind === 'patch' && index?.revision === payload.before) {
    if (payload.content == null) index.records.delete(payload.id);
    else index.records.set(payload.id, payload.content);
    index.revision = payload.revision;
    return;
  }
  if (kind === 'search' && index?.revision === payload.revision) {
    const hits = [];
    for (const [id, text] of index.records) {
      const pos = text.toLowerCase().indexOf(payload.query);
      if (pos >= 0) hits.push([id, text.slice(Math.max(0,pos-32),pos+payload.query.length+92)]);
    }
    return hits;
  }
  throw new Error('索引已更新，请重新搜索');
}

if (typeof document === 'undefined') {
  self.onmessage = async ({ data }) => {
    try { self.postMessage({ id: data.id, value: await compute(data) }); }
    catch (err) { self.postMessage({ id: data.id, error: err.message }); }
  };
}

let serial = 0;
export function createJobs() {
  let worker;
  const waiting = new Map();
  function close() {
    worker?.terminate();
    worker = null;
    for (const work of waiting.values()) work.reject(new Error('后台任务已取消'));
    waiting.clear();
  }
  async function run(kind, payload) {
    if (!globalThis.Worker) return compute({ kind, payload });
    if (!worker) {
      worker = new Worker(new URL('./jobs.js', import.meta.url), { type: 'module' });
      worker.onerror = close;
      worker.onmessage = ({ data }) => {
        const work = waiting.get(data.id);
        if (!work) return;
        waiting.delete(data.id);
        if (data.error) work.reject(new Error(data.error));
        else work.resolve(data.value);
      };
    }
    const id = ++serial;
    return new Promise((resolve, reject) => {
      waiting.set(id, { resolve, reject });
      try { worker.postMessage({ id, kind, payload }); }
      catch (err) { waiting.delete(id); reject(err); }
    });
  }
  return { run, close: () => { close(); index = null; } };
}

export const fileJobs = createJobs();
