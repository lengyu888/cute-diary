// 密钥仅驻留本页。数据库和备份用不同的认证上下文，替换记录或调换分块会校验失败。
const utf8 = new TextEncoder();
const decoder = new TextDecoder();
const BLOCK = 1024 * 1024;
export const randomBytes = size => crypto.getRandomValues(new Uint8Array(size));

export async function deriveKey(password, salt) {
  if (!crypto.subtle) throw new Error('加密需要 HTTPS 或本机 localhost 环境');
  const material = await crypto.subtle.importKey('raw', utf8.encode(password), 'PBKDF2', false, ['deriveKey']);
  return crypto.subtle.deriveKey({
    name: 'PBKDF2', salt, hash: 'SHA-256', iterations: 600000
  }, material, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
}

export async function seal(key, data, context) {
  const iv = randomBytes(12);
  const body = await crypto.subtle.encrypt({ name: 'AES-GCM', iv, additionalData: utf8.encode(context) }, key, data);
  return new Blob([iv, body]);
}

export async function unseal(key, blob, context) {
  const bytes = await blob.arrayBuffer();
  try {
    return await crypto.subtle.decrypt({
      name: 'AES-GCM', iv: bytes.slice(0, 12), additionalData: utf8.encode(context)
    }, key, bytes.slice(12));
  } catch {
    const err = new Error('密码不正确或加密数据已损坏');
    err.code = 'INVALID_ENCRYPTED_DATA';
    throw err;
  }
}

export async function createVault(password) {
  if (password.trim().length < 8) throw new Error('请设置至少 8 位密码');
  const salt = randomBytes(16);
  const key = await deriveKey(password, salt);
  const check = await seal(key, utf8.encode('cute-diary'), 'vault:3');
  return { config: { version: 3, salt, check }, key };
}

export async function openVault(config, password) {
  if (config.version !== 3) throw new Error('无法识别加密版本，请检查更新');
  const key = await deriveKey(password, config.salt);
  await unseal(key, config.check, 'vault:3');
  return key;
}

// 独立加密缩略图，滚动时间线时无需解密整段视频。每块绑定文件、长度、次序和所属记录。
async function transformBlob(key, blob, context, decrypt, type = '') {
  const stride = decrypt ? BLOCK + 28 : BLOCK;
  const total = Math.ceil(blob.size / stride);
  const parts = [];
  for (let i = 0; i < total; i++) {
    const chunk = blob.slice(i * stride, (i + 1) * stride);
    const aad = JSON.stringify([context, i, total]);
    parts.push(decrypt ? new Blob([await unseal(key, chunk, aad)]) : await seal(key, await chunk.arrayBuffer(), aad));
  }
  return new Blob(parts, { type });
}

// Blob 不可变。连续写同一草稿时复用未变的加密文件，避免每次停笔都重新处理整段视频。
const draftFiles = new WeakMap();

export async function encodeRecord(key, store, row) {
  if (!key) return row;
  const context = JSON.stringify([store, row.id]);
  const parts = [];
  const files = [];
  // 只把二进制文件替换成描述信息，日记字段中的普通对象不能触发文件解码。
  async function pack(rec) {
    const meta = { ...rec };
    for (const name of ['blob', 'thumbBlob']) {
      if (!(rec[name] instanceof Blob)) continue;
      const file = rec[name];
      const index = parts.length;
      const cached = store === 'drafts' && draftFiles.get(file);
      const reuse = cached && cached.key === key && cached.context === context && cached.index === index;
      const token = reuse ? cached.token : randomBytes(16).join('.');
      const part = reuse ? cached.part : await transformBlob(key, file, [context, token, index], false);
      if (store === 'drafts') draftFiles.set(file, { key, context, index, token, part });
      parts.push(part);
      files.push({ size: file.size, type: file.type, token });
      meta[name] = index;
    }
    return meta;
  }
  const data = { ...row };
  if (store === 'media') Object.assign(data, await pack(row));
  if (store === 'drafts') {
    data.records = [];
    for (const rec of row.records) data.records.push(await pack(rec));
  }
  const body = await seal(key, utf8.encode(JSON.stringify({ data, files })), context);
  return { id: row.id, body, parts };
}

export async function decodeRecord(key, store, row, preview = false) {
  if (!row) return row;
  if (!key) {
    if (row.body instanceof Blob) throw new Error('请先解锁日记本');
    return row;
  }
  const context = JSON.stringify([store, row.id]);
  const { data, files } = JSON.parse(decoder.decode(await unseal(key, row.body, context)));
  async function unpack(rec) {
    for (const name of ['thumbBlob', 'blob']) {
      if (rec[name] == null) continue;
      const i = rec[name];
      if (preview && name === 'blob' && (rec.thumbBlob || rec.type === 'video')) {
        delete rec.blob;
        continue;
      }
      const info = files[i];
      rec[name] = await transformBlob(key, row.parts[i], [context, info.token, i], true, info.type);
      if (rec[name].size !== info.size) throw new Error('加密附件不完整');
    }
  }
  if (store === 'media') await unpack(data);
  if (store === 'drafts') {
    data.stamp = row.stamp;
    if (preview) delete data.records;
    else for (const rec of data.records) await unpack(rec);
  }
  return data;
}
