import { generateId } from './constants.js';
import { draftCount, getDiary, getMediaRecord, writeDraft } from './storage.js';

function originalFields(diary) {
  if (!diary) return null;
  const { history, ...fields } = diary;
  return fields;
}

export async function updateDraftNotice() {
  const notice = document.getElementById('draftNotice');
  const count = await draftCount();
  notice.hidden = count === 0;
  notice.textContent = '待续写 ' + count + ' 篇';
  return count;
}

// 每个编辑器使用独立 ID。按序写入，避免较慢的加密操作覆盖新内容。
export function createDraftSession(state, toast) {
  let current = null, timer;
  let queue = Promise.resolve();
  let sequence = 0, saved = 0;

  function status(message, error = false) {
    const rescue = document.getElementById('draftRescue');
    if (rescue) rescue.hidden = !error;
    const el = document.getElementById('draftStatus');
    if (el) el.textContent = message;
  }

  function moved() {
    if (!current || state.saving || !state.editorDirty) return;
    if (saved === sequence) {
      sequence++;
      clearTimeout(timer);
      timer = setTimeout(flush, 1200);
    }
  }

  function changed() {
    if (!state.editorDraft) return;
    current ??= { id: generateId('draft'), stamp: null };
    state.editorDirty = true;
    const offer = document.getElementById('continueToday');
    if (offer) offer.hidden = true;
    sequence++;
    status('正在编辑…');
    clearTimeout(timer);
    timer = setTimeout(flush, 1200);
  }

  async function flush() {
    clearTimeout(timer);
    if (!current || !state.editorDirty || state.saving || sequence === saved) return true;
    status('正在自动保存草稿…');
    const session = current;
    const version = sequence;
    const readOriginal = state.readOriginal;
    const draft = {
      time: Date.now(), original: originalFields(state.editorOriginal),
      fields: structuredClone(state.editorDraft), media: structuredClone(state.editorMedia),
      tagInput: document.getElementById('tagInputInline')?.value || '',
      records: [...state.editorPendingRecords.values()]
    };
    queue = queue.then(async () => {
      if (session !== current || saved >= version) return true;
      try {
        session.stamp = await writeDraft(session.id, draft, session.stamp, readOriginal);
      } catch (err) {
        if (err.code !== 'DRAFT_CONFLICT') throw err;
        session.id = generateId('draft');
        session.stamp = await writeDraft(session.id, draft, null, readOriginal);
        toast('另一页改过这份草稿，当前内容已保存为独立草稿', 'info');
      }
      if (session !== current) return true;
      saved = version;
      if (sequence === saved) status('草稿已保存 · 本机 ' + new Date(draft.time).toLocaleTimeString('zh-CN',{hour12:false}));
      return true;
    }).catch(err => {
      if (session !== current) return false;
      status('草稿未保存，请重试或先复制正文', true);
      toast(err.name === 'QuotaExceededError' ? '本机空间不足，草稿未保存。请先备份并释放空间，勿清除站点数据。' :
        '草稿保存失败：' + err.message, 'warning');
      return false;
    });
    return queue;
  }

  async function settle() {
    clearTimeout(timer);
    await queue;
    return current?.stamp ? { ...current } : null;
  }

  async function discard() {
    const draft = await settle();
    if (draft) await writeDraft(draft.id, null, draft.stamp);
  }

  function clear() {
    clearTimeout(timer);
    current = null;
    sequence = saved = 0;
    updateDraftNotice().catch(() => {});
  }

  async function restore(row) {
    const live = row.original && await getDiary(row.original.id);
    const conflict = row.original && JSON.stringify(originalFields(row.original)) !== JSON.stringify(originalFields(live));
    const pending = new Map(row.records.map(rec => [rec.id, rec]));
    const media = [];
    for (const ref of row.media) {
      if (conflict && !pending.has(ref.id)) {
        const rec = await getMediaRecord(ref.id);
        if (!rec) {
          toast('原日记的部分附件已不在本机，已恢复剩余内容', 'warning');
          continue;
        }
        const id = generateId('media');
        media.push({ ...ref, id, isNew: true });
        pending.set(id, { ...rec, id });
      } else media.push(ref);
    }
    if (conflict) toast('原日记已变化，草稿将另存为新日记', 'warning');
    current = { id: row.id, stamp: row.stamp };
    state.editorOriginal = conflict ? null : live ?? null;
    state.activeDiaryId = state.editorOriginal?.id ?? null;
    state.editorDraft = row.fields;
    if (row.original?.excludeMemory) state.editorDraft.excludeMemory = true;
    state.editorMedia = media;
    state.editorPendingRecords = pending;
    state.editorDirty = true;
    state.currentView = 'editor';
    sequence = saved = 1;
  }

  return { changed, moved, flush, settle, discard, clear, restore, needsSave: () => sequence !== saved };
}
