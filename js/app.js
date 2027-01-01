import {
  MOODS,
  WEATHER_OPTIONS,
  escapeHtml,
  formatDate,
  formatDuration,
  formatFileSize,
  formatTime,
  generateId,
  getMoodByEmoji,
  getWeatherByEmoji,
  normalizeDateQuery,
  toLocalDateTimeInput
} from './constants.js';
import {
  buildBackupPayload,
  changeDiary,
  checkMediaIntegrity, inspectLibrary, captureMedia,
  getTimeline, getDiary, summaryOf, searchRows, setHistoryLimit,
  getMeta,
  getSavedBackupHandle,
  getStorageEstimate,
  isFileSystemAccessSupported,
  isEncrypted, changePassword, vaultConfig, unlock, purgeExpired, RETENTION, writeDraft, getDrafts, loadDraft, libraryRevision,
  pickBackupFile,
  setBackupHandle,
  setMeta, setMetadata,
  verifyHandlePermission,
  writeBackupToHandle
} from './storage.js';
import {
  getMediaObjectUrl,
  revokeAllObjectUrls,
  revokeMediaObjectUrl
} from './media.js';

import { readFiles, volumePanel } from './volumes.js';
import { encryptedSync } from './secure-sync.js';
import { latestWriting, saveWorkspace } from './storage.js';
import { bookId, catalog, diaryTime } from './catalog.js';
import { attachWriting, trackKeyboard } from './writing.js';
import { displayPreferences, saveDisplayPreferences } from './writer-prefs.js';
import { attachEditTools, readingProgress } from './edit-tools.js';
import { offerContinuation, independentAttachments, resolveConflict } from './editor-session.js';
import { swipe, zoomImage } from './gestures.js';
import { recordVoice } from './voice.js';
import { startingTemplate } from './template-picker.js';
import { accepts, filterNote, pickFilters, snippet, chooseDay } from './search.js';
import { renderShelf, renderAlbum } from './shelf.js';
import { renderPublication } from './publish.js';
import { createEditorMedia } from './editor-media.js';
import { mountTimeline } from './timeline.js';
import { createJobs, fileJobs } from './jobs.js';
import { createDraftSession, updateDraftNotice } from './drafts.js';
import { reviewImport, verifyBackup, trialRestore, historyDialog } from './recovery.js';
import { renderReview, anniversary } from './review.js';
import { selectTheme, renderThemes, askPassword } from './notebook.js';
import { exportArchive, readBackup } from './archive.js';

// ==================== 全局状态 ====================
const state = {
  diaries: [],
  trash: [],
  collection: '',
  currentView: 'list', // 'list' | 'editor' | 'view'
  activeDiaryId: null,
  searchQuery: '', filters: {}, book: 'main', workspace: { books: [], templates: [] },
  moodFilter: '',
  tagFilter: '',
  sortOrder: 'desc', // 'desc' | 'asc'

  // 设置与同步状态
  autoCompressVideo: false,
  autoSyncEnabled: false,
  backupFileHandle: null,
  backupFileName: '',
  backupPermissionGranted: false,
  lastSyncAt: null,
  syncInProgress: false,
  syncFailed: false,
  backupToken: null,
  libraryRevision: 0,
  syncedRevision: null,

  // 编辑器临时状态
  editorDraft: null,
  editorMedia: [], // { id, type, name, size, mimeType, duration, isNew, compressed }
  editorPendingRecords: new Map(), // id -> mediaRecord（尚未保存进 DB 的新媒体）
  editorOriginal: null,
  readOriginal: null,
  saving: false,
  editorDirty: false,

  // 上传队列（严格串行）
  uploadQueue: [], // { queueId, file, name, size, status, progress, error, controller }
  queueProcessing: false,
  compressingMediaId: null,

  // 灯箱状态
  lightboxItems: [],
  lightboxIndex: 0
};

let activeDialogResolver = null;
let toastSeq = 0;

// ==================== 提示与对话框 ====================
function showToast(message, type = 'info', duration = 3200) {
  const container = document.getElementById('toastContainer');
  if (!container) return;
  toastSeq += 1;
  const el = document.createElement('div');
  el.className = `toast ${type}`;
  el.textContent = message;
  el.dataset.id = String(toastSeq);
  container.appendChild(el);
  setTimeout(() => {
    el.style.opacity = '0';
    el.style.transition = 'opacity 0.25s ease';
    setTimeout(() => el.remove(), 260);
  }, duration);
}

function showDialog({ title = '提示', message = '', buttons = [], mount, beforeClose }) {
  return new Promise((resolve) => {
    if (activeDialogResolver) {
      activeDialogResolver(null,true);
      activeDialogResolver = null;
    }
    const modal = document.getElementById('confirmModal');
    const titleEl = document.getElementById('confirmModalTitle');
    const msgEl = document.getElementById('confirmModalMessage');
    const actionsEl = document.getElementById('confirmModalActions');

    titleEl.textContent = title;
    msgEl.textContent = message;
    const extra = document.getElementById('confirmExtra');
    if (mount) document.getElementById('toastContainer')?.replaceChildren();
    modal.classList.toggle('expanded', !!mount);
    extra.replaceChildren();
    actionsEl.innerHTML = '';

    const finish = (value, force = false) => {
      if (!force && beforeClose?.(value)===false) return;
      modal.classList.remove('active');
      extra.replaceChildren();
      modal.classList.remove('expanded');
      activeDialogResolver = null;
      resolve(value);
    };

    activeDialogResolver = finish;

    buttons.forEach((btn) => {
      const button = document.createElement('button');
      button.type = 'button';
      button.className = `btn btn-sm ${btn.variant || 'btn-soft'}`;
      button.textContent = btn.label;
      button.addEventListener('click', () => finish(btn.value));
      actionsEl.appendChild(button);
    });

    mount?.(extra, actionsEl, finish);
    modal.classList.add('active');
    modal.querySelector('.dialog-card').scrollTop = 0;
    modal.querySelector('#confirmCloseBtn').focus({ preventScroll: true });
  });
}

function confirmAction({ title = '确认操作', message, confirmLabel = '确定', cancelLabel = '取消', danger = false }) {
  return showDialog({
    title,
    message,
    buttons: [
      { label: cancelLabel, value: false, variant: 'btn-soft' },
      { label: confirmLabel, value: true, variant: danger ? 'btn-danger' : 'btn-primary' }
    ]
  });
}

// ==================== 初始化 ====================
// 跨页通知只传递事件类型，读取时始终以本机数据库为准。
const updates = typeof BroadcastChannel === 'function' ? new BroadcastChannel('CuteDiaryDB') : null;
let refreshUrls = false;

const searchJobs = createJobs();
let indexedRevision = -1;
let matched = new Map();
let querySeq = 0;
let fullDiary = null;

function clearIndex() {
  querySeq++;
  searchJobs.close();
  matched.clear();
  indexedRevision = -1;
}

async function searchText() {
  const q = state.searchQuery.trim().toLowerCase();
  const seq = ++querySeq;
  const revision = state.libraryRevision;
  const box = document.getElementById('searchInput');
  box?.setAttribute('aria-busy', 'true');
  try {
    if (q && state.diaries.some(d => d.preview.length === 140)) {
      if (indexedRevision !== revision) {
        const raw = await searchRows(revision);
        if (seq !== querySeq) return;
        await searchJobs.run('index', { ...raw, revision });
        if (seq !== querySeq) return;
        indexedRevision = revision;
      }
      const ids = await searchJobs.run('search', { query: q, revision });
      if (seq !== querySeq) return;
      matched = new Map(ids);
    } else matched.clear();
    updateDiaryListDOM();
  } catch (err) {
    if (seq === querySeq) showToast('全文检索失败：' + err.message, 'warning');
  } finally { if (seq === querySeq) box?.removeAttribute('aria-busy'); }
}

async function acceptChange({ id, diary, revision }) {
  if (state.libraryRevision + 1 !== revision) {
    await refreshLibrary();
    return;
  }
  const diaries = state.diaries.filter(d => d.id !== id);
  const trash = state.trash.filter(d => d.id !== id);
  if (diary) (diary.deletedAt ? trash : diaries).push(summaryOf(diary));
  // 已完成的检索按变更增量维护，收藏、编辑时无需重新解密整库。
  if (indexedRevision === state.libraryRevision && !document.querySelector('#searchInput[aria-busy]')) {
    const content = diary && !diary.deletedAt ? diary.content || '' : null;
    const query = state.searchQuery.trim().toLowerCase();
    if (query && content?.toLowerCase().includes(query)) matched.set(id,content);
    else matched.delete(id);
    searchJobs.run('patch', { before: indexedRevision, revision, id, content })
      .catch(() => { if (indexedRevision === revision) clearIndex(); });
    indexedRevision = revision;
  }
  acceptLibrary({ diaries, trash, revision });
}

function acceptLibrary({ diaries, revision, trash, workspace }, invalidate = false) {
  if (revision < state.libraryRevision) return;
  if (state.libraryRevision !== revision && indexedRevision !== revision) {
    clearIndex();
    if (state.searchQuery) queueMicrotask(searchText);
  }
  state.diaries = diaries;
  state.trash = trash;
  if (workspace) {
    state.workspace = workspace;
    if (!books().some(b => b.id === state.book)) state.book = 'main';
    if (workspace.books.length) selectTheme(currentBook().theme);
  }
  state.libraryRevision = revision;
  if (invalidate) refreshUrls = true;
  updateSyncIndicator();
}

async function refreshLibrary() {
  if (await libraryRevision() <= state.libraryRevision) return;
  const library = await getTimeline();
  if (library.revision <= state.libraryRevision) return;
  acceptLibrary(library, true);
  // 保留正在输入的草稿及其原始版本，保存时再核对冲突。
  render();
  // 另一页改变回忆偏好或删除日记后，旧的候选列表和预览也应立即失效。
  if (document.querySelector('#settingsModal.active #randomMemory')) {
    if (document.querySelector('#confirmModal.active .date-pair')) activeDialogResolver?.(null);
    openSettings('review');
  }
}

const sealed = encryptedSync({
  lock:withSyncLock, active:()=>!locking && !changingVault, notify:showToast,
  record:recordBackup, broadcast:()=>updates?.postMessage('binding')
});

function afterChange() {
  sealed.request();
  updates?.postMessage('library');
  maybeAutoSync();
}

async function loadBinding(saved) {
  const changed = state.backupToken !== saved.token || !state.backupFileHandle;
  if (changed) {
    state.backupFileHandle = saved.handle;
    state.backupFileName = saved.name || '';
    state.backupToken = saved.token;
    state.syncFailed = false;
  }
  state.autoSyncEnabled = saved.enabled;
  state.syncedRevision = saved.syncedRevision;
  state.lastSyncAt = saved.lastSyncAt;
  state.backupPermissionGranted = !!saved.handle &&
    await verifyHandlePermission(state.backupFileHandle).catch(() => false);
  updateSyncIndicator();
}

const drafts = createDraftSession(state, showToast);
const { enqueueMediaFiles, cancelAllUploadTasks, renderUploadQueue, renderEditorMedia } =
  createEditorMedia({ state, drafts, showToast, showDialog, openLightbox, hydrateThumbnails });
let idleMinutes = 5;
let locking = false;
let changingVault = false;
let lastActivity = Date.now();
let lastBackup;
let reminderDays = 7;

async function lockBook() {
  if (locking || changingVault || !isEncrypted()) return;
  locking = true;
  sealed.stop();
  document.getElementById('closePrint')?.click();
  clearIndex();
  document.body.classList.add('locking');
  const voice = document.getElementById('voicePanel');
  if (voice) document.getElementById('stopVoice').click();
  document.querySelectorAll('video,audio').forEach(video => video.pause());
  const saved = await drafts.flush();
  if (!saved || voice || state.saving || state.queueProcessing || state.compressingMediaId) {
    // 保护未成功写入的内容，解锁后可继续处理。
    if (document.querySelector('#passwordDialog').open) document.querySelector('#passwordCancel').click();
    await askPassword('日记本已锁定', '解锁后可继续编辑。', { locked: true, check: unlock });
    document.body.classList.remove('locking');
    lastActivity = Date.now();
    locking = false;
    return;
  }
  revokeAllObjectUrls();
  location.reload();
}

function startIdleTimer() {
  const check = () => {
    if (Date.now() - lastActivity >= idleMinutes * 60000) lockBook();
  };
  for (const name of ['pointerdown', 'keydown', 'wheel', 'touchstart']) {
    window.addEventListener(name, () => {
      check();
      if (!locking) lastActivity = Date.now();
    }, { capture: true, passive: true });
  }
  window.addEventListener('pageshow', check);
  window.addEventListener('focus', check);
  document.addEventListener('visibilitychange', check);
  setInterval(check, 5000);
}

let generated;
const backupLabels = { written: '已写入文件', confirmed: '已确认保存', verified: '已校验' };

function renderBackupStatus() {
  const stamp = rec => formatDate(rec.time) + ' ' + formatTime(rec.time);
  const status = document.getElementById('backupStatus');
  if (!status) return;
  const lines = [];
  if (lastBackup) lines.push(backupLabels[lastBackup.status] + ' · ' + stamp(lastBackup) +
    (lastBackup.revision === state.libraryRevision ? ' · 当前版本' : ' · 有新修改'));
  if (generated) lines.push('已生成 · ' + stamp(generated) + '，请确认下载已保存。');
  status.textContent = lines.join('\n') || '暂无已确认的完整备份';
  document.getElementById('confirmDownloadBtn').hidden = !generated;
}

async function loadBackupStatus() {
  const old = await getMeta('lastBackup');
  lastBackup = old?.status ? old : null;
  generated = await getMeta('generatedBackup', old && !old.status ? old : null);
}

async function recordBackup(revision, status = 'generated') {
  const record = { revision, status, time: Date.now() };
  try {
    if (status === 'generated') {
      await setMeta('generatedBackup', record);
      generated = record;
    } else {
      const clearPending = !generated || generated.revision <= revision;
      await setMetadata({ lastBackup: record, ...(clearPending ? { generatedBackup: null } : {}) });
      lastBackup = record;
      if (clearPending) generated = null;
    }
  } catch (err) {
    showToast('备份状态未能保存。' + errorText(err), 'warning', 6500);
    return;
  }
  renderBackupStatus();
  updateSyncIndicator();
  updates?.postMessage('backup-status');
}

function backupReminder() {
  if (!reminderDays || !state.diaries.length || state.syncedRevision === state.libraryRevision ||
      lastBackup?.revision === state.libraryRevision) return '';
  const last = Math.max(lastBackup?.time || 0, Date.parse(state.lastSyncAt) || 0);
  if (!last || Date.now() - last >= reminderDays * 86400000) return '建议备份';
  return '';
}

function errorText(err) {
  if (err.name === 'QuotaExceededError') return '本机存储空间不足，请先下载备份并释放空间，再重试。请勿清除站点数据。';
  return err.message || '操作未完成，请重试';
}

const requestFilePassword = () => askPassword('解密备份', '请输入生成这份备份时使用的密码。');

async function checkBackup(file) {
  const message = document.getElementById('verifyResult');
  message.textContent = '正在只读校验文件和本机附件…';
  try {
    const data = await readBackup(file, requestFilePassword);
    if (!data) { message.textContent = ''; return; }
    const check = await verifyBackup(data);
    const description = data.volume ? '这是第 '+data.volume.index+' 卷，共 '+data.volume.total+' 卷。请在导入时多选所有卷。' :
      data.singleBook ? '单本备份可以读取，不计作全库备份。' : data.light || data.incomplete ? '轻量或不完整文件，不能作为完整备份。' :
      check.identical ? '已校验，全部已保存日记和附件与本机一致。' : '文件可读取，与本机当前日记不完全一致。';
    if (check.identical) await recordBackup(check.revision, 'verified');
    message.textContent = description + ' 共 ' + data.diaries.length + ' 篇日记，' + data.mediaRecords.length + ' 个附件。';
  } catch (err) {
    message.textContent = '校验失败：' + errorText(err);
  }
}

async function exportMigration(all = false) {
  if (state.currentView === 'editor') {
    showToast('请先保存日记或保留草稿，再进行整库迁移', 'warning');
    return false;
  }
  const checked = id => all || document.getElementById(id).checked;
  const scope = {
    drafts: checked('moveDrafts'), trash: checked('moveTrash'), history: checked('moveHistory'),
    preferences: checked('movePrefs') ? {
      ...displayPreferences(),
      theme: document.documentElement.dataset.theme, sortOrder: state.sortOrder,
      idleMinutes, reminderDays, autoCompressVideo: state.autoCompressVideo,
      historyLimit: await getMeta('historyLimit', 5)
    } : null
  };
  return handleArchive(true, false, false, scope);
}

const perBookFilters = new Map();
const books = () => catalog(state.workspace.books,[...state.diaries,...state.trash],document.documentElement.dataset.theme);
const currentBook = () => books().find(b=>b.id===state.book) || books()[0];
const currentRows = () => state.diaries.filter(d => bookId(d) === state.book);

let writingSave;
async function updateWriting(change) {
  const workspace = { ...state.workspace, ...change };
  const revision = state.libraryRevision;
  writingSave = saveWorkspace(workspace,revision,true);
  try {
    await writingSave;
    if (revision === state.libraryRevision) {
      workspace.writingRevision++;
      state.workspace = workspace;
    }
    updates?.postMessage('writing');
  } finally { writingSave = null; }
}

async function updateWorkspace(change) {
  const workspace = { ...state.workspace, ...change };
  const revision = await saveWorkspace(workspace, state.libraryRevision);
  acceptLibrary({ diaries:state.diaries, trash:state.trash, workspace, revision });
  afterChange();
}

function switchBook(id) {
  if (id === state.book) return;
  const { filters, collection, moodFilter, tagFilter, searchQuery } = state;
  perBookFilters.set(state.book,{ filters,collection,moodFilter,tagFilter,searchQuery });
  Object.assign(state,perBookFilters.get(id) || { filters:{}, collection:'',moodFilter:'',tagFilter:'',searchQuery:'' });
  clearIndex();
  state.book = id;
  state.activeDiaryId = null;
  calendarMonth = listPosition = null;
  stopTimeline();
  selectTheme(currentBook().theme);
  try { sessionStorage.setItem('cute-book',id); } catch { /* 仅本页切换 */ }
  if (state.searchQuery) queueMicrotask(searchText);
}

function openBook(id) {
  if (state.currentView === 'editor') return showToast('先保存或保留草稿，再切换手账','warning');
  switchBook(id);
  closeSettings();
  state.currentView='list';
  render();
}

async function changePaper(theme) {
  try {
    if (state.workspace.books.length) {
      await updateWorkspace({ books: books().map(b => b.id===state.book ? {...b,theme} : b) });
    }
    selectTheme(theme);
    if (state.book==='main') {
      try { localStorage.setItem('cute-diary-theme',theme); } catch { /* 当前页生效 */ }
    }
  } catch (err) { showToast(errorText(err),'error'); }
}

async function exportOneBook(book) {
  if (!currentRows().length) return showToast('本册还没有已保存的日记','info');
  const revision = state.libraryRevision;
  const secure = isEncrypted();
  if (!await confirmAction({title:'仅导出这本',message:book.name+' · '+currentRows().length+' 篇已保存日记和对应附件。'+
    (secure?'使用本机密码加密。':'将生成明文 ZIP，请妥善保存。')+'不含草稿、历史及其他手账。',confirmLabel:'导出本册'})) return;
  try {
    const result = await exportArchive({singleBook:book.id});
    if (result.revision !== revision) throw new Error('导出期间日记有变更，请重新确认');
    if (!locking) downloadBlob(result.blob,'cute_diary_book.'+(secure?'cdiary':'zip'));
  } catch (err) { showToast(errorText(err),'error'); }
}

function closeSettings() {
  document.getElementById('settingsModal').classList.remove('active');
  document.getElementById('settingsBody').replaceChildren();
}

async function openSettings(tab = 'paper') {
  const modal = document.getElementById('settingsModal');
  const opening = !modal.classList.contains('active');
  const body = document.getElementById('settingsBody');
  modal.classList.add('active');
  modal.querySelectorAll('[data-tab]').forEach(button => {
    button.setAttribute('aria-pressed', String(tab === button.dataset.tab));
    button.onclick = () => openSettings(button.dataset.tab);
    if (opening && button.dataset.tab === tab) button.focus();
  });
  body.replaceChildren();
  modal.querySelector('.dialog-card').scrollTop = 0;
  const open = id => { closeSettings(); openDiaryView(id,true); };
  body.scrollTop = 0;
  if (tab === 'paper') renderThemes(body, changePaper);
  if (tab === 'review') renderReview(body, currentRows(), {
    all:state.diaries, books:books(), book:state.book, revision:state.libraryRevision, show:showDialog, notify:showToast,
    open:row=>open(row.id),
    write:(date,letter)=>{ closeSettings(); startNewDiary(date,{letter}); }
  });
  if (tab === 'album') renderAlbum(body, currentRows(), open);
  if (tab === 'publish') renderPublication(body, currentBook(), currentRows(), {
    confirm:confirmAction, download:downloadBlob, notify:showToast, active:rev=>!locking && rev===state.libraryRevision
  });
  if (tab === 'shelf') renderShelf(body, {
    books:books(), active:state.book, rows:state.diaries, select:openBook, notify:showToast, exportBook:exportOneBook,
    edit:async (books,id)=>{
      if (state.currentView === 'editor') throw new Error('先保存或保留草稿，再更改书架');
      await updateWorkspace({ books });
      openBook(id);
    }
  });
  if (tab === 'privacy') renderPrivacy(body);
  if (tab === 'recover') {
    try { await renderRecovery(body); }
    catch (err) { showToast('读取失败：' + err.message, 'error'); }
  }
}

async function renderRecovery(body) {
  if (state.trash.some(d => Date.now() - d.deletedAt >= RETENTION) && await purgeExpired()) {
    await refreshLibrary();
    afterChange();
  }
  const rows = await getDrafts();
  if (!document.querySelector('[data-tab="recover"][aria-pressed="true"]')) return;
  const trash = [...state.trash].sort((a,b) => b.deletedAt - a.deletedAt);
  body.innerHTML = `
    <label class="review-line">每篇保留的文字历史
      <select id="historyLimit">${[0,3,5,10,20].map(n => `<option value="${n}">${n ? n + ' 个版本' : '关闭'}</option>`).join('')}</select>
    </label>
    <p>记录手动保存前的标题、正文和标签。彻底删除日记时同时删除历史。</p>
    <h3>草稿 · ${rows.length}</h3><p>自动保存在此浏览器。保存为日记后，草稿会自动移除。</p>
    ${rows.map((row,i) => `<div class="recovery-row">
      <div><strong>${escapeHtml(row.fields.title || row.fields.content.slice(0,30) || '无标题草稿')}</strong>
      <small>${formatDate(row.time)} ${formatTime(row.time)} · ${row.media.length} 个附件</small></div>
      <button class="btn btn-primary btn-sm" data-resume="${i}">续写</button>
      <button class="text-action" data-discard="${i}">删除</button></div>`).join('')}
    <h3>回收站 · ${trash.length}</h3><p>删除后保留 30 天。普通备份不含草稿和回收站，可在整库迁移时勾选。</p>
    ${trash.map((d,i) => `<div class="recovery-row">
      <div><strong>${escapeHtml(d.title || '无标题日记')}</strong>
      <small>${formatDate(d.date)} · 剩余 ${Math.max(0,Math.ceil((d.deletedAt + RETENTION - Date.now()) / 86400000))} 天</small></div>
      <button class="btn btn-primary btn-sm" data-restore="${i}">恢复</button>
      <button class="text-action" data-purge="${i}">彻底删除</button></div>`).join('')}`;
  const limit = body.querySelector('#historyLimit');
  limit.value = await getMeta('historyLimit', 5);
  limit.onchange = async () => {
    const old = await getMeta('historyLimit', 5);
    const next = Number(limit.value);
    if (next < old && !await confirmAction({
      title: '减少历史保留数量', message: next ? '超出数量的旧版本将永久移除。' : '现有文字历史将全部清除。日记和附件保留。',
      confirmLabel: '确认调整', danger: true
    })) { limit.value = old; return; }
    try {
      if (state.currentView === 'editor') {
        limit.value = old;
        return showToast('请先保存或退出编辑，再调整历史数量', 'warning');
      }
      await setHistoryLimit(next);
      await refreshLibrary();
      afterChange();
      showToast('历史设置已保存', 'success');
    } catch (err) { limit.value = old; showToast(errorText(err), 'error'); }
  };
  body.querySelectorAll('button').forEach(button => {
    button.onclick = async () => {
      if (state.currentView === 'editor') return showToast('请先保存或退出当前编辑', 'warning');
      const { resume, discard, restore, purge } = button.dataset;
      button.disabled = true;
      try {
        if (resume != null) {
          const row = await loadDraft(rows[resume].id);
          switchBook(bookId(row.fields || row.original || {}));
          await drafts.restore(row);
          closeSettings();
          render();
          document.getElementById('tagInputInline').value = row.tagInput;
          document.getElementById('draftStatus').textContent = '已恢复草稿 · '+new Date(row.time).toLocaleTimeString('zh-CN',{hour12:false});
          if (row.fields.position) document.getElementById('diaryContent').scrollIntoView({block:'center'});
          return;
        }
        if ((discard ?? purge) != null && !await confirmAction({
          title: '彻底删除', message: '删除后无法恢复，确定继续吗？', danger: true, confirmLabel: '彻底删除'
        })) return;
        if (discard != null) {
          const row = rows[discard];
          await writeDraft(row.id, null, row.stamp);
          await updateDraftNotice();
        } else {
          const selected = trash[restore ?? purge];
          const expected = await getDiary(selected.id);
          if (!expected || expected.deletedAt !== selected.deletedAt) throw new Error('回收站已更新，请重新打开');
          const { deletedAt, ...diary } = expected;
          const result = await changeDiary({ expected, diary: restore != null ? diary : null });
          result.removed.forEach(revokeMediaObjectUrl);
          await acceptChange(result);
          afterChange();
          render();
          showToast(restore != null ? '日记已恢复' : '已彻底删除', 'success');
        }
        await openSettings('recover');
      } catch (err) { showToast(errorText(err), 'error'); }
      finally { button.disabled = false; }
    };
  });
}

function renderPrivacy(body) {
  const encrypted = isEncrypted();
  body.innerHTML = `<h3>本机加密 · ${encrypted ? '已开启' : '未开启'}</h3>
    <p>日记、媒体、草稿和回收站一起加密。请先备份，关闭其他日记页面，并妥善保管密码。忘记密码无法找回内容。</p>
    <p>开启后会解除明文同步绑定。旧文件仍是明文，请自行保管。新备份使用导出时的日记本密码。</p>
    ${encrypted ? `<label class="review-line">无操作后自动锁定<select id="idleMinutes">
      ${[1,5,15,30,60].map(n => `<option ${n === idleMinutes ? 'selected' : ''} value="${n}">${n} 分钟</option>`).join('')}
    </select></label>` : ''}
    <div class="backup-btn-row">
      ${encrypted ? '<button class="btn btn-primary btn-sm" id="lockNow">立即锁定</button>' : ''}
      <button class="btn btn-secondary btn-sm" id="secureBook">${encrypted ? '修改密码' : '开启加密'}</button>
      ${encrypted ? '<button class="btn btn-danger btn-sm" id="disableVault">关闭加密</button>' : ''}
    </div>`;
  body.querySelector('#lockNow')?.addEventListener('click', lockBook);
  body.querySelector('#idleMinutes')?.addEventListener('change', async e => {
    idleMinutes = Number(e.target.value);
    await setMeta('idleMinutes', idleMinutes);
  });
  body.querySelector('#secureBook').onclick = () => changePrivacy(false);
  body.querySelector('#disableVault')?.addEventListener('click', () => changePrivacy(true));
}

async function changePrivacy(disable) {
  if (state.currentView === 'editor' || state.syncInProgress) return showToast('请先结束编辑并等待同步完成', 'warning');
  let old = null;
  if (isEncrypted()) {
    old = await askPassword(disable ? '关闭加密' : '验证当前密码',
      disable ? '输入当前密码后，本机日记和附件将改为明文存放。' : '请输入当前日记本密码。');
    if (!old) return;
  }
  const next = disable ? null : await askPassword('设置日记本密码',
    '至少 8 位，建议使用较长且独有的密码。忘记密码无法恢复。完成后将重新打开日记本。', { create: true });
  if (!disable && !next) return;
  changingVault = true;
  sealed.stop();
  document.body.inert = true;
  showToast('正在转换本机数据，请勿关闭窗口…', 'info', 6000);
  try {
    await withSyncLock(() => changePassword(old, next));
    changingVault = false;
    updates?.postMessage('vault');
    location.reload();
  } catch (err) {
    changingVault = false;
    document.body.inert = false;
    showToast('设置未更改：' + errorText(err), 'error', 6000);
  }
}

async function initApp() {
  registerServiceWorker();

  try {
    if (await vaultConfig()) {
      await askPassword('解锁日记本', '输入本机密码，翻开你的手账。', { locked: true, check: unlock });
      document.getElementById('lockBtn').hidden = false;
      document.getElementById('localLabel').hidden = true;
      idleMinutes = await getMeta('idleMinutes', 5);
      lastActivity = Date.now();
      startIdleTimer();
    }
    try { state.book = sessionStorage.getItem('cute-book') || 'main'; } catch { /* 默认手账 */ }
    await loadBackupStatus();
    reminderDays = await getMeta('reminderDays', 7);
    const count = await updateDraftNotice();
    const [library, autoCompress, sortOrder, savedBackup] = await Promise.all([
      getTimeline(), getMeta('autoCompressVideo', false), getMeta('sortOrder', 'desc'), getSavedBackupHandle()
    ]);
    if (library.trash.some(d => Date.now() - d.deletedAt >= RETENTION) && await purgeExpired()) {
      acceptLibrary(await getTimeline());
      updates?.postMessage('library');
    } else acceptLibrary(library);
    if (count) showToast('有 ' + count + ' 篇草稿，可在「手账 → 草稿与回收站」续写', 'info', 5000);
    state.autoCompressVideo = Boolean(autoCompress);
    state.sortOrder = sortOrder === 'asc' ? 'asc' : 'desc';
    try {
      const last = sessionStorage.getItem('cute-reading');
      if (spread.matches && currentRows().some(d => d.id === last)) {
        state.activeDiaryId = last;
        const saved = JSON.parse(sessionStorage.getItem('cute-reading-position'));
        if (saved?.id === last && Number.isFinite(saved.top)) readingPosition = saved;
      }
    } catch { /* 存储不可用时从首篇打开 */ }
    await loadBinding(savedBackup);
    bindGlobalEvents();
    sealed.request();
    render();
    const refresh = async (event) => {
      try {
        if (event.data === 'backup-status' || event.type === 'focus') {
          await loadBackupStatus();
          renderBackupStatus();
          updateSyncIndicator();
        }
        if (event.data === 'vault') {
          location.reload();
          return;
        }
        await refreshLibrary();
        if (event.data === 'writing' || event.type === 'focus') {
          const revision = state.libraryRevision;
          const updated = await latestWriting(state.workspace.writingRevision,revision);
          if (updated && revision === state.libraryRevision && updated.writingRevision > state.workspace.writingRevision) {
            state.workspace = updated;
          }
        }
        if (event.data !== 'library') {
          await loadBinding(await getSavedBackupHandle());
          if (event.data === 'synced') state.syncFailed = false;
          updateSyncIndicator();
          if (event.data === 'binding' && document.getElementById('backupModal').classList.contains('active')) {
            openBackupModal();
          }
        }
      } catch (err) {
        showToast(`刷新本地记录失败：${err.message}`, 'warning');
      }
    };
    updates?.addEventListener('message', refresh);
    window.addEventListener('focus', refresh);
    if (state.autoSyncEnabled && state.backupPermissionGranted &&
        (state.backupToken || state.syncedRevision != null) &&
        state.syncedRevision !== state.libraryRevision) {
      maybeAutoSync();
    }
  } catch (err) {
    console.error('初始化失败:', err);
    const app = document.getElementById('app');
    app.innerHTML = `
      <div class="empty-state">
        <div class="icon">😥</div>
        <h2>本地存储初始化失败</h2>
        <p>${escapeHtml(err.message || '请尝试使用新版 Chrome / Edge / Safari 浏览器，并关闭无痕模式后重试。')}</p>
        <div class="empty-actions">
          <button class="btn btn-primary" type="button" onclick="location.reload()">🔄 重新加载</button>
        </div>
      </div>
    `;
  }
}

async function registerServiceWorker() {
  if (!('serviceWorker' in navigator) || !window.isSecureContext) return;
  try {
    const registration = await navigator.serviceWorker.register('./sw.js', { updateViaCache: 'none' });
    const button = document.getElementById('updateAppBtn');
    const busy = () => state.currentView === 'editor' || state.saving || state.syncInProgress || sealed.busy() ||
      !!document.querySelector('.modal.active');
    let requested = false;
    const check = () => {
      if (registration.waiting && navigator.serviceWorker.controller) button.hidden = false;
    };
    const watch = () => registration.installing?.addEventListener('statechange', check);
    registration.addEventListener('updatefound', watch);
    watch();
    check();
    button.addEventListener('click', () => {
      if (busy()) {
        showToast('请先退出编辑、关闭弹窗并等待同步完成', 'info');
        return;
      }
      if (!registration.waiting) return location.reload();
      requested = true;
      registration.waiting.postMessage('activate-update');
    });
    navigator.serviceWorker.addEventListener('controllerchange', () => {
      if (requested && !busy()) location.reload();
    });
  } catch (err) {
    console.warn('Service Worker 注册失败:', err);
  }
}

function bindGlobalEvents() {
  trackKeyboard();
  swipe(entryPage, step => {
    if (fullDiary && state.currentView!=='editor' && !document.querySelector('.modal.active')) turnPage(step);
  });
  swipe(document.getElementById('modalContent'),stepLightbox);
  document.getElementById('quickNote').onclick = () => startNewDiary(new Date(), {quick:true});
  window.addEventListener('pagehide', () => drafts.flush());
  document.addEventListener('paste', e => {
    if (state.currentView!=='editor' || state.saving || document.querySelector('.modal.active, dialog[open]')) return;
    const files = Array.from(e.clipboardData?.files || []).filter(f=>f.type.startsWith('image/'));
    if (!files.length) return;
    e.preventDefault();
    enqueueMediaFiles(files);
  });
  spread.addEventListener('change', () => {
    calendarMonth = null;
    render();
  });
  document.getElementById('prevEntry').addEventListener('click', () => turnPage(-1));
  document.getElementById('nextEntry').addEventListener('click', () => turnPage(1));
  calendarToggle.addEventListener('click', () => {
    const selected = state.diaries.find(d => d.id === state.activeDiaryId);
    calendarMonth = calendarMonth ? null : new Date(selected ? diaryTime(selected) : Date.now());
    timelinePage.scrollTop = 0;
    render();
  });
  document.getElementById('brandHome').addEventListener('click', () => navigateHome());
  document.getElementById('brandHome').addEventListener('keydown', (e) => {
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      navigateHome();
    }
  });
  document.getElementById('headerNewBtn').addEventListener('click', () => startNewDiary());
  document.getElementById('settingsBtn').onclick = () => openSettings();
  document.getElementById('draftNotice').onclick = () => openSettings('recover');
  document.getElementById('lockBtn').onclick = lockBook;
  document.getElementById('settingsModal').addEventListener('click', e => {
    if (e.target === e.currentTarget || e.target.closest('[data-close-modal]')) closeSettings();
  });
  function rememberReading() {
    if (!fullDiary || !spread.matches || state.currentView === 'editor') return;
    try {
      sessionStorage.setItem('cute-reading-position', JSON.stringify({ id: fullDiary.id, top: entryPage.scrollTop }));
    } catch { /* 隐私模式下忽略滚动位置 */ }
  }
  window.addEventListener('pagehide', rememberReading);
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) {
      rememberReading();
      drafts.flush();
    }
  });
  document.getElementById('openHelpBtn').addEventListener('click', () => {
    closeSettings();
    document.getElementById('helpModal').classList.add('active');
  });
  document.getElementById('openBackupBtn').addEventListener('click', () => openBackupModal());

  // 隐藏导入 input 监听器（清空 value 支持重复选择同一文件）
  document.getElementById('verifyInput').onchange = e => {
    const file = e.target.files[0];
    e.target.value = '';
    if (file) checkBackup(file);
  };
  const importInput = document.getElementById('importInput');
  importInput.addEventListener('change', (e) => {
    const files = Array.from(e.target.files || []);
    e.target.value = '';
    if (files.length) handleImportFile(files);
  });

  // 灯箱事件
  document.getElementById('lightboxClose').addEventListener('click', closeLightbox);
  document.getElementById('lightboxPrev').addEventListener('click', () => stepLightbox(-1));
  document.getElementById('lightboxNext').addEventListener('click', () => stepLightbox(1));
  document.getElementById('mediaModal').addEventListener('click', (e) => {
    if (e.target === e.currentTarget || e.target.id==='modalContent') closeLightbox();
  });

  // 通用弹窗关闭
  document.querySelectorAll('[data-close-modal]').forEach((btn) => {
    btn.addEventListener('click', () => {
      document.getElementById(btn.dataset.closeModal)?.classList.remove('active');
    });
  });

  document.getElementById('helpModal').addEventListener('click', (e) => {
    if (e.target === e.currentTarget) e.currentTarget.classList.remove('active');
  });

  document.getElementById('backupModal').addEventListener('click', (e) => {
    if (e.target === e.currentTarget) e.currentTarget.classList.remove('active');
  });

  document.getElementById('confirmCloseBtn').addEventListener('click', () => {
    if (activeDialogResolver) activeDialogResolver(null);
  });

  document.getElementById('confirmModal').addEventListener('click', (e) => {
    if (e.target === e.currentTarget && activeDialogResolver) activeDialogResolver(null);
  });

  // 键盘快捷键
  document.addEventListener('keydown', (e) => {
    if (document.querySelector('#passwordDialog').open || document.getElementById('printBook')) return;
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase()==='s' && state.currentView==='editor') {
      e.preventDefault();
      if (!e.isComposing && !e.repeat && !document.querySelector('.modal.active')) saveCurrentDiary();
      return;
    }
    if (e.key === 'Tab') {
      const active = [...document.querySelectorAll('.dialog-modal.active')].at(-1);
      if (active) {
        const stops = [...active.querySelectorAll('button, input, select, textarea, summary, [tabindex="0"], a[href]')].filter(
          node => !node.disabled && node.getClientRects().length
        );
        if (stops.length && (!active.contains(document.activeElement) ||
            document.activeElement === (e.shiftKey ? stops[0] : stops.at(-1)))) {
          e.preventDefault();
          (e.shiftKey ? stops.at(-1) : stops[0]).focus();
        }
      }
    }
    const lightbox = document.getElementById('mediaModal');
    if (lightbox.classList.contains('active')) {
      if (e.key === 'Escape') closeLightbox();
      if (e.key === 'ArrowLeft') stepLightbox(-1);
      if (e.key === 'ArrowRight') stepLightbox(1);
      return;
    }
    if (e.key === 'Escape') {
      const helpModal = document.getElementById('helpModal');
      const backupModal = document.getElementById('backupModal');
      if (activeDialogResolver) {
        activeDialogResolver(null);
      } else if (helpModal.classList.contains('active')) {
        helpModal.classList.remove('active');
      } else if (backupModal.classList.contains('active')) {
        backupModal.classList.remove('active');
      } else {
        closeSettings();
      }
    }
  });

  // 提醒尚未保存的编辑及未完成的写入。
  window.addEventListener('beforeunload', (e) => {
    if (locking) return;
    if (document.getElementById('voicePanel') || writingSave || changingVault || sealed.busy() || state.queueProcessing || state.compressingMediaId || drafts.needsSave() || state.saving || state.syncInProgress) {
      e.preventDefault();
      e.returnValue = '';
    }
  });
}

function updateSyncIndicator() {
  const dot = document.getElementById('headerSyncDot');
  const footer = document.getElementById('footerSyncText');
  const bound = !!state.backupFileHandle;
  const current = state.syncedRevision === state.libraryRevision;
  const reminder = backupReminder();
  let label = reminder || (isEncrypted() ? '已加密' : '可导出备份');
  document.getElementById('openBackupBtn').classList.toggle('due', !!reminder);
  if (bound) {
    if (state.syncInProgress) label = '正在同步';
    else if (!state.backupPermissionGranted) label = '同步待授权';
    else if (state.syncFailed) label = '同步失败，请重试';
    else if (!state.autoSyncEnabled) label = '自动同步已暂停';
    else label = current ? '已同步' : '等待同步';
  }
  dot.hidden = !bound;
  dot.classList.toggle('warning', !current || state.syncFailed || !state.autoSyncEnabled ||
    !state.backupPermissionGranted || state.syncInProgress);
  footer.textContent = bound ? label + ' · ' + state.backupFileName : label;
  const line = document.getElementById('syncStatus');
  if (line) line.textContent = footer.textContent;
  const mark = document.getElementById('syncStatusDot');
  if (mark) mark.className = dot.className;
  const history = document.getElementById('lastFileSync');
  if (history) {
    history.textContent = state.lastSyncAt && state.syncedRevision != null
      ? `上次成功写入 ${formatDate(state.lastSyncAt)} ${formatTime(state.lastSyncAt)}${state.syncDuration != null ? ' · 全量同步 ' + state.syncDuration + ' ms' : ''}` : '';
  }
  for (const id of ['syncNowBtn', 'bindFileBtn', 'grantPermBtn', 'unbindFileBtn', 'autoSyncCheckbox']) {
    const el = document.getElementById(id);
    if (el) el.disabled = state.syncInProgress;
  }
}

function withSyncLock(action) {
  return navigator.locks ? navigator.locks.request('CuteDiaryDB:sync', action) : action();
}

let syncJob = null;
let syncRequested = false;
let manualRequested = false;

function maybeAutoSync(manual = false) {
  if (isEncrypted() || !state.backupFileHandle || (!manual && !state.autoSyncEnabled)) return Promise.resolve(false);
  syncRequested = true;
  manualRequested ||= manual;
  if (!syncJob) {
    syncJob = drainSyncQueue().finally(() => {
      syncJob = null;
      state.syncInProgress = false;
      updateSyncIndicator();
    });
  }
  return syncJob;
}

async function drainSyncQueue() {
  state.syncInProgress = true;
  updateSyncIndicator();
  let success = false;
  while (syncRequested) {
    const manual = manualRequested;
    syncRequested = manualRequested = false;
    success = false;
    try {
      // 手动和自动同步共用队列。拿到跨页锁后再取快照，旧标签页不能用旧列表覆盖新文件。
      await withSyncLock(async () => {
        const binding = await getSavedBackupHandle();
        const changed = binding.token !== state.backupToken;
        if (changed || !binding.handle || (!manual && !binding.enabled)) {
          await loadBinding(binding);
          if (!binding.handle || !binding.enabled || manual) return;
        }
        const handle = state.backupFileHandle;
        if (!await verifyHandlePermission(handle)) {
          state.backupPermissionGranted = false;
          showToast('请在「备份」中重新授权本地文件', 'warning');
          return;
        }
        const started = performance.now();
        const payload = await buildBackupPayload();
        const now = await writeBackupToHandle(handle, payload);
        state.syncDuration = Math.round(performance.now() - started);
        state.lastSyncAt = now;
        state.syncedRevision = payload.revision;
        state.backupPermissionGranted = true;
        state.syncFailed = false;
        success = true;
        updates?.postMessage('synced');
      });
    } catch (err) {
      state.syncFailed = true;
      if (err.code === 'PERMISSION_REQUIRED' || err.name === 'NotAllowedError') {
        state.backupPermissionGranted = false;
      }
      showToast(`日记保存在本机，同步未完成：${err.message}`, 'warning', 6000);
    }
  }
  return success;
}

// ==================== 路由与导航 ====================
async function confirmLeaveEditorIfDirty() {
  if (state.saving) return false;
  if (state.currentView !== 'editor') return true;
  if (state.queueProcessing || state.compressingMediaId) {
    const ok = await confirmAction({
      title: '正在处理媒体',
      message: '当前还有附件正在处理，离开会取消未完成的任务。确定要离开吗？',
      confirmLabel: '取消并离开',
      danger: true
    });
    if (!ok) return false;
    cancelAllUploadTasks();
  }
  if (state.editorDirty) {
    const choice = await showDialog({
      title: '尚未保存', message: '要把当前内容留在本机草稿中吗？',
      buttons: [
        { label: '继续编辑', value: null, variant: 'btn-soft' },
        { label: '放弃修改', value: 'discard', variant: 'btn-danger' },
        { label: '保留草稿', value: 'keep', variant: 'btn-primary' }
      ]
    });
    if (!choice) return false;
    if (choice === 'keep' && !await drafts.flush()) return false;
    if (choice === 'discard') {
      try { await drafts.discard(); }
      catch (err) { showToast(errorText(err), 'error'); return false; }
    }
  }
  cleanupEditorTempMedia();
  return true;
}

function cleanupEditorTempMedia() {
  document.body.classList.remove('writing-focus');
  drafts.clear();
  state.editorPendingRecords.forEach((_, id) => revokeMediaObjectUrl(id));
  state.editorPendingRecords.clear();
  state.editorOriginal = null;
  state.readOriginal = null;
  entryPage.replaceChildren();
  state.editorMedia = [];
  state.editorDraft = null;
  state.editorDirty = false;
  state.uploadQueue = [];
}

async function navigateHome() {
  if (!(await confirmLeaveEditorIfDirty())) return;
  state.currentView = 'list';
  calendarMonth = null;
  if (!spread.matches) state.activeDiaryId = null;
  render();
}

async function startNewDiary(date = new Date(), {quick=false, letter=''} = {}) {
  if (!(await confirmLeaveEditorIfDirty())) return;
  state.activeDiaryId = null;
  const starter = !quick && !letter && startingTemplate(state.workspace, state.book);
  state.editorDraft = {
    title: '',
    content: letter || starter?.text || '', quick,
    mood: '',
    weather: '',
    tags: [],
    date: date.toISOString(), localDate: toLocalDateTimeInput(date), bookId: state.book
  };
  state.editorMedia = [];
  state.editorPendingRecords.clear();
  state.editorOriginal = null;
  state.editorDirty = false;
  state.uploadQueue = [];
  state.currentView = 'editor';
  render();
  if (quick || letter) {
    const text = document.getElementById('diaryContent');
    text.focus({preventScroll:true});
    text.setSelectionRange(text.value.length,text.value.length);
    if (letter) drafts.changed();
  }
  if (starter) {
    const text = document.getElementById('diaryContent');
    const pos = starter.group ? text.value.indexOf('\n')+1 : text.value.length;
    text.setSelectionRange(pos,pos);
    document.getElementById('clearStarter').hidden = false;
  }
  window.scrollTo({ top: 0, behavior: 'smooth' });
}

async function openDiaryView(id, fromCalendar = false) {
  if (!(await confirmLeaveEditorIfDirty())) return;
  const selected = state.diaries.find(d=>d.id===id);
  if (!selected) return;
  if (fromCalendar) switchBook(bookId(selected));
  state.activeDiaryId = id;
  state.currentView = 'view';
  if (fromCalendar) {
    listPosition = null;
    calendarMonth = null;
    revealDiary(id);
  }
  if (!spread.matches || fromCalendar || refreshUrls) render();
  else showSelectedEntry();
  if (spread.matches) {
    timeline?.show(getFilteredDiaries().findIndex(d => d.id === id));
    timelinePage.querySelector('.diary-card[aria-current]')?.scrollIntoView({ block: 'nearest' });
  } else {
    window.scrollTo({ top: 0, behavior: 'smooth' });
  }
}

function openDiaryEditor(id, diary = fullDiary) {
  if (diary?.id !== id) return;
  if (!diary) return;
  state.activeDiaryId = id;
  state.editorDraft = {
    title: diary.title || '',
    content: diary.content || '',
    mood: diary.mood || '',
    weather: diary.weather || '',
    ...(diary.excludeMemory ? {excludeMemory:true} : {}),
    tags: [...(diary.tags || [])],
    date: diary.date || new Date().toISOString(), localDate: diary.localDate, bookId: bookId(diary)
  };
  state.editorMedia = (diary.media || []).map((m) => ({ ...m, isNew: false }));
  state.editorPendingRecords.clear();
  state.editorOriginal = diary;
  state.editorDirty = false;
  state.uploadQueue = [];
  state.currentView = 'editor';
  render();
  window.scrollTo({ top: 0, behavior: 'smooth' });
}

// ==================== 筛选与统计 ====================
function revealDiary(id) {
  if ((filterNote(state.filters) || state.searchQuery || state.moodFilter || state.tagFilter || state.collection) && !getFilteredDiaries().some(d => d.id === id)) {
    state.searchQuery = state.moodFilter = state.tagFilter = state.collection = '';
    state.filters = {};
  }
}

function compareDiaryDates(a, b) {
  const diff = diaryTime(b).localeCompare(diaryTime(a)) || new Date(b.date).getTime() - new Date(a.date).getTime();
  return state.sortOrder === 'desc' ? diff : -diff;
}

function getFilteredDiaries() {
  const query = state.searchQuery.trim().toLowerCase();
  const normalizedQuery = normalizeDateQuery(query);

  const list = currentRows().filter((diary) => {
    if (!accepts(diary,state.filters)) return false;
    if (state.collection === 'favorite' && !diary.favorite) return false;
    if (state.collection === 'today' && !anniversary(diary)) return false;
    const matchMood = !state.moodFilter || diary.mood === state.moodFilter;
    const matchTag = !state.tagFilter || (diary.tags || []).includes(state.tagFilter);
    if (!matchMood || !matchTag) return false;
    if (!query) return true;

    const title = (diary.title || '').toLowerCase();
    const content = diary.preview.toLowerCase();
    const dateStr = formatDate(diaryTime(diary)).toLowerCase();
    const tagsMatch = (diary.tags || []).some((t) => t.toLowerCase().includes(query));
    return matched.has(diary.id) || title.includes(query) || content.includes(query) || dateStr.includes(normalizedQuery) || tagsMatch;
  });

  return list.sort((a,b) => Number(!!b.pinned) - Number(!!a.pinned) || compareDiaryDates(a,b));
}

function computeStats() {
  const totalDiaries = currentRows().length;
  let totalImages = 0;
  let totalVideos = 0;
  let totalAudio = 0;
  const moodCounts = {};

  currentRows().forEach((d) => {
    (d.media || []).forEach((m) => {
      if (m.type === 'video') totalVideos += 1;
      else if (m.type === 'image') totalImages += 1;
      else if (m.type === 'audio') totalAudio += 1;
    });
    if (d.mood) moodCounts[d.mood] = (moodCounts[d.mood] || 0) + 1;
  });

  const topEntry = Object.entries(moodCounts).sort((a, b) => b[1] - a[1])[0];
  return {
    totalDiaries,
    totalImages,
    totalVideos,
    totalAudio,
    topMood: topEntry ? topEntry[0] : '😊'
  };
}

function updateHeaderStats() {
  const el = document.getElementById('headerStatsInline');
  if (!el) return;
  const stats = computeStats();
  const brand = document.querySelector('#brandHome h1');
  brand.textContent = state.workspace.books.length ? currentBook().name : '小可爱日记本';
  brand.title = brand.textContent;
  if (stats.totalDiaries === 0) {
    el.textContent = '记录每一天的细碎温柔';
    return;
  }
  const parts = [`${stats.totalDiaries} 篇`];
  if (stats.totalImages > 0) parts.push(`${stats.totalImages} 图`);
  if (stats.totalVideos > 0) parts.push(`${stats.totalVideos} 视频`);
  if (stats.totalAudio > 0) parts.push(`${stats.totalAudio} 录音`);
  el.textContent = `已珍藏 ${parts.join(' · ')}`;
}

// ==================== 主渲染 ====================
// 页宽变化只切换布局，保留编辑器节点、光标、上传队列和未提交标签。
const spread = window.matchMedia('(min-width: 1024px)');
const timelinePage = document.getElementById('timelinePage');
const entryPage = document.getElementById('entryPage');
const calendarToggle = document.getElementById('calendarToggle');
let calendarMonth = null;
let displayedDiary = null;
let readingPosition = null;

function render() {
  if (state.currentView !== 'editor') document.body.classList.remove('writing-focus');
  rememberTimeline();
  if (refreshUrls && state.currentView !== 'editor') {
    revokeAllObjectUrls();
    refreshUrls = false;
  }
  if (state.currentView === 'view' && !state.diaries.some(d => d.id === state.activeDiaryId)) {
    state.currentView = 'list';
    state.activeDiaryId = null;
  }
  updateHeaderStats();
  const wide = spread.matches;
  const editing = state.currentView === 'editor';
  const filtered = getFilteredDiaries();
  if (!wide && state.currentView === 'view' && !filtered.some(d => d.id === state.activeDiaryId)) {
    state.currentView = 'list';
    state.activeDiaryId = null;
  }
  timelinePage.hidden = !wide && state.currentView !== 'list';
  entryPage.hidden = !wide && state.currentView === 'list';
  calendarToggle.hidden = timelinePage.hidden || (wide && !currentRows().length);
  calendarToggle.setAttribute('aria-pressed', String(!!calendarMonth));
  calendarToggle.querySelector('span').textContent = calendarMonth ? '时间线' : '月历';
  if (entryPage.hidden) entryPage.replaceChildren();
  if (timelinePage.hidden) {
    stopTimeline();
    timelinePage.replaceChildren();
  } else if (calendarMonth || (wide && !currentRows().length)) {
    renderCalendar();
  } else {
    renderListView(timelinePage, filtered);
  }
  if (editing && !entryPage.querySelector('#diaryTitle')) {
    renderEditorView(entryPage);
    entryPage.scrollTop = 0;
  }
  showSelectedEntry(filtered);
}

function showSelectedEntry(filtered = getFilteredDiaries()) {
  if (entryPage.hidden || state.currentView === 'editor') stopDetailMedia();
  const editing = state.currentView === 'editor';
  const nav = document.getElementById('pageNav');
  const label = document.getElementById('pageLabel');
  nav.hidden = !spread.matches || editing || !filtered.length;
  label.textContent = editing ? '正在书写' : currentRows().length ? '日记内页' : '第一页';
  if (entryPage.hidden || editing) displayedDiary = fullDiary = null;
  if (entryPage.hidden) return;

  // 默认翻开排序后的第一篇，用户明确选择的日记在筛选结果中时保持选中。
  let index = filtered.findIndex(d => d.id === state.activeDiaryId);
  if (!editing && index < 0) {
    index = filtered.length ? 0 : -1;
    state.activeDiaryId = filtered[0]?.id ?? null;
    if (!filtered.length) state.currentView = 'list';
  }
  if (index >= 0 && !calendarMonth && !editing && state.currentView === 'view' && displayedDiary !== filtered[index]) timeline?.show(index);
  timelinePage.querySelectorAll('.diary-card').forEach(card => {
    if (card.dataset.diaryId === state.activeDiaryId) card.setAttribute('aria-current', 'true');
    else card.removeAttribute('aria-current');
  });
  if (editing) return;

  if (!nav.hidden) {
    document.getElementById('prevEntry').disabled = index === 0;
    document.getElementById('nextEntry').disabled = index === filtered.length - 1;
    document.getElementById('pagePosition').textContent = `${index + 1} / ${filtered.length}`;
  }
  // 切换月历、时间线时保持同一篇正文的滚动位置和媒体播放进度。
  if (displayedDiary && displayedDiary === filtered[index]) return;
  stopDetailMedia();
  displayedDiary = filtered[index] || null;
  entryPage.scrollTop = 0;
  if (index >= 0) {
    const selected = filtered[index];
    fullDiary = null;
    entryPage.replaceChildren();
    getDiary(selected.id).then(diary => {
      if (displayedDiary !== selected || !diary || diary.deletedAt) return;
      fullDiary = diary;
      renderDetailView(entryPage, diary);
      if (readingPosition?.id === diary.id) entryPage.scrollTop = readingPosition.top;
      readingPosition = null;
      try { sessionStorage.setItem('cute-reading', diary.id); } catch { /* 隐私模式 */ }
    }).catch(err => showToast('正文读取失败：' + err.message, 'error'));
  } else {
    renderBlankPage();
  }
}

function turnPage(step) {
  const filtered = getFilteredDiaries();
  const current = filtered.findIndex(d => d.id === state.activeDiaryId);
  const next = filtered[current + step];
  if (!next) return;
  if (calendarMonth) {
    calendarMonth = new Date(diaryTime(next));
    renderCalendar();
  }
  openDiaryView(next.id);
}

function renderBlankPage() {
  const empty = !currentRows().length;
  entryPage.innerHTML = `
    <div class="first-page">
      <div class="first-page-date">${formatDate(new Date())}</div>
      ${document.getElementById('bookDoodle').innerHTML}
      <h2>${empty ? '翻开手账的第一页' : '这一页还空着'}</h2>
      <p>${empty ? '今天，有什么想记住的小事？' : '换个关键词找一找，或写下今天的故事。'}</p>
      <div class="empty-actions">
        <button type="button" class="btn btn-strawberry btn-lg" id="emptyWriteBtn">${empty ? '✎ 写下第一篇' : '✎ 写一篇'}</button>
        ${empty ? '<button type="button" class="btn btn-paper" id="emptyImportBtn">导入旧备份</button>' : ''}
      </div>
    </div>
  `;
  document.getElementById('emptyWriteBtn').addEventListener('click', () => startNewDiary());
  document.getElementById('emptyImportBtn')?.addEventListener('click', () => document.getElementById('importInput').click());
}

function renderCalendar() {
  stopTimeline();
  const today = new Date();
  const month = calendarMonth || today;
  const year = month.getFullYear();
  const m = month.getMonth();
  const offset = new Date(year, m, 1).getDay();
  const days = new Date(year, m + 1, 0).getDate();
  const daily = new Map();
  for (const diary of currentRows()) {
    const date = new Date(diaryTime(diary));
    if (date.getFullYear() !== year || date.getMonth() !== m) continue;
    const day = date.getDate();
    if (!daily.has(day)) daily.set(day, []);
    daily.get(day).push(diary);
  }
  for (const rows of daily.values()) {
    rows.sort(compareDiaryDates);
  }
  const cells = Array.from({ length: days }, (_, i) => {
    const day = i + 1;
    const rows = daily.get(day);
    const current = today.getFullYear() === year && today.getMonth() === m && today.getDate() === day;
    const text = rows ? `打开当天日记（共 ${rows.length} 篇）` : '写日记';
    return `<button type="button" class="calendar-day" data-day="${day}"
      aria-label="${m + 1}月${day}日，${text}" title="${text}"
      ${current ? 'aria-current="date"' : ''} ${i === 0 ? `style="grid-column-start:${offset + 1}"` : ''}>
      <span>${day}</span>${rows ? '<i aria-hidden="true"></i>' : ''}
    </button>`;
  }).join('');
  timelinePage.innerHTML = `
    <div class="calendar">
      <div class="calendar-heading">
        <button type="button" class="flip-month" data-step="-1" aria-label="上个月">‹</button>
        <h2 aria-live="polite">${year} 年 <strong>${m + 1}</strong> 月</h2>
        <button type="button" class="flip-month" data-step="1" aria-label="下个月">›</button>
      </div>
      <div class="calendar-grid">
        ${[...'日一二三四五六'].map(d => `<span>${d}</span>`).join('')}
        ${cells}
      </div>
      <div class="calendar-hint">
        <span>${daily.size ? '圆点标记有日记的日期' : '选一个日期，写下那天的日记'}</span>
        <button type="button" id="goToday">回到今天</button>
      </div>
    </div>
  `;
  timelinePage.querySelectorAll('[data-step]').forEach(btn => {
    btn.addEventListener('click', () => {
      calendarMonth = new Date(year, m + Number(btn.dataset.step), 1);
      renderCalendar();
      timelinePage.querySelector(`[data-step="${btn.dataset.step}"]`).focus();
    });
  });
  document.getElementById('goToday').addEventListener('click', () => {
    calendarMonth = new Date();
    renderCalendar();
    timelinePage.querySelector('[aria-current="date"]').focus();
  });
  timelinePage.querySelector('.calendar-grid').addEventListener('click', event => {
    const button = event.target.closest('[data-day]');
    if (!button) return;
    const day = Number(button.dataset.day);
    const rows = daily.get(day);
    const now = new Date();
    const write = () => startNewDiary(new Date(year,m,day,now.getHours(),now.getMinutes()));
    if (!rows) return write();
    if (rows.length === 1) return openDiaryView(rows[0].id,true);
    chooseDay(showDialog,rows,year+' 年 '+(m+1)+' 月 '+day+' 日').then(({selected,create})=>{
      if (selected) openDiaryView(selected,true);
      if (create) write();
    });
  });
}

function getDateParts(dateStr) {
  const d = new Date(dateStr);
  if (Number.isNaN(d.getTime())) {
    return { year: '', month: '', day: '--', weekday: '', yearMonthKey: 'unknown', yearMonthLabel: '未知日期' };
  }
  const year = d.getFullYear();
  const month = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  const weekdays = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'];
  return {
    year,
    month,
    day,
    weekday: weekdays[d.getDay()],
    yearMonthKey: `${year}-${month}`,
    yearMonthLabel: `${year}年 ${Number(month)}月`
  };
}

// -------------------- 列表视图 --------------------
let timeline, searchTimer, thumbObserver;
let listPosition = null;
function stopTimeline() {
  timeline?.close();
  timeline = null;
  thumbObserver?.disconnect();
  clearTimeout(searchTimer);
}

function rememberTimeline() {
  if (!timeline) return;
  const top = spread.matches ? timelinePage.getBoundingClientRect().top : 0;
  const first = [...timelinePage.querySelectorAll('.diary-card')].find(el => el.getBoundingClientRect().bottom > top);
  if (first) listPosition = { id: first.dataset.diaryId, offset: first.getBoundingClientRect().top - top };
}

function renderListView(container, filtered) {
  container.innerHTML = `
    <section class="toolbar-strip">
      <div class="search-row">
        <div class="search-box">
          <span class="search-icon" aria-hidden="true">⌕</span>
          <input type="text" id="searchInput" placeholder="搜索标题、正文、日期或标签…" value="${escapeHtml(state.searchQuery)}">
          <button type="button" class="search-clear" id="searchClearBtn" aria-label="清除搜索" ${state.searchQuery ? '' : 'hidden'}>×</button>
        </div>
        <button type="button" class="btn btn-paper btn-sm" id="moreFilters">筛选</button>
        <button type="button" class="btn btn-paper btn-sm" id="sortToggleBtn" title="切换排序顺序">
          <span aria-hidden="true">${state.sortOrder === 'desc' ? '↓' : '↑'}</span>
          <span class="sort-label-text">${state.sortOrder === 'desc' ? '最新' : '最早'}</span>
        </button>
      </div>
      <div class="filter-tabs" id="moodFilterTabs">
        <button type="button" class="filter-tab ${!state.moodFilter && !state.collection ? 'active' : ''}" data-mood="">全部</button>
        <button type="button" class="filter-tab ${state.collection === 'favorite' ? 'active' : ''}" data-collection="favorite">★ 收藏</button>
        <button type="button" class="filter-tab ${state.collection === 'today' ? 'active' : ''}" data-collection="today">那年今日</button>
        ${MOODS.map((m) => `
          <button type="button" class="filter-tab ${state.moodFilter === m.emoji ? 'active' : ''}" data-mood="${escapeHtml(m.emoji)}" title="${escapeHtml(m.label)}">
            ${escapeHtml(m.emoji)} ${escapeHtml(m.label)}
          </button>
        `).join('')}
      </div>
      <div id="activeFiltersBar"></div>
    </section>

    <section class="diary-list" id="diaryListContainer"></section>
  `;

  document.getElementById('moreFilters').onclick = async () => {
    if (await pickFilters(showDialog,state,currentRows())) { listPosition = null; stopTimeline(); render(); }
  };
  const searchInput = document.getElementById('searchInput');
  const searchClearBtn = document.getElementById('searchClearBtn');
  searchInput.addEventListener('input', (e) => {
    state.searchQuery = e.target.value;
    searchClearBtn.hidden = !state.searchQuery;
    clearTimeout(searchTimer);
    matched.clear();
    querySeq++;
    searchTimer = setTimeout(searchText, 200);
  });
  searchClearBtn.addEventListener('click', () => {
    state.searchQuery = '';
    querySeq++;
    searchInput.value = '';
    searchClearBtn.hidden = true;
    searchInput.focus();
    updateDiaryListDOM();
  });

  document.getElementById('sortToggleBtn').addEventListener('click', async () => {
    state.sortOrder = state.sortOrder === 'desc' ? 'asc' : 'desc';
    setMeta('sortOrder', state.sortOrder).catch(() => {});
    document.getElementById('sortToggleBtn').innerHTML = `
      <span aria-hidden="true">${state.sortOrder === 'desc' ? '↓' : '↑'}</span>
      <span class="sort-label-text">${state.sortOrder === 'desc' ? '最新' : '最早'}</span>
    `;
    updateDiaryListDOM();
  });

  document.getElementById('moodFilterTabs').addEventListener('click', (e) => {
    const tab = e.target.closest('.filter-tab');
    if (!tab) return;
    state.collection = tab.dataset.collection || '';
    state.moodFilter = tab.dataset.mood || '';
    document.querySelectorAll('#moodFilterTabs .filter-tab').forEach((el) => {
      el.classList.toggle('active', el === tab);
    });
    updateDiaryListDOM();
  });

  updateDiaryListDOM(false, filtered);
}

function updateActiveFiltersBar() {
  const bar = document.getElementById('activeFiltersBar');
  if (!bar) return;
  const note = [filterNote(state.filters),state.tagFilter && '#'+state.tagFilter].filter(Boolean).join(' · ');
  if (!note) {
    bar.innerHTML = '';
    return;
  }
  bar.innerHTML = `
    <div class="active-filters-bar">
      <span>当前筛选：</span>
      <span class="active-filter-chip">
        ${escapeHtml(note)}
        <button type="button" id="clearTagFilterBtn" aria-label="清除组合筛选">×</button>
      </span>
    </div>
  `;
  document.getElementById('clearTagFilterBtn')?.addEventListener('click', () => {
    const combined = !!filterNote(state.filters);
    state.tagFilter = '';
    state.filters = {};
    if (combined) {
      state.moodFilter = state.collection = '';
      render();
    } else updateDiaryListDOM();
  });
}

function updateDiaryListDOM(syncPreview = true, filtered = getFilteredDiaries()) {
  const listEl = document.getElementById('diaryListContainer');
  if (!listEl) return;

  stopTimeline();
  if (syncPreview) listPosition = null;
  updateActiveFiltersBar();
  if (syncPreview) {
    timelinePage.scrollTop = 0;
    if (state.currentView !== 'editor') state.activeDiaryId = null;
  }

  if (filtered.length === 0) {
    if (syncPreview) showSelectedEntry(filtered);
    if (currentRows().length === 0) {
      listEl.innerHTML = `
        <div class="empty-sheet">
          <svg class="empty-doodle" viewBox="0 0 120 120" fill="none" aria-hidden="true">
            <rect x="24" y="20" width="72" height="82" rx="12" fill="#fff1f5" stroke="#e9648a" stroke-width="2.5" stroke-dasharray="6 4"/>
            <line x1="38" y1="44" x2="82" y2="44" stroke="#f0b6c7" stroke-width="2.5" stroke-linecap="round"/>
            <line x1="38" y1="58" x2="74" y2="58" stroke="#f0b6c7" stroke-width="2.5" stroke-linecap="round"/>
            <line x1="38" y1="72" x2="64" y2="72" stroke="#f0b6c7" stroke-width="2.5" stroke-linecap="round"/>
            <path d="M76 70 L94 52 L102 60 L84 78 L73 81 Z" fill="#fff1cc" stroke="#d49f47" stroke-width="2" stroke-linejoin="round"/>
            <circle cx="32" cy="30" r="3.5" fill="#e9648a"/>
            <circle cx="88" cy="90" r="3" fill="#ffd1dc"/>
          </svg>
          <h2>翻开手账的第一页</h2>
          <p>无需先选文件，现在就能记下今天的温度、照片与声音，内容只留在你的设备本地。</p>
          <div class="empty-actions">
            <button type="button" class="btn btn-strawberry btn-lg" id="emptyWriteBtn">✎ 写下第一篇</button>
            <button type="button" class="btn btn-secondary" id="emptyImportBtn">导入旧备份</button>
          </div>
        </div>
      `;
      document.getElementById('emptyWriteBtn')?.addEventListener('click', () => startNewDiary());
      document.getElementById('emptyImportBtn')?.addEventListener('click', () => {
        document.getElementById('importInput').click();
      });
    } else {
      listEl.innerHTML = `
        <div class="empty-sheet">
          <h2>没有找到匹配的日记</h2>
          <p>试试换个关键词，或者清空当前的心情与标签筛选。</p>
          <div class="empty-actions">
            <button type="button" class="btn btn-paper" id="resetFiltersBtn">重置筛选</button>
          </div>
        </div>
      `;
      document.getElementById('resetFiltersBtn')?.addEventListener('click', () => {
        state.searchQuery = '';
        state.collection = '';
        state.moodFilter = '';
        state.tagFilter = '';
        state.filters = {};
        render();
      });
    }
    return;
  }

  const active = filtered.findIndex(d => d.id === state.activeDiaryId);
  const saved = listPosition ? filtered.findIndex(d => d.id === listPosition.id) : -1;
  const start = saved >= 0 ? saved : active;
  timeline = mountTimeline(listEl, filtered, start, fillTimelinePage, node => {
    node.querySelectorAll('[data-thumb-id]').forEach(img => thumbObserver?.unobserve(img.parentElement));
  });
  if (start >= 0 && !syncPreview) {
    const card = listEl.querySelector(`[data-diary-id="${CSS.escape(filtered[start].id)}"]`);
    if (card && saved >= 0) {
      const top = spread.matches ? timelinePage.getBoundingClientRect().top : 0;
      const delta = card.getBoundingClientRect().top - top - listPosition.offset;
      if (spread.matches) timelinePage.scrollTop += delta;
      else window.scrollBy({ top: delta, behavior: 'instant' });
    } else if (card && start > 0 && spread.matches) {
      card.scrollIntoView({ block: 'nearest', behavior: 'instant' });
    }
  }
  listPosition = null;
  if (syncPreview) showSelectedEntry(filtered);
}

function fillTimelinePage(page, batch) {
  // 按年月分组渲染手账时间线
  const groups = [];
  const groupMap = new Map();
  batch.forEach((diary) => {
    const parts = getDateParts(diaryTime(diary));
    if (diary.pinned) {
      parts.yearMonthKey = 'pinned';
      parts.yearMonthLabel = '置顶日记';
    }
    if (!groupMap.has(parts.yearMonthKey)) {
      const group = { key: parts.yearMonthKey, label: parts.yearMonthLabel, items: [] };
      groupMap.set(parts.yearMonthKey, group);
      groups.push(group);
    }
    groupMap.get(parts.yearMonthKey).items.push({ diary, parts });
  });

  page.innerHTML = groups.map((group) => `
    <div class="month-group" data-month="${group.key}">
      <div class="month-heading">
        <span class="month-label">${escapeHtml(group.label)}</span>
        <span class="month-rule"></span>
        <span class="month-count">${group.items.length} 篇</span>
      </div>
      <div class="timeline-entries">
        ${group.items.map(({ diary, parts }) => {
          const mood = getMoodByEmoji(diary.mood);
          const weather = getWeatherByEmoji(diary.weather);
          const preview = state.searchQuery ? matched.get(diary.id) || diary.preview : diary.preview;
          const media = diary.media || [];
          const shownMedia = media.slice(0, 4);
          const extraCount = media.length - shownMedia.length;
          const timeText = formatTime(diaryTime(diary));

          return `
            <div class="entry-row">
              <div class="date-stamp" aria-hidden="true">
                <div class="stamp-day">${escapeHtml(parts.day)}</div>
                <div class="stamp-weekday">${escapeHtml(parts.weekday)}</div>
                ${timeText ? `<div class="stamp-time">${escapeHtml(timeText)}</div>` : ''}
                ${mood || weather ? `
                  <div class="stamp-emojis">
                    ${mood ? `<span title="${escapeHtml(mood.label)}">${escapeHtml(mood.emoji)}</span>` : ''}
                    ${weather ? `<span title="${escapeHtml(weather.label)}">${escapeHtml(weather.emoji)}</span>` : ''}
                  </div>
                ` : ''}
              </div>

              <article class="diary-card" data-diary-id="${escapeHtml(diary.id)}" tabindex="0" role="button"
                  ${spread.matches && diary.id === state.activeDiaryId ? 'aria-current="true"' : ''}>
                <div class="mobile-meta-line">
                  <span class="mobile-date-text">${escapeHtml(parts.day)}日 ${escapeHtml(parts.weekday)} ${escapeHtml(timeText)}</span>
                  <span>
                    ${mood ? `<span title="${escapeHtml(mood.label)}">${escapeHtml(mood.emoji)}</span>` : ''}
                    ${weather ? `<span title="${escapeHtml(weather.label)}">${escapeHtml(weather.emoji)}</span>` : ''}
                  </span>
                </div>
                <h3 class="diary-title">${diary.favorite ? '<span class="fav-star" aria-label="收藏">★ </span>' : ''}${escapeHtml(diary.title || '无标题日记')}</h3>
                <p class="diary-preview">${snippet(preview || '这一天还没有写下文字…',state.searchQuery)}</p>
                ${shownMedia.length > 0 ? `
                  <div class="polaroid-strip">
                    ${shownMedia.map((m, idx) => `
                      <div class="polaroid-thumb" data-preview-diary="${escapeHtml(diary.id)}" data-preview-index="${idx}" title="${escapeHtml(m.name || '点击预览')}">
                        <div class="polaroid-frame">
                          ${m.type === 'audio' ? '<span class="thumb-video-placeholder">🎙️</span>' : m.type === 'video' ? `
                            <img data-thumb-id="${escapeHtml(m.id)}" alt="${escapeHtml(m.name || '视频缩略图')}" hidden>
                            <span class="thumb-video-placeholder" data-fallback-id="${escapeHtml(m.id)}">🎬</span>
                            <span class="video-badge">
                              <span>▶</span>
                              <span>${escapeHtml(m.duration ? formatDuration(m.duration) : '视频')}</span>
                            </span>
                          ` : `
                            <img data-thumb-id="${escapeHtml(m.id)}" alt="${escapeHtml(m.name || '日记照片')}" loading="lazy">
                          `}
                        </div>
                      </div>
                    `).join('')}
                    ${extraCount > 0 ? `<div class="polaroid-more">+${extraCount}</div>` : ''}
                  </div>
                ` : ''}
                ${diary.tags && diary.tags.length > 0 ? `
                  <div class="diary-tags">
                    ${diary.tags.map((tag) => `<button type="button" class="tag" data-filter-tag="${escapeHtml(tag)}">#${escapeHtml(tag)}</button>`).join('')}
                  </div>
                ` : ''}
              </article>
            </div>
          `;
        }).join('')}
      </div>
    </div>
  `).join('');

  // 卡片点击 & 标签筛选 & 缩略图灯箱
  page.querySelectorAll('.diary-card').forEach((card) => {
    const id = card.dataset.diaryId;
    card.addEventListener('click', (e) => {
      const tagBtn = e.target.closest('[data-filter-tag]');
      if (tagBtn) {
        e.stopPropagation();
        state.tagFilter = tagBtn.dataset.filterTag;
        updateDiaryListDOM();
        return;
      }
      const thumb = e.target.closest('[data-preview-diary]');
      if (thumb) {
        e.stopPropagation();
        const dId = thumb.dataset.previewDiary;
        const idx = Number(thumb.dataset.previewIndex) || 0;
        const d = state.diaries.find((item) => item.id === dId);
        if (d) openLightbox(d.media || [], idx);
        return;
      }
      openDiaryView(id);
    });
    card.addEventListener('keydown', (e) => {
      if (e.target === card && (e.key === 'Enter' || e.key === ' ')) {
        e.preventDefault();
        openDiaryView(id);
      }
    });
  });

  hydrateThumbnails(page);
}

function hydrateThumbnails(rootEl) {
  const lazy = rootEl.classList.contains('timeline-chunk') && 'IntersectionObserver' in window;
  if (lazy && !thumbObserver) {
    thumbObserver = new IntersectionObserver(entries => {
      for (const { target, isIntersecting } of entries) {
        if (!isIntersecting || !target.isConnected) continue;
        thumbObserver.unobserve(target);
        loadThumbnail(target.querySelector('img[data-thumb-id]'));
      }
    }, { rootMargin: '200px' });
  }
  for (const img of rootEl.querySelectorAll('img[data-thumb-id]:not([data-observed])')) {
    img.dataset.observed = 'true';
    if (lazy) thumbObserver.observe(img.parentElement);
    else loadThumbnail(img);
  }
}

async function loadThumbnail(img) {
  const id = img.dataset.thumbId;
  try {
    const url = await getMediaObjectUrl(id, {
      thumb: true, record: state.editorPendingRecords.get(id),
      read: img.closest('[data-media-card]') ? state.readOriginal : null
    });
    if (!url || !img.isConnected) return;
    img.src = url;
    img.hidden = false;
    const fallback = img.parentElement.querySelector('[data-fallback-id]');
    if (fallback) fallback.hidden = true;
  } catch { /* 保留占位图 */ }
}

// -------------------- 编辑器视图 --------------------
function pendingMediaNote(diary) {
  const count = diary?.pendingMedia?.length || 0;
  return count ? `<p class="backup-note">还有 ${count} 个附件待恢复。请在「备份」中合并对应的完整备份。</p>` : '';
}

function renderEditorView(container) {
  const isEdit = Boolean(state.activeDiaryId);
  const draft = state.editorDraft;
  state.readOriginal = captureMedia(state.editorOriginal?.media);

  container.innerHTML = `
    <section class="panel-card ${draft.quick ? 'quick-page' : ''}" id="editorPage">
      <div class="panel-topbar">
        <h2>${isEdit ? '✏️ 编辑日记' : draft.quick ? '⚡ 随手记' : '✨ 写新日记'}</h2>
        <div class="panel-actions">
          <button type="button" class="btn btn-soft btn-sm" id="editorCancelBtn">← 返回</button>
          <button type="button" class="btn btn-primary btn-sm" id="editorSaveTopBtn">💾 保存日记</button>
        </div>
      </div>

      <div id="continueToday" hidden></div>
      <div id="quickBar"><small>${escapeHtml(diaryTime(draft).replace('T',' '))}</small>
        <button class="text-action" id="expandQuick">展开完整编辑器 →</button></div>
      <div id="writingTools" class="writing-tools"></div>
      <button type="button" class="btn btn-primary btn-sm" id="mobileSave">保存</button>
      <p class="draft-status" role="status" id="draftStatus">停笔后自动保存草稿</p>
      <div id="draftRescue" hidden>
        <button id="retryDraft">重试保存草稿</button>
        <button id="copyDraft">复制当前正文</button>
        <button id="copyEntry">另存为新日记</button>
      </div>
      <div class="form-grid-2">
        <div class="form-group">
          <label for="diaryTitle">📌 标题</label>
          <input type="text" class="form-input" id="diaryTitle" placeholder="标题（选填）" value="${escapeHtml(draft.title)}">
        </div>
        <div class="form-group">
          <label for="diaryDate">🗓️ 归属日期与时间</label><button type="button" id="fixLocalDate" class="text-action" hidden>固定当前日期</button>
          <input type="datetime-local" class="form-input" id="diaryDate" value="${escapeHtml(toLocalDateTimeInput(draft.date))}">
        </div>
      </div>

      <div class="form-group writing-content">
        <div class="form-label-row content-tools">
          <label for="diaryContent">📝 内容</label>
          <span class="char-counter" id="charCounter"></span>
          <button id="writerTemplate" class="text-action" type="button" aria-haspopup="dialog">模板</button>
          <button id="writerEmoji" class="text-action" type="button" aria-haspopup="dialog">😊 表情</button>
          <button id="showPrompt" class="text-action" type="button" hidden>灵感</button>
          <button id="lookUp" class="text-action" type="button">翻查旧文</button>
        </div>
        <div class="writing-prompt" id="writingPrompt" hidden>
          <span id="promptText" aria-live="polite"></span>
          <div>
            <button id="nextPrompt" class="text-action" type="button">换一个</button>
            <button id="usePrompt" class="text-action" type="button">写下来</button>
            <button id="hidePrompt" class="text-action" type="button" aria-label="收起回忆提示">×</button>
          </div>
        </div>
        <button id="clearStarter" class="text-action" type="button" hidden>本篇改用空白页</button>
        <div id="editTools"></div>
        <textarea class="form-input" id="diaryContent" placeholder="${draft.quick?'记下此刻的一句话…':'今天发生了什么有趣的事情呢？'}"></textarea>
        <label class="studio-check" id="promptPreference"><input type="checkbox" id="autoPrompt"> 新页自动显示灵感提示</label>
      </div>

      <div class="form-group">
        <label>💭 心情</label>
        <div class="emoji-grid" id="moodSelector">
          ${MOODS.map((m) => `
            <button type="button" class="emoji-option ${draft.mood === m.emoji ? 'selected' : ''}" data-emoji="${escapeHtml(m.emoji)}">
              <span class="em">${escapeHtml(m.emoji)}</span>
              <span class="lbl">${escapeHtml(m.label)}</span>
            </button>
          `).join('')}
        </div>
      </div>

      <div class="form-group">
        <label>🌤️ 天气</label>
        <div class="emoji-grid" id="weatherSelector">
          ${WEATHER_OPTIONS.map((w) => `
            <button type="button" class="emoji-option ${draft.weather === w.emoji ? 'selected' : ''}" data-emoji="${escapeHtml(w.emoji)}">
              <span class="em">${escapeHtml(w.emoji)}</span>
              <span class="lbl">${escapeHtml(w.label)}</span>
            </button>
          `).join('')}
        </div>
      </div>

      <div class="form-group">
        <label for="tagInputInline">🏷️ 标签</label>
        <div class="tag-editor" id="tagEditor">
          <span id="tagPillsContainer"></span>
          <input type="text" id="tagInputInline" class="tag-input-inline" placeholder="输入标签按回车或逗号添加…">
        </div>
      </div>

      <div class="form-group">
        <div class="form-label-row">
          <label>📷 照片与影音</label>
          <button id="recordVoice" class="text-action" type="button">🎙️ 录音</button>
          <label class="toggle-chip" title="关闭则直接原画保存，随时可单独点视频「压缩」">
            <input type="checkbox" id="autoCompressToggle" ${state.autoCompressVideo ? 'checked' : ''}>
            <span>大视频自动压缩（≥15MB，保留音轨）</span>
          </label>
        </div>

        ${pendingMediaNote(state.editorOriginal)}
        <!-- 独立的 file input：永不被进度条销毁，每次选择后立即清空 value -->
        <input type="file" id="mediaFileInput" accept="image/*,video/*,audio/*" multiple hidden>

        <div class="file-upload-area" id="uploadDropzone" role="button" tabindex="0">
          <div class="icon">📸</div>
          <p class="upload-title">添加照片、视频或录音</p>
          <p class="upload-hint">可多选、拖放或粘贴截图 · 默认保留原件</p>
        </div>

        <!-- 独立上传队列容器 -->
        <div class="upload-queue" id="uploadQueueContainer"></div>

        <!-- 已添加媒体网格 -->
        <div class="uploaded-files" id="uploadedFilesContainer"></div>
      </div>

      <div class="form-actions">
        <button type="button" class="btn btn-soft" id="editorCancelBottomBtn">取消</button>
        <button type="button" class="btn btn-primary btn-lg" id="editorSaveBtn">💾 保存这篇日记</button>
      </div>
    </section>
  `;

  // 绑定表单输入
  const titleEl = document.getElementById('diaryTitle');
  const dateEl = document.getElementById('diaryDate');
  const contentEl = document.getElementById('diaryContent');
  contentEl.value = draft.content;
  const moodChanged = attachWriting({draft, books:books(), show:showDialog, workspace:()=>state.workspace,
    entries:()=>currentRows().sort(compareDiaryDates), getDiary,
    saveWorkspace:updateWriting, changed:drafts.changed, save:saveCurrentDiary, alert:showToast });

  titleEl.addEventListener('input', () => {
    draft.title = titleEl.value;
    drafts.changed();
  });

  dateEl.addEventListener('change', () => {
    const parsed = new Date(dateEl.value);
    if (!Number.isNaN(parsed.getTime())) {
      draft.date = parsed.toISOString();
      drafts.changed();
    }
  });

  contentEl.addEventListener('input', () => {
    draft.content = contentEl.value;
    drafts.changed();
  });

  attachEditTools(contentEl,draft,drafts);
  offerContinuation({entries:currentRows(),draft,state,notify:showToast,open:(id,row)=>{
    cleanupEditorTempMedia();
    openDiaryEditor(id,row);
  }});
  if (draft.quick && 'IntersectionObserver' in window) {
    const save = document.getElementById('mobileSave');
    const observer = new IntersectionObserver(([entry])=>{
      if (!save.isConnected) { observer.disconnect(); return; }
      save.hidden = draft.quick && entry.isIntersecting;
    });
    observer.observe(document.getElementById('editorSaveTopBtn'));
  }
  document.getElementById('expandQuick').onclick = () => {
    draft.quick = false;
    document.getElementById('mobileSave').hidden = false;
    document.getElementById('editorPage').classList.remove('quick-page');
    container.querySelector('h2').textContent = '✨ 写新日记';
    if (state.editorDirty) drafts.changed();
    contentEl.focus();
    contentEl.scrollIntoView({block:'center'});
  };
  document.getElementById('recordVoice').onclick = async () => {
    if (state.queueProcessing || state.compressingMediaId) return showToast('请等附件处理完成再开始录音');
    const file = await recordVoice(showDialog,showToast);
    if (file && contentEl.isConnected) enqueueMediaFiles([file]);
  };
  document.getElementById('retryDraft').onclick = drafts.flush;
  document.getElementById('copyEntry').onclick = () => saveCurrentDiary(true);
  document.getElementById('copyDraft').onclick = async () => {
    try {
      await navigator.clipboard.writeText(contentEl.value);
      showToast('正文已复制，请粘贴到安全的地方');
    } catch {
      contentEl.focus();
      contentEl.select();
      showToast('已全选正文，请手动复制','warning');
    }
  };

  // 心情/天气（再次点击可取消选中）
  document.getElementById('moodSelector').addEventListener('click', (e) => {
    const btn = e.target.closest('.emoji-option');
    if (!btn) return;
    const emoji = btn.dataset.emoji;
    draft.mood = draft.mood === emoji ? '' : emoji;
    moodChanged();
    drafts.changed();
    document.querySelectorAll('#moodSelector .emoji-option').forEach((el) => {
      el.classList.toggle('selected', el.dataset.emoji === draft.mood);
    });
  });

  document.getElementById('weatherSelector').addEventListener('click', (e) => {
    const btn = e.target.closest('.emoji-option');
    if (!btn) return;
    const emoji = btn.dataset.emoji;
    draft.weather = draft.weather === emoji ? '' : emoji;
    drafts.changed();
    document.querySelectorAll('#weatherSelector .emoji-option').forEach((el) => {
      el.classList.toggle('selected', el.dataset.emoji === draft.weather);
    });
  });

  // 标签输入
  const tagInput = document.getElementById('tagInputInline');
  const addTagsFromText = (raw) => {
    const parts = raw.split(/[,，]/).map((s) => s.trim()).filter(Boolean);
    let added = false;
    parts.forEach((tag) => {
      if (!draft.tags.includes(tag)) {
        draft.tags.push(tag);
        added = true;
      }
    });
    if (added) {
      drafts.changed();
      renderEditorTags();
    }
  };

  tagInput.addEventListener('input', drafts.changed);
  tagInput.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' || e.key === ',' || e.key === '，') {
      e.preventDefault();
      if (tagInput.value.trim()) {
        addTagsFromText(tagInput.value);
        tagInput.value = '';
      }
    } else if (e.key === 'Backspace' && tagInput.value === '' && draft.tags.length > 0) {
      draft.tags.pop();
      drafts.changed();
      renderEditorTags();
    }
  });
  tagInput.addEventListener('blur', () => {
    if (tagInput.value.trim()) {
      addTagsFromText(tagInput.value);
      tagInput.value = '';
    }
  });
  document.getElementById('tagEditor').addEventListener('click', (e) => {
    if (e.target.id === 'tagEditor') tagInput.focus();
  });

  renderEditorTags();

  // 自动压缩开关
  document.getElementById('autoCompressToggle').addEventListener('change', async (e) => {
    state.autoCompressVideo = e.target.checked;
    await setMeta('autoCompressVideo', state.autoCompressVideo).catch(() => {});
    showToast(
      state.autoCompressVideo ? '已开启大视频自动压缩（保留音轨）' : '已切换为默认保存原视频',
      'info',
      2200
    );
  });

  // 独立 fileInput 与拖拽上传
  const fileInput = document.getElementById('mediaFileInput');
  const dropzone = document.getElementById('uploadDropzone');

  dropzone.addEventListener('click', () => fileInput.click());
  dropzone.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      fileInput.click();
    }
  });

  dropzone.addEventListener('dragover', (e) => {
    e.preventDefault();
    dropzone.classList.add('drag-over');
  });
  dropzone.addEventListener('dragleave', () => dropzone.classList.remove('drag-over'));
  dropzone.addEventListener('drop', (e) => {
    e.preventDefault();
    dropzone.classList.remove('drag-over');
    const files = Array.from(e.dataTransfer?.files || []);
    if (files.length > 0) enqueueMediaFiles(files);
  });

  fileInput.addEventListener('change', (e) => {
    const files = Array.from(e.target.files || []);
    // 关键修复：立刻清空 value，保证同一个文件可以再次选择
    e.target.value = '';
    if (files.length > 0) enqueueMediaFiles(files);
  });

  // 取消与保存
  document.getElementById('editorCancelBtn').addEventListener('click', navigateHome);
  document.getElementById('editorCancelBottomBtn').addEventListener('click', navigateHome);
  document.getElementById('editorSaveTopBtn').addEventListener('click', saveCurrentDiary);
  document.getElementById('editorSaveBtn').addEventListener('click', saveCurrentDiary);

  renderUploadQueue();
  renderEditorMedia();
}

function renderEditorTags() {
  const container = document.getElementById('tagPillsContainer');
  if (!container || !state.editorDraft) return;
  container.style.display = 'contents';
  container.innerHTML = state.editorDraft.tags.map((tag, idx) => `
    <span class="tag-pill">
      #${escapeHtml(tag)}
      <button type="button" data-remove-tag="${idx}" aria-label="删除标签 ${escapeHtml(tag)}">×</button>
    </span>
  `).join('');

  container.querySelectorAll('[data-remove-tag]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const idx = Number(btn.dataset.removeTag);
      state.editorDraft.tags.splice(idx, 1);
      drafts.changed();
      renderEditorTags();
    });
  });
}

// ==================== 保存日记与跨页冲突处理 ====================
async function saveCurrentDiary(asCopy = false) {
  asCopy = asCopy === true;
  if (state.saving) return;
  if (state.queueProcessing || state.compressingMediaId) {
    showToast('请等附件处理完成再保存', 'warning');
    return;
  }

  const timeInput = document.getElementById('diaryDate');
  if (!timeInput.value || !timeInput.validity.valid) {
    showToast('请填写有效的归属日期和时间','warning');
    timeInput.focus();
    return;
  }
  const tagInput = document.getElementById('tagInputInline');
  if (tagInput && tagInput.value.trim()) {
    tagInput.value.split(/[,，]/).map((s) => s.trim()).filter(Boolean).forEach((t) => {
      if (!state.editorDraft.tags.includes(t)) state.editorDraft.tags.push(t);
    });
    tagInput.value = '';
  }

  const draft = state.editorDraft;
  const now = new Date().toISOString();
  const existing = asCopy ? null : state.editorOriginal;

  const diaryRecord = {
    id: existing ? existing.id : generateId('diary'),
    title: draft.title.trim(),
    content: draft.content.trim(),
    mood: draft.mood,
    weather: draft.weather,
    tags: [...draft.tags],
    date: draft.date || now,
    ...(draft.localDate ? {localDate:draft.localDate} : {}),
    ...(bookId(draft)!=='main' ? {bookId:draft.bookId} : {}),
    createdAt: existing ? (existing.createdAt || existing.date) : now,
    updatedAt: now,
    ...(existing?.copiedFrom ? { copiedFrom: existing.copiedFrom } : {}),
    ...(existing?.favorite ? { favorite: true } : {}),
    ...(existing?.pinned ? { pinned: true } : {}),
    ...(state.editorOriginal?.excludeMemory || draft.excludeMemory ? {excludeMemory:true} : {}),
    ...(state.editorOriginal?.pendingMedia ? {pendingMedia:state.editorOriginal.pendingMedia} : {}),
    media: state.editorMedia.map((m) => ({
      id: m.id,
      type: m.type,
      name: m.name,
      size: m.size,
      mimeType: m.mimeType,
      ...(m.caption ? {caption:m.caption} : {}),
      duration: m.duration || null
    }))
  };

  if (!diaryRecord.title && !diaryRecord.content && diaryRecord.media.length === 0) {
    showToast('写点标题、内容或传张照片再保存吧～', 'warning');
    return;
  }

  state.saving = true;
  let failed = false, saveCopy = false;
  document.getElementById('app').inert = true;
  try {
    // 快速插入表情并立即保存时，让偏好写入先结束。其失败不影响正文保存。
    await writingSave?.catch(() => {});
    let records = [...state.editorPendingRecords.values()];
    if (asCopy && state.editorOriginal) {
      const copy = await independentAttachments(diaryRecord.media,state.editorPendingRecords,state.readOriginal);
      diaryRecord.media = copy.media;
      records = copy.records;
    }
    const result = await changeDiary({
      draft: await drafts.settle(), expected: existing, diary: diaryRecord, records
    });
    result.removed.forEach(revokeMediaObjectUrl);
    await acceptChange(result);
    cleanupEditorTempMedia();
    calendarMonth = null;
    switchBook(bookId(diaryRecord));
    revealDiary(diaryRecord.id);
    state.activeDiaryId = spread.matches ? diaryRecord.id : null;
    state.currentView = 'list';

    showToast(existing ? '日记已更新 ✨' : '日记已保存 🌸', 'success');
    render();
    timelinePage.querySelector('.diary-card[aria-current]')?.scrollIntoView({ block: 'nearest' });
    window.scrollTo({ top: 0, behavior: 'smooth' });
    afterChange();
  } catch (err) {
    let saved = err.current;
    // 两个标签页几乎同时提交时，变化可能发生在初次读取和写事务之间。
    if (err.code==='REVISION_CHANGED' && existing) {
      const latest=await getDiary(existing.id).catch(()=>existing);
      if (JSON.stringify(latest)!==JSON.stringify(existing)) saved=latest;
    }
    if (existing && (err.code==='DIARY_CONFLICT' || saved!==undefined)) {
      const {action,merged} = await resolveConflict(showDialog,diaryRecord,saved);
      if (action==='copy') {
        saveCopy = true;
      } else if (action==='merge') {
        const ids = new Set(state.editorMedia.map(m=>m.id));
        const available = new Set(saved.media.map(m=>m.id));
        const missing = state.editorMedia.filter(m=>!available.has(m.id) && !state.editorPendingRecords.has(m.id));
        if (missing.length) {
          try {
            const copy=await independentAttachments(missing,state.editorPendingRecords,state.readOriginal);
            copy.records.forEach((record,i)=>{
              state.editorPendingRecords.set(record.id,record);
              Object.assign(missing[i],{id:record.id,isNew:true});
            });
          } catch (error) { showToast(error.message,'warning'); return; }
        }
        state.editorOriginal = saved;
        state.readOriginal = captureMedia(saved.media);
        for (const m of saved.media) if (!ids.has(m.id)) state.editorMedia.push({...m,isNew:false});
        draft.tags = [...new Set([...draft.tags,...saved.tags])];
        const text = document.getElementById('diaryContent');
        text.dispatchEvent(new Event('beforeinput'));
        text.value = merged;
        text.dispatchEvent(new Event('input',{bubbles:true}));
        renderEditorTags();
        renderEditorMedia();
        showToast('已载入合并稿，请检查后保存');
      }
    } else {
      console.error('保存日记失败:', err);
      failed = true;
      showToast(`保存失败：${errorText(err)}`, 'error', 4500);
    }
  } finally {
    document.getElementById('app').inert = false;
    state.saving = false;
    if (state.editorDirty && !saveCopy) drafts.changed();
    if (failed) document.getElementById('draftRescue').hidden = false;
  }
  if (saveCopy && state.editorDraft===draft) await saveCurrentDiary(true);
}

// -------------------- 详情视图 --------------------
function renderDetailView(container, diary) {
  const mood = getMoodByEmoji(diary.mood);
  const weather = getWeatherByEmoji(diary.weather);
  const parts = getDateParts(diaryTime(diary));
  const images = (diary.media || []).filter((m) => m.type === 'image');
  const audio = (diary.media || []).filter(m=>m.type==='audio');
  const videos = (diary.media || []).filter((m) => m.type === 'video');

  container.innerHTML = `
    <article class="panel-card detail-panel">
      <div class="panel-topbar">
        <button type="button" class="btn btn-paper btn-sm" id="detailBackBtn">← 返回</button>
        <div class="panel-actions">
          <button type="button" id="historyBtn" class="btn btn-paper btn-sm">历史${diary.history?.length ? ' ' + diary.history.length : ''}</button>
          <button type="button" id="favoriteBtn" class="btn btn-paper btn-sm" aria-pressed="${!!diary.favorite}">${diary.favorite ? '★ 已收藏' : '☆ 收藏'}</button>
          <button type="button" id="pinBtn" class="btn btn-paper btn-sm" aria-pressed="${!!diary.pinned}">${diary.pinned ? '取消置顶' : '置顶'}</button>
          <button type="button" class="btn btn-secondary btn-sm" id="detailEditBtn">✎ 编辑</button>
          <button type="button" class="btn btn-danger btn-sm" id="detailDeleteBtn">删除</button>
        </div>
      </div>

      <div class="detail-header-block">
        <div class="detail-date-stamp">
          <div class="stamp-day">${escapeHtml(parts.day)}</div>
          <div class="stamp-weekday">${escapeHtml(parts.yearMonthLabel)}</div>
          <div class="stamp-time">${escapeHtml(parts.weekday)} ${escapeHtml(formatTime(diaryTime(diary)))}</div>
        </div>
        <div class="detail-title-group">
          <h1 class="view-title">${escapeHtml(diary.title || '无标题日记')}</h1>
          <div class="view-meta">
            ${mood ? `<span class="meta-pill">${escapeHtml(mood.emoji)} ${escapeHtml(mood.label)}</span>` : ''}
            ${weather ? `<span class="meta-pill">${escapeHtml(weather.emoji)} ${escapeHtml(weather.label)}</span>` : ''}
          </div>
        </div>
      </div>

      <div class="entry-time">归属 ${escapeHtml(diaryTime(diary).replace('T',' '))} · 保存于 ${escapeHtml(toLocalDateTimeInput(diary.updatedAt ?? diary.createdAt ?? diary.date).replace('T',' '))}</div>
      <div class="reading-line"><span id="readingNote"></span>
        <button id="memoryOptOut" type="button" class="text-action" aria-pressed="${!!diary.excludeMemory}">${diary.excludeMemory?'允许加入回忆':'不在回忆中出现'}</button></div>
      <progress id="readProgress" max="1" hidden aria-label="阅读进度"></progress>
      <div class="view-content">${escapeHtml(diary.content || '这一天还没有写下文字…')}</div>

      ${pendingMediaNote(diary)}
      <div class="entry-media">
      ${images.length > 0 ? `
        <div class="view-media-grid" id="detailImagesGrid">
          ${images.map((m) => `
            <div class="view-media-item" data-detail-media-id="${escapeHtml(m.id)}">
              <img data-full-img-id="${escapeHtml(m.id)}" alt="${escapeHtml(m.caption || m.name || '照片')}" loading="lazy">
              ${m.caption ? `<div class="photo-caption">${escapeHtml(m.caption)}</div>` : ''}
            </div>
          `).join('')}
        </div>
      ` : ''}

      ${audio.map(m=>`<div class="voice-note"><span>🎙️ ${escapeHtml(m.name)}</span>
        <audio controls preload="metadata" data-full-video-id="${escapeHtml(m.id)}"></audio></div>`).join('')}
      ${videos.length > 0 ? `
        <div class="view-media-grid" id="detailVideosGrid">
          ${videos.map((m) => `
            <div class="view-media-item">
              <video data-full-video-id="${escapeHtml(m.id)}" controls playsinline preload="metadata"></video>
              <div class="view-media-footer">
                <span>${escapeHtml(m.name || '视频')}</span>
                <span>${escapeHtml(formatFileSize(m.size))}${m.duration ? ` · ${escapeHtml(formatDuration(m.duration))}` : ''}</span>
              </div>
            </div>
          `).join('')}
        </div>
      ` : ''}

      </div>

      ${diary.tags && diary.tags.length > 0 ? `
        <div class="diary-tags">
          ${diary.tags.map((tag) => `<button type="button" class="tag" data-detail-tag="${escapeHtml(tag)}">#${escapeHtml(tag)}</button>`).join('')}
        </div>
      ` : ''}
    </article>
  `;

  document.getElementById('detailBackBtn').addEventListener('click', navigateHome);
  stopReading = readingProgress(container,diary,spread);
  for (const [id, flag] of [['favoriteBtn', 'favorite'], ['pinBtn', 'pinned'], ['memoryOptOut','excludeMemory']]) {
    const button = document.getElementById(id);
    button.onclick = async () => {
      button.disabled = true;
      try {
        const result = await changeDiary({ expected: diary, diary: { ...diary, [flag]: !diary[flag] } });
        await acceptChange(result);
        render();
        afterChange();
      } catch (err) { showToast(errorText(err), 'error'); }
      finally { button.disabled = false; }
    };
  }
  document.getElementById('historyBtn').onclick = async () => {
    const previous = await historyDialog(diary, showDialog);
    if (!previous || state.currentView === 'editor') return;
    if (fullDiary !== diary) return showToast('日记已更新，请重新查看历史', 'warning');
    const { title, content, tags } = previous;
    openDiaryEditor(diary.id, { ...diary, title, content, tags });
    state.editorOriginal = diary;
    drafts.changed();
    showToast('已载入历史文字，保存后生效');
  };
  document.getElementById('detailEditBtn').addEventListener('click', () => openDiaryEditor(diary.id));
  document.getElementById('detailDeleteBtn').addEventListener('click', () => deleteCurrentDiary(diary.id));

  container.querySelectorAll('[data-detail-tag]').forEach((btn) => {
    btn.addEventListener('click', () => {
      calendarMonth = null;
      state.tagFilter = btn.dataset.detailTag;
      state.currentView = 'list';
      render();
    });
  });

  container.querySelectorAll('[data-detail-media-id]').forEach((el) => {
    el.addEventListener('click', () => {
      const mId = el.dataset.detailMediaId;
      const idx = (diary.media || []).findIndex((m) => m.id === mId);
      openLightbox(diary.media || [], Math.max(0, idx));
    });
  });

  hydrateDetailMedia(container).catch(() => showToast('附件读取失败，请在「备份」中检查媒体完整性', 'warning'));
}

let detailObserver, stopReading;
function stopDetailMedia() {
  stopReading?.();
  stopReading = null;
  detailObserver?.disconnect();
  detailObserver = null;
  entryPage.querySelectorAll('[data-full-video-id]').forEach(releaseVideo);
}

function releaseVideo(video) {
  delete video.dataset.visible;
  if (!video.hasAttribute('src')) return;
  video.pause();
  if (video.currentTime) video.dataset.progress = String(video.currentTime);
  video.removeAttribute('src');
  video.load();
  revokeMediaObjectUrl(video.dataset.fullVideoId + ':full');
}

async function hydrateDetailMedia(rootEl) {
  async function load(el) {
    if (!el.isConnected || el.getAttribute('src')) return;
    const id = el.dataset.fullVideoId || el.dataset.fullImgId;
    const video = !!el.dataset.fullVideoId;
    el.dataset.visible = '1';
    const url = await getMediaObjectUrl(id);
    if (!el.isConnected || !el.dataset.visible || !url) return;
    if (video && el.dataset.progress) {
      el.onloadedmetadata = () => { el.currentTime = Number(el.dataset.progress); };
    }
    el.src = url;
  }
  const elements = rootEl.querySelectorAll('[data-full-img-id],[data-full-video-id]');
  if (!('IntersectionObserver' in window)) {
    for (const el of elements) await load(el);
    return;
  }
  detailObserver = new IntersectionObserver(entries => {
    for (const { target, isIntersecting } of entries) {
      if (!target.isConnected) continue;
      if (!isIntersecting && target.dataset.fullVideoId) releaseVideo(target);
      if (isIntersecting) load(target).catch(() => showToast('附件读取失败，请检查媒体完整性', 'warning'));
    }
  }, { rootMargin: '240px' });
  for (const el of elements) detailObserver.observe(el);
}

async function deleteCurrentDiary(id) {
  const target = fullDiary?.id === id ? fullDiary : null;
  if (!target) return;

  const ok = await confirmAction({
    title: '删除这篇日记',
    message: `确定要删除「${target.title || '无标题日记'}」吗？移入回收站后，可在 30 天内恢复。`,
    confirmLabel: '移入回收站',
    cancelLabel: '先留着',
    danger: true
  });
  if (!ok) return;

  try {
    const result = await changeDiary({ expected: target, diary: { ...target, deletedAt: Date.now() } });
    result.removed.forEach(revokeMediaObjectUrl);
    await acceptChange(result);
    state.activeDiaryId = null;
    state.currentView = 'list';
    showToast('已移入回收站，30 天内可恢复', 'success');
    render();
    afterChange();
  } catch (err) {
    console.error('删除失败:', err);
    showToast(`删除失败：${errorText(err)}`, 'error');
  }
}

// ==================== 灯箱预览 ====================
async function openLightbox(items, startIndex = 0) {
  if (!items || items.length === 0) return;
  state.lightboxItems = items;
  state.lightboxIndex = startIndex;
  document.getElementById('mediaModal').classList.add('active');
  await renderLightboxItem();
}

async function renderLightboxItem() {
  const content = document.getElementById('modalContent');
  const prevBtn = document.getElementById('lightboxPrev');
  const nextBtn = document.getElementById('lightboxNext');
  const caption = document.getElementById('lightboxCaption');

  const item = state.lightboxItems[state.lightboxIndex];
  if (!item) return;

  const hasMultiple = state.lightboxItems.length > 1;
  prevBtn.hidden = !hasMultiple;
  nextBtn.hidden = !hasMultiple;
  caption.textContent = `${state.lightboxIndex + 1} / ${state.lightboxItems.length} · ${item.caption || item.name || ''} (${formatFileSize(item.size)})`;
  content.innerHTML = `<div class="loading-icon" style="color:#fff;">🌸</div>`;

  const url = await getMediaObjectUrl(item.id, {
    record: state.editorPendingRecords.get(item.id),
    read: state.lightboxItems===state.editorMedia ? state.readOriginal : null
  }).catch(() => null);
  if (item !== state.lightboxItems[state.lightboxIndex]) return;
  if (!url) {
    content.innerHTML = `<p style="color:#fff;">未能加载媒体文件</p>`;
    return;
  }

  if (item.type === 'audio') {
    content.innerHTML = `<audio src="${url}" controls></audio>`;
  } else if (item.type === 'video') {
    content.innerHTML = `<video src="${url}" controls autoplay playsinline></video>`;
  } else {
    content.innerHTML = `<img src="${url}" alt="${escapeHtml(item.caption || item.name || '照片')}">`;
    zoomImage(content.querySelector('img'));
  }
}

function stepLightbox(delta) {
  const len = state.lightboxItems.length;
  if (len <= 1) return;
  state.lightboxIndex = (state.lightboxIndex + delta + len) % len;
  renderLightboxItem();
}

function closeLightbox() {
  const modal = document.getElementById('mediaModal');
  modal.classList.remove('active');
  document.getElementById('modalContent').innerHTML = '';
  state.lightboxItems = [];
}

// ==================== 备份与同步面板 ====================
function backupFileName(prefix, exportedAt) {
  const localDay = toLocalDateTimeInput(exportedAt).slice(0, 10);
  return `cute_diary_${prefix}_${localDay}.json`;
}

async function openBackupModal() {
  const modal = document.getElementById('backupModal');
  const body = document.getElementById('backupModalBody');
  modal.classList.add('active');

  const estimate = await getStorageEstimate();
  const secure = isEncrypted();
  const fsSupported = isFileSystemAccessSupported();
  const persist = !!navigator.storage?.persist;
  const persisted = await navigator.storage?.persisted?.().catch(() => false);
  const usageStr = estimate ? formatFileSize(estimate.usage) : '未知';
  const quotaStr = estimate && estimate.quota ? formatFileSize(estimate.quota) : '未知';
  const pct = estimate && estimate.quota ? Math.min(100, Math.max(1, Math.round((estimate.usage / estimate.quota) * 100))) : 0;

  body.innerHTML = `
    <div class="backup-section">
      <h3>💾 本机存储空间（IndexedDB）</h3>
      <p>已记录 <strong>${state.diaries.length}</strong> 篇日记，照片、视频和录音保存在此浏览器中。</p>
      ${estimate ? `
        <div class="storage-meter">
          <div class="storage-meter-fill" style="width: ${pct}%"></div>
        </div>
        <div class="backup-note">已使用约 ${escapeHtml(usageStr)} / 可用上限约 ${escapeHtml(quotaStr)}</div>
      ` : '<div class="backup-note">浏览器未返回具体配额信息</div>'}
      <div class="backup-btn-row">
        <button type="button" class="btn btn-paper btn-sm" id="checkMediaBtn">检查媒体完整性</button>
        <button type="button" class="btn btn-paper btn-sm" id="healthBtn">数据健康检查</button>
      </div>
      <p class="backup-note" role="status" id="healthResult"></p>
      <div class="review-line">
        <span id="persistStatus">${persisted ? '已启用持久存储' : persist ? '浏览器可能清理本机数据' : '此浏览器不支持申请持久存储'}</span>
        ${persist && !persisted ? '<button class="text-action" id="persistBtn">申请持久存储</button>' : ''}
      </div>
      <label class="review-line">有新内容时提醒备份
        <select id="reminderDays">${[7,14,30,0].map(n => `<option value="${n}" ${reminderDays === n ? 'selected' : ''}>${n ? n + ' 天' : '关闭'}</option>`).join('')}</select>
      </label>
      <p>清除网站数据也会移除持久存储，请另存独立副本。</p>
      <p class="backup-note" role="status" id="mediaCheckResult"></p>
      <button type="button" class="btn btn-soft btn-sm" id="exportPartialBtn" hidden>导出可用内容（不完整）</button>
    </div>

    <div class="backup-section">
      <h3>备份记录与校验</h3>
      <p id="backupStatus" role="status"></p>
      <div class="backup-btn-row">
        <button class="btn btn-primary btn-sm" id="confirmDownloadBtn" hidden>已确认保存到本机</button>
        <button class="btn btn-paper btn-sm" id="verifyBackupBtn">校验已有文件</button>
        <button class="btn btn-paper btn-sm" id="trialRestoreBtn">试恢复备份</button>
        <input type="file" id="trialInput" accept=".json,.zip,.cdiary,application/json,application/zip,application/octet-stream" hidden multiple>
      </div>
      <p class="backup-note">校验会和本机日记逐一比较。试恢复在内存里检查文件能否读回，不会修改日记，也不检查本机剩余空间。</p>
      <p id="verifyResult" role="status"></p>
      <p id="trialResult" role="status"></p>
    </div>
    <div class="backup-section">
      <h3>${secure ? '导出加密备份' : '导出完整备份'}</h3>
      <p>${secure ? '使用当前日记本密码加密。明文导出与文件同步已关闭。' : 'ZIP 保留原始附件，也可以为备份单独设置密码。'}包含所有手账的已保存日记，不含草稿、回收站及历史。单本导出请到「手账 → 书架」。</p>
      <div class="backup-btn-row">
        ${secure ? '' : '<button class="btn btn-primary btn-sm" id="exportZipBtn">下载 ZIP</button>'}
        <button class="btn btn-secondary btn-sm" id="exportEncryptedBtn">加密下载 .cdiary</button>
        ${fsSupported ? `<button class="btn btn-paper btn-sm" id="streamBtn">直接写入${secure ? '加密文件' : ' ZIP'}</button>` : ''}
      </div>
      <p id="archiveStatus" role="status"></p>
    </div>
    <div class="backup-section" ${secure ? 'hidden' : ''}>
      <h3>导出 JSON 备份</h3>
      <p>完整备份含全部附件。轻量备份仅保留文字和待恢复的附件 ID，可再合并同一批日记的完整备份补回附件。</p>
      <div class="backup-btn-row">
        <button type="button" class="btn btn-primary btn-sm" id="exportFullBtn">完整导出（含照片视频）</button>
        <button type="button" class="btn btn-soft btn-sm" id="exportTextBtn">轻量导出（仅文字）</button>
      </div>
    </div>

    <div id="volumePanel" class="backup-section"></div>
    ${secure ? '<div id="encryptedSync" class="backup-section"></div>' : ''}
    <div class="backup-section">
      <h3>整库迁移</h3>
      <p>始终加密。除已保存日记和附件外，勾选需要带走的内容。不会复制本机密码或同步文件授权。</p>
      <div class="move-options">
        <label><input type="checkbox" id="moveDrafts"> 草稿和待存附件</label>
        <label><input type="checkbox" id="moveTrash"> 回收站</label>
        <label><input type="checkbox" id="moveHistory"> 文字历史</label>
        <label><input type="checkbox" id="movePrefs"> 主题、模板和偏好</label>
      </div>
      <button class="btn btn-primary btn-sm" id="exportMigration">下载加密迁移文件</button>
    </div>
    <div class="backup-section">
      <h3>📥 导入备份文件</h3>
      <p>兼容旧版 <code>diary_data.json</code> 和新版备份。先预览，再选择要合并的日记和冲突处理方式。覆盖会替换本机日记、历史、回收站和附件。</p>
      <div class="backup-btn-row">
        <button type="button" class="btn btn-secondary btn-sm" id="modalImportBtn">导入 JSON / ZIP / .cdiary</button>
      </div>
    </div>

    <div class="backup-section" ${secure ? 'hidden' : ''}>
      <h3>🔄 本地文件自动同步</h3>
      ${fsSupported ? `
        <div class="sync-status-line">
          <span class="sync-dot" id="syncStatusDot"></span>
          <span id="syncStatus" role="status"></span>
        </div>
        <p>绑定后立即将本机日记写入所选文件。请使用新文件，避免覆盖想要导入的备份。</p>
        <p class="backup-note" id="lastFileSync"></p>
        <div class="backup-btn-row">
          <button type="button" class="btn btn-soft btn-sm" id="bindFileBtn">${state.backupFileHandle ? '更换同步文件' : '选择本地同步文件'}</button>
          ${state.backupFileHandle && !state.backupPermissionGranted ? `
            <button type="button" class="btn btn-primary btn-sm" id="grantPermBtn">重新授权并同步</button>
          ` : ''}
          ${state.backupFileHandle && state.backupPermissionGranted ? `
            <button type="button" class="btn btn-secondary btn-sm" id="syncNowBtn">立即同步一次</button>
          ` : ''}
          ${state.backupFileHandle ? `
            <button type="button" class="btn btn-danger btn-sm" id="unbindFileBtn">解除绑定</button>
          ` : ''}
        </div>
        ${state.backupFileHandle ? `
          <label class="toggle-chip" style="margin-top: 12px;">
            <input type="checkbox" id="autoSyncCheckbox" ${state.autoSyncEnabled ? 'checked' : ''}>
            <span>每次保存/删除日记时自动写入该文件</span>
          </label>
        ` : ''}
      ` : `
        <p style="margin-bottom:0;">当前浏览器不支持 File System Access API，请使用上方「导出 / 导入 JSON」进行备份，推荐使用 Chrome / Edge 开启自动文件同步。</p>
      `}
    </div>
  `;

  volumePanel(body,{rows:state.diaries,download:downloadBlob,active:rev=>!locking && rev===state.libraryRevision,notify:showToast});
  sealed.render();
  renderBackupStatus();
  document.getElementById('exportMigration').onclick = () => exportMigration();
  document.getElementById('verifyBackupBtn').onclick = () => document.getElementById('verifyInput').click();
  const trialButton=body.querySelector('#trialRestoreBtn');
  const trialInput=body.querySelector('#trialInput');
  trialButton.onclick=()=>trialInput.click();
  trialInput.onchange=async()=>{
    const files=[...trialInput.files];
    trialInput.value='';
    if (!files.length) return;
    const message=body.querySelector('#trialResult');
    trialButton.disabled=true;
    message.textContent='正在内存中试恢复，请稍候…';
    try {
      const data=await readFiles(files,requestFilePassword);
      message.textContent=data ? await trialRestore(data) : '';
    } catch (err) { message.textContent='试恢复失败：'+errorText(err); }
    finally { trialButton.disabled=false; }
  };
  body.querySelector('#healthBtn').onclick=async e=>{
    const button=e.currentTarget, result=body.querySelector('#healthResult');
    button.disabled=true;
    result.textContent='正在只读检查日记、模板、草稿和附件…';
    try {
      const h=await inspectLibrary();
      result.textContent=`已检查 ${h.diaries} 篇日记、${h.trash} 篇回收站日记、${h.templates} 份模板、${h.drafts} 篇草稿。`+
        (h.problems || h.draftProblems || h.pending
          ? `其中 ${h.problems} 篇日记或其附件异常，${h.draftProblems} 篇草稿异常，${h.pending} 个附件待恢复。请先备份可用内容，再核对原完整备份。`
          : '未发现日期、正文或附件引用异常。');
    } catch (err) { result.textContent='检查未完成：'+errorText(err); }
    finally { button.disabled=false; }
  };
  document.getElementById('confirmDownloadBtn').onclick = async () => {
    const pending = generated;
    if (!pending) return;
    await recordBackup(pending.revision, 'confirmed');
  };
  document.getElementById('persistBtn')?.addEventListener('click', async e => {
    const result = await navigator.storage.persist().catch(() => false);
    document.getElementById('persistStatus').textContent = result ? '已启用持久存储' : '浏览器暂未批准，建议定期备份';
    e.target.hidden = result;
  });
  document.getElementById('reminderDays').onchange = async e => {
    reminderDays = Number(e.target.value);
    await setMeta('reminderDays', reminderDays);
    updateSyncIndicator();
  };
  document.getElementById('exportZipBtn')?.addEventListener('click', () => handleArchive(false));
  document.getElementById('exportEncryptedBtn').onclick = () => handleArchive(true);
  document.getElementById('streamBtn')?.addEventListener('click', () => handleArchive(secure, false, true));
  document.getElementById('exportFullBtn').addEventListener('click', () => handleExport(true));
  document.getElementById('exportTextBtn').addEventListener('click', () => handleExport(false));
  document.getElementById('modalImportBtn').addEventListener('click', () => {
    document.getElementById('importInput').click();
  });

  updateSyncIndicator();
  const refreshPanel = () => {
    if (modal.classList.contains('active')) openBackupModal();
  };

  const partialButton = document.getElementById('exportPartialBtn');
  partialButton.addEventListener('click', () => handleExport(true, true));
  document.getElementById('checkMediaBtn').addEventListener('click', async (event) => {
    const button = event.currentTarget;
    const result = document.getElementById('mediaCheckResult');
    button.disabled = true;
    result.textContent = '正在检查本机附件…';
    try {
      const { count, found, missing } = await checkMediaIntegrity();
      partialButton.hidden = !missing;
      result.textContent = `${count} 篇日记，${found} 个附件可用。` +
        (missing ? `${missing} 个附件缺失、损坏或待恢复，请合并原完整备份。` : '未发现缺失附件。');
    } catch (err) {
      result.textContent = `检查失败：${err.message}`;
    } finally {
      button.disabled = false;
    }
  });

  document.getElementById('bindFileBtn')?.addEventListener('click', async () => {
    try {
      const handle = await pickBackupFile(backupFileName('backup'));
      await withSyncLock(async () => {
        const token = await setBackupHandle(handle);
        await loadBinding({ handle, name: handle.name, token, enabled: true });
        updates?.postMessage('binding');
      });
      if (await maybeAutoSync(true)) showToast(`已绑定并同步至 ${handle.name}`, 'success');
      refreshPanel();
    } catch (err) {
      if (err.name !== 'AbortError') showToast(`绑定失败：${err.message}`, 'error');
    }
  });

  document.getElementById('grantPermBtn')?.addEventListener('click', async () => {
    try {
      state.backupPermissionGranted = await verifyHandlePermission(state.backupFileHandle, true);
      if (!state.backupPermissionGranted) showToast('未获得写入权限', 'warning');
      else if (await maybeAutoSync(true)) showToast('已恢复写入权限并完成同步', 'success');
    } catch (err) {
      showToast(`授权失败：${err.message}`, 'warning');
    }
    refreshPanel();
  });

  document.getElementById('syncNowBtn')?.addEventListener('click', async () => {
    if (await maybeAutoSync(true)) showToast('同步完成 ✨', 'success');
    refreshPanel();
  });

  document.getElementById('unbindFileBtn')?.addEventListener('click', async () => {
    try {
      await withSyncLock(async () => {
        const token = await setBackupHandle(null);
        await loadBinding({ handle: null, token, enabled: false });
        updates?.postMessage('binding');
      });
      showToast('已解除本地文件绑定', 'info');
      refreshPanel();
    } catch (err) {
      showToast(`解除绑定失败：${err.message}`, 'error');
    }
  });

  document.getElementById('autoSyncCheckbox')?.addEventListener('change', async (e) => {
    const enabled = e.target.checked;
    try {
      await withSyncLock(() => setMeta('autoSyncEnabled', enabled));
      state.autoSyncEnabled = enabled;
      updates?.postMessage('binding');
      updateSyncIndicator();
      if (enabled) maybeAutoSync();
      else showToast('已暂停自动同步', 'info');
    } catch (err) {
      e.target.checked = state.autoSyncEnabled;
      showToast(`设置失败：${err.message}`, 'error');
    }
  });
}

async function handleArchive(encrypted, allowPartial = false, direct = false, scope = null) {
  let writable;
  const status = document.getElementById('archiveStatus');
  const note = text => { if (status) status.textContent = text; };
  try {
    encrypted ||= isEncrypted();
    const password = encrypted && !isEncrypted() ? await askPassword('设置备份密码',
      '至少 8 位。导入此文件时需要这个密码，请单独妥善保管。', { create: true }) : null;
    if (encrypted && !isEncrypted() && !password) return false;
    const ext = encrypted ? '.cdiary' : '.zip';
    const suggestedName = backupFileName(scope ? 'migration' : allowPartial ? 'partial' : 'backup').replace('.json', ext);
    if (direct) {
      const handle = await window.showSaveFilePicker({ suggestedName });
      writable = await handle.createWritable();
    }
    note('正在打包日记与附件…');
    const result = await exportArchive({
      password, allowPartial, scope, write: writable ? bytes => writable.write(bytes) : null,
      progress: (i, n) => note('已处理 ' + i + ' / ' + n + ' 个附件')
    });
    if (writable) await writable.close();
    else downloadBlob(result.blob, suggestedName);
    if (!result.partial) await recordBackup(result.revision, writable ? 'written' : 'generated');
    const message = result.partial ? '仅备份了可用内容，请保留原文件。' :
      writable ? '已写入备份文件' : '备份已生成，请确认下载完成';
    note(message);
    showToast(message, result.partial ? 'warning' : 'success');
    return true;
  } catch (err) {
    if (writable) await writable.abort().catch(() => {});
    note('');
    if (err.name !== 'AbortError') showToast('导出失败：' + err.message, 'error', 6000);
    return false;
  }
}

function downloadBlob(blob, name) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 60000);
}

async function handleExport(includeMedia, allowPartial = false) {
  if (isEncrypted()) return handleArchive(true, allowPartial);
  const btn = document.getElementById(allowPartial ? 'exportPartialBtn' : includeMedia ? 'exportFullBtn' : 'exportTextBtn');
  const label = btn?.textContent;
  if (btn) btn.disabled = true;

  try {
    showToast(includeMedia ? '正在打包日记与媒体，请稍候…' : '正在导出文字备份…', 'info', 2200);
    const payload = await buildBackupPayload({
      includeMedia, allowPartial,
      onProgress: (pct) => {
        if (btn && includeMedia) btn.textContent = `打包中 ${pct}%`;
      }
    });

    const blob = await fileJobs.run('json', payload);
    const prefix = payload.incomplete ? 'backup_partial' : includeMedia ? 'backup' : 'text';
    downloadBlob(blob, backupFileName(prefix, payload.exportedAt));
    if (includeMedia && !payload.incomplete) await recordBackup(payload.revision);

    if (payload.incomplete) showToast('已生成不完整备份，仅包含文字和可用附件。请保留原备份。', 'warning', 5000);
    else showToast(`已生成备份（${formatFileSize(blob.size)}），请确认下载完成`, 'success');
    return true;
  } catch (err) {
    console.error('导出失败:', err);
    showToast(`导出失败：${err.message}`, 'error', 6000);
    return false;
  } finally {
    if (btn) {
      btn.disabled = false;
      btn.textContent = label;
    }
  }
}

async function handleImportFile(files) {
  if (state.currentView === 'editor') {
    showToast('请先保存或退出编辑，再导入备份', 'warning');
    return;
  }
  try {
    showToast('正在解析备份文件…', 'info', 1500);
    const parsed = await readFiles(files, requestFilePassword);
    if (!parsed) return;
    const imported = await reviewImport(parsed, files.length===1 ? files[0].name : files.length+' 个文件', {
      show: showDialog, confirm: confirmAction, secure: isEncrypted(), lock: withSyncLock,
      busy: () => state.currentView === 'editor',
      organize: () => {
        document.getElementById('backupModal').classList.remove('active');
        openSettings('recover');
      },
      backup: special => special ? exportMigration(true) : handleExport(true)
    });
    if (!imported) return;
    const { result, mode, pauseSync, preferences } = imported;
    if (pauseSync) {
      sealed.stop();
      await loadBinding(await getSavedBackupHandle());
      updates?.postMessage('binding');
    }
    if (preferences) {
      saveDisplayPreferences(preferences);
      state.sortOrder = preferences.sortOrder;
      state.autoCompressVideo = preferences.autoCompressVideo;
      idleMinutes = preferences.idleMinutes;
      reminderDays = preferences.reminderDays;
      selectTheme(preferences.theme);
      try { localStorage.setItem('cute-diary-theme', preferences.theme); } catch { /* 本页仍可切换主题 */ }
    }
    state.filters = {};
    state.searchQuery = state.collection = state.moodFilter = state.tagFilter = '';
    acceptLibrary(await getTimeline(), true);
    if (parsed.singleBook && books().some(b=>b.id===parsed.singleBook)) switchBook(parsed.singleBook);
    else if (!currentRows().length && state.diaries.length) switchBook(bookId(state.diaries[0]));
    calendarMonth = null;
    document.getElementById('backupModal').classList.remove('active');
    document.getElementById('partList')?.replaceChildren();
    state.currentView = 'list';
    state.activeDiaryId = null;
    render();
    await updateDraftNotice();
    if (mode === 'merge') {
      showToast(`新增 ${result.addedCount} 篇，更新 ${result.updatedCount} 篇，补回 ${result.repairedCount} 个附件`, 'success');
    } else {
      showToast(`已恢复 ${result.diaries.length} 篇日记和 ${parsed.mediaRecords.length} 个附件`, 'success');
    }
    if (mode === 'replace' || result.addedCount || result.repairedCount || result.updatedCount) afterChange();
  } catch (err) {
    showToast('导入失败：' + errorText(err), 'error', 6000);
  }
}

// 启动应用
initApp();
