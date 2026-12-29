// 只写和读本应用使用的 ZIP32 STORE 子集。原始音视频不再压缩，写入时无需预读整份文件。
const encoder = new TextEncoder();
const decoder = new TextDecoder('utf-8', { fatal: true });
const table = Uint32Array.from({ length: 256 }, (_, n) => {
  for (let i = 0; i < 8; i++) n = n & 1 ? (n >>> 1) ^ 0xedb88320 : n >>> 1;
  return n;
});

async function checksum(blob, emit) {
  const reader = blob.stream().getReader();
  let crc = -1;
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      for (let i = 0; i < value.length; i++) crc = table[(crc ^ value[i]) & 255] ^ (crc >>> 8);
      if (emit) await emit(value);
    }
  } finally { reader.releaseLock(); }
  return ~crc >>> 0;
}

function header(size, fields, name = []) {
  const bytes = new Uint8Array(size + name.length);
  bytes.set(name, size);
  const view = new DataView(bytes.buffer);
  for (const [offset, value, width = 2] of fields) {
    if (width === 4) view.setUint32(offset, value, true);
    else view.setUint16(offset, value, true);
  }
  return bytes;
}

export async function writeZip(entries, write) {
  const central = [];
  let offset = 0;
  async function emit(bytes) {
    offset += bytes.length;
    if (offset >= 0xffffffff) throw new Error('ZIP 大小超过 4 GiB，请减少附件后再试');
    await write(bytes);
  }
  for await (const [path, file] of entries) {
    if (central.length >= 65534 || file.size >= 0xffffffff) throw new Error('超出 ZIP32 文件数量或大小限制');
    const name = encoder.encode(path);
    const start = offset;
    const common = [[4, 20], [6, 8], [12, 33]]; // 2.0、数据描述符、1980-01-01
    await emit(header(30, [[0, 0x04034b50, 4], ...common, [26, name.length]], name));
    const crc = await checksum(file, emit);
    const sizes = [[4, crc, 4], [8, file.size, 4], [12, file.size, 4]];
    await emit(header(16, [[0, 0x08074b50, 4], ...sizes]));
    central.push(header(46, [[0, 0x02014b50, 4], [4, 20],
      ...common.map(([i, v]) => [i + 2, v]), ...sizes.map(([i, v]) => [i + 12, v, 4]),
      [28, name.length], [42, start, 4]], name));
  }
  const start = offset;
  for (const entry of central) await emit(entry);
  await emit(header(22, [[0, 0x06054b50, 4], [8, central.length], [10, central.length],
    [12, offset - start, 4], [16, start, 4]]));
}

function check(valid) {
  if (!valid) throw new Error('ZIP 结构或附件校验失败，请选择日记本导出的完整文件');
}

async function view(file, start, size) {
  check(start >= 0 && start + size <= file.size);
  const data = new DataView(await file.slice(start, start + size).arrayBuffer());
  return { u16: i => data.getUint16(i, true), u32: i => data.getUint32(i, true),
    text: (i, n) => decoder.decode(new Uint8Array(data.buffer, i, n)) };
}

export async function readZip(file) {
  const end = await view(file, file.size - 22, 22);
  const start = end.u32(16), size = end.u32(12);
  check(end.u32(0) === 0x06054b50 && size <= 8 * 1024 * 1024 && start + size === file.size - 22);
  const cd = await view(file, start, size);
  const entries = new Map();
  let offset = 0, position = 0;
  for (let i = 0; i < end.u16(10); i++) {
    check(cd.u32(offset) === 0x02014b50 && cd.u16(offset + 10) === 0 && cd.u32(offset + 42) === position);
    const length = cd.u16(offset + 28);
    const path = cd.text(offset + 46, length);
    const bytes = cd.u32(offset + 24);
    check(!entries.has(path) && cd.u32(offset + 20) === bytes);
    const local = await view(file, position, 30 + length);
    check(local.u32(0) === 0x04034b50 && local.u16(8) === 0 && local.u16(26) === length &&
      local.u16(28) === 0 && local.text(30, length) === path);
    position += 30 + length;
    check(position + bytes + 16 <= start);
    const blob = file.slice(position, position + bytes);
    check(await checksum(blob) === cd.u32(offset + 16));
    entries.set(path, blob);
    position += bytes + 16;
    offset += 46 + length;
  }
  check(offset === size && position === start);
  return entries;
}
