// 对比不依赖本机时钟。引用的文件按块读取，避免把整个视频复制进内存。
export async function sameBlob(left, right) {
  if (!left || !right) return !left && !right;
  if (left.size !== right.size) return false;
  const step = 1024 * 1024;
  for (let at = 0; at < left.size; at += step) {
    const [a,b] = await Promise.all([left,right].map(f => f.slice(at, at + step).arrayBuffer()));
    const x = new Uint8Array(a), y = new Uint8Array(b);
    for (let i = 0; i < x.length; i++) if (x[i] !== y[i]) return false;
  }
  return true;
}

export function differences(a, b) {
  const pairs = [
    ['所属手账', a.bookId || 'main', b.bookId || 'main'], ['归属时间',a.localDate,b.localDate],
    ['标题', a.title, b.title], ['正文', a.content, b.content],
    ['日期', new Date(a.date).getTime(), new Date(b.date).getTime()],
    ['标签', a.tags, b.tags], ['心情', a.mood, b.mood], ['天气', a.weather, b.weather],
    ['回忆偏好', !!a.excludeMemory, !!b.excludeMemory],
    ['收藏', !!a.favorite, !!b.favorite], ['置顶', !!a.pinned, !!b.pinned]
  ];
  return pairs.filter(([,x,y]) => JSON.stringify(x ?? '') !== JSON.stringify(y ?? '')).map(([label]) => label);
}

export async function compareLibrary(parsed, current, readFile) {
  const byId = new Map([...current.diaries, ...current.trash].map(d => [d.id, d]));
  const incoming = new Map(parsed.mediaRecords.map(rec => [rec.id, rec]));
  const matches = new Map();
  const copies = new Map();
  for (const d of current.diaries) {
    if (!d.copiedFrom) continue;
    if (!copies.has(d.copiedFrom)) copies.set(d.copiedFrom, []);
    copies.get(d.copiedFrom).push(d);
  }

  async function mediaState(id, target) {
    const key = JSON.stringify([id, target]);
    if (!matches.has(key)) {
      const rec = await readFile(id).catch(err => {
        if (err.code !== 'INVALID_ENCRYPTED_DATA') throw err;
      });
      const other = incoming.get(target);
      const status = !rec?.blob?.size || (rec.size && rec.blob.size !== rec.size) ? 'missing' :
        other && rec.type === other.type && await sameBlob(rec.blob, other.blob) &&
        await sameBlob(rec.thumbBlob, other.thumbBlob) ? 'same' : 'different';
      matches.set(key, status);
    }
    return matches.get(key);
  }
  async function equivalentMedia(local, entry) {
    if (local.media.length !== entry.media.length ||
        JSON.stringify(local.pendingMedia || []) !== JSON.stringify(entry.pendingMedia || [])) return false;
    for (let i = 0; i < local.media.length; i++) {
      const a = local.media[i], b = entry.media[i];
      if ((a.caption || '') !== (b.caption || '') || a.name !== b.name || a.type !== b.type || await mediaState(a.id,b.id) !== 'same') return false;
    }
    return true;
  }

  const rows = [];
  const missing = new Set(), repairs = new Set();
  for (const entry of parsed.diaries) {
    const local = byId.get(entry.id);
    for (const id of entry.pendingMedia || []) missing.add(id);
    const diff = local ? differences(local, entry) : [];
    const repair = [];
    let kind = 'added';
    if (local) {
      const pending = new Set(local.pendingMedia || []);
      const linked = new Set(local.media.map(m => m.id));
      for (const ref of entry.media) {
        if (pending.has(ref.id) || (linked.has(ref.id) && await mediaState(ref.id,ref.id) === 'missing')) {
          repairs.add(ref.id);
          repair.push(ref.id);
        }
      }
      if (local.deletedAt) diff.push('本机已删除');
      if (!await equivalentMedia(local, entry)) diff.push('附件');
      kind = !diff.length ? 'same' : 'conflict';
      for (const copy of (kind === 'same' ? [] : copies.get(entry.id) || [])) {
        if (!differences(copy, entry).length && await equivalentMedia(copy,entry)) {
          kind = 'copied';
          break;
        }
      }
    }
    rows.push({ entry, local, kind, diff, repair });
  }
  const sameBooks = JSON.stringify(parsed.books || []) === JSON.stringify(current.books || []);
  const identical = sameBooks && !parsed.volume && !parsed.singleBook && !parsed.light && !parsed.incomplete && rows.length === current.diaries.length &&
    rows.every(({ kind, local, entry }) => kind === 'same' &&
      ['createdAt','updatedAt'].every(k => new Date(local[k] ?? local.date).getTime() === new Date(entry[k]).getTime()) &&
      local.media.every((ref,i) => {
        const other = entry.media[i];
        return ref.id === other.id && (!ref.size || ref.size === other.size) &&
          (!ref.mimeType || ref.mimeType === other.mimeType) && (ref.duration ?? null) === other.duration;
      }));
  return { rows, identical, missing: missing.size, repairs: repairs.size };
}
