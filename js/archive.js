import { migrationEntries, parseMigration } from './migration.js';
import { backupSnapshot, backupKey } from './storage.js';
import { fileJobs } from './jobs.js';
import { parseBackupData } from './backup.js';
import { readZip, writeZip } from './zip.js';
import { randomBytes, deriveKey, seal, unseal } from './vault.js';

const folder = type => type==='audio' ? 'audio' : type==='video' ? 'videos' : 'images';
const MAGIC = 'CDRY0003';
const CHUNK = 1024 * 1024;
const json = data => new Blob([JSON.stringify(data)], { type: 'application/json' });

function extension(blob) {
  const type = blob.type.split(';')[0].split('/')[1];
  if (type === 'jpeg') return '.jpg';
  if (type === 'quicktime') return '.mov';
  return /^[a-z0-9]{2,8}$/.test(type || '') ? '.' + type : '.bin';
}

async function* entries(snapshot, partial, progress) {
  const media = [];
  for await (const file of snapshot.attachments({ skipDamaged: partial })) {
    const { blob, thumbBlob, ...meta } = file;
    const index = media.length;
    const path = folder(file.type) + '/' + index + extension(blob);
    const thumbPath = thumbBlob ? 'thumbnails/' + index + extension(thumbBlob) : null;
    yield [path, blob];
    if (thumbBlob) yield [thumbPath, thumbBlob];
    media.push({ ...meta, path, thumbPath, blobType: blob.type, thumbType: thumbBlob?.type });
    progress?.(media.length, snapshot.records.length);
  }
  const saved = new Set(media.map(m => m.id));
  const diaries = !partial ? snapshot.diaries : snapshot.diaries.map(d => ({
    ...d, media: d.media.filter(m => saved.has(m.id)),
    pendingMedia: [...new Set([...(d.pendingMedia || []), ...d.media.filter(m => !saved.has(m.id)).map(m => m.id)])]
  }));
  if (snapshot.migration) yield* migrationEntries(snapshot.migration);
  yield ['diaries.json', await fileJobs.run('json', diaries)];
  yield ['manifest.json', json({
    format: snapshot.migration ? 'cute-diary-migration' : 'cute-diary-zip', version: 3, exportedAt: new Date().toISOString(),
    revision: snapshot.revision, incomplete: partial, count: diaries.length, media,
    books:snapshot.books, singleBook:snapshot.singleBook, volume:snapshot.volume
  })];
}

// 加密流固定分块，最后一个认证块绑定文件和总块数，截断或调序均不能导入。
async function encryptedWriter({ key, salt }, write) {
  const nonce = randomBytes(16);
  const context = MAGIC + ':' + nonce.join('.') + ':';
  await write(new Blob([MAGIC, salt, nonce]));
  let index = 0, size = 0, parts = [];
  async function flush() {
    const bytes = await new Blob(parts).arrayBuffer();
    await write(await seal(key, bytes, context + index++));
    size = 0;
    parts = [];
  }
  return {
    async append(bytes) {
      while (bytes.length) {
        const head = bytes.subarray(0, CHUNK - size);
        parts.push(head);
        bytes = bytes.subarray(head.length);
        size += head.length;
        if (size === CHUNK) await flush();
      }
    },
    async finish() {
      if (size) await flush();
      await write(await seal(key, new Uint8Array(), context + 'end:' + index));
    }
  };
}

export async function exportArchive({ write, password, allowPartial = false, progress, scope = null, singleBook = null, part = null } = {}) {
  const credentials = backupKey();
  if (scope && (allowPartial || (!credentials && !(password?.trim().length >= 8)))) {
    throw new Error('整库迁移需要加密且必须包含完整附件');
  }
  const snapshot = part || await backupSnapshot(true, scope, singleBook);
  if (snapshot.missing && !allowPartial) throw new Error('有附件缺失，请先检查完整性并补回附件');
  const partial = allowPartial;
  const parts = [];
  const send = write || (bytes => { parts.push(bytes); });
  const salt = randomBytes(16);
  const secret = credentials || (password ? { salt, key: await deriveKey(password, salt) } : null);
  const encrypted = secret && await encryptedWriter(secret, send);
  await writeZip(entries(snapshot, partial, progress), encrypted ? encrypted.append : send);
  await encrypted?.finish();
  return {
    revision: snapshot.revision, partial,
    blob: write ? null : new Blob(parts, { type: secret ? 'application/octet-stream' : 'application/zip' })
  };
}

async function decryptArchive(file, password) {
  const header = new Uint8Array(await file.slice(8, 40).arrayBuffer());
  const key = await deriveKey(password, header.slice(0, 16));
  const context = MAGIC + ':' + header.slice(16).join('.') + ':';
  const end = file.size - 28;
  const count = Math.ceil((end - 40) / (CHUNK + 28));
  if (count < 1) throw new Error('备份不完整');
  await unseal(key, file.slice(end), context + 'end:' + count);
  const parts = [];
  for (let i = 0; i < count; i++) {
    const start = 40 + i * (CHUNK + 28);
    parts.push(new Blob([await unseal(key, file.slice(start, Math.min(end, start + CHUNK + 28)), context + i)]));
  }
  return new Blob(parts);
}

export async function readBackup(file, requestPassword) {
  const signature = await file.slice(0, 8).text();
  const encrypted = signature === MAGIC;
  if (encrypted) {
    const password = await requestPassword();
    if (!password) return null;
    file = await decryptArchive(file, password);
  } else if (!signature.startsWith('PK')) {
    return fileJobs.run('parse', file);
  }
  const files = await readZip(file);
  const manifest = JSON.parse(await files.get('manifest.json')?.text());
  const diaries = JSON.parse(await files.get('diaries.json')?.text());
  const migration = manifest.format === 'cute-diary-migration' && encrypted && !manifest.incomplete;
  if ((!migration && manifest.format !== 'cute-diary-zip') || manifest.version !== 3 || diaries.length !== manifest.count ||
      !Array.isArray(manifest.media)) throw new Error('不支持的 ZIP 备份版本或日记数不符');
  const media = new Map();
  function attach(path, type, prefix) {
    const blob = files.get(path);
    if (!blob?.size || media.has(path) || !path.startsWith(prefix + '/')) throw new Error('ZIP 中缺少附件或文件重复');
    media.set(path, blob.slice(0, blob.size, type));
  }
  for (const rec of manifest.media) {
    attach(rec.path, rec.blobType || rec.mimeType || 'application/octet-stream', folder(rec.type));
    if (rec.thumbPath) attach(rec.thumbPath, rec.thumbType || 'image/webp', 'thumbnails');
  }
  const parsed = parseBackupData({ diaries, books:manifest.books, media: manifest.media, incomplete: manifest.incomplete }, media);
  if (manifest.singleBook) {
    if (typeof manifest.singleBook !== 'string' || diaries.some(d=>(d.bookId || 'main')!==manifest.singleBook)) {
      throw new Error('手账范围与清单不一致');
    }
    parsed.singleBook = manifest.singleBook;
  }
  if (manifest.volume) {
    const { id, index, total, count } = manifest.volume;
    if (typeof id!=='string' || !id || !Number.isSafeInteger(index) || !Number.isSafeInteger(total) ||
        index<1 || index>total || total>65534 || !Number.isSafeInteger(count) || count<diaries.length ||
        migration || manifest.singleBook || parsed.incomplete) throw new Error('分卷标记无效');
    parsed.volume = { id,index,total,count };
  }
  if (migration) parsed.migration = await parseMigration(files, diaries, parsed);
  if (media.size + 2 !== files.size) throw new Error('ZIP 附件数量不符');
  return { ...parsed, encrypted };
}
