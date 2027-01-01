import { COMPRESS_THRESHOLD_BYTES, escapeHtml, formatDuration, formatFileSize, generateId } from './constants.js';
import { editPhoto, repeatedPhoto } from './photos.js';
import { getMediaRecord } from './storage.js';
import {
  compressVideoWithAudio, extractVideoMetadata, prepareMediaFromFile, registerTempObjectUrl, revokeMediaObjectUrl
} from './media.js';

// 仅管理编辑器中的临时附件，正式入库由保存日记的事务统一处理。
export function createEditorMedia({ state, drafts, showToast, showDialog, openLightbox, hydrateThumbnails }) {
  async function approveCompression(original,result) {
    const urls=[original,result.blob].map(blob=>URL.createObjectURL(blob));
    try {
      return await showDialog({
        title:'视频压缩预览',
        message:'请检查画面和声音。选择压缩版后，保存日记时才会替换原件。'+(result.audioWarning || ''),
        mount(root) {
          root.innerHTML='<div class="compare-cols">'+urls.map((url,i)=>
            '<section><strong>'+(i?'压缩版':'原视频')+' · '+formatFileSize(i?result.blob.size:original.size)+
            '</strong><video controls playsinline preload="metadata" src="'+url+'"></video></section>').join('')+'</div>';
        },
        buttons:[{label:'保留原视频',value:false},{label:'使用压缩版',value:true,variant:'btn-primary'}]
      });
    } finally { urls.forEach(url=>URL.revokeObjectURL(url)); }
  }

  function enqueueMediaFiles(files) {
    let accepted = 0;
    files.forEach((file) => {
      if (!file.type.startsWith('image/') && !file.type.startsWith('video/') && !file.type.startsWith('audio/')) {
        showToast(`已跳过不支持的文件：${file.name}`, 'warning');
        return;
      }
      state.uploadQueue.push({
        queueId: generateId('q'),
        file,
        name: file.name,
        size: file.size,
        status: 'pending', // 'pending' | 'processing' | 'done' | 'error' | 'canceled'
        progress: 0,
        error: '',
        controller: null
      });
      accepted += 1;
    });

    if (accepted === 0) return;
    drafts.changed();
    renderUploadQueue();
    processUploadQueue();
  }

  async function processUploadQueue() {
    if (state.queueProcessing) return;
    state.queueProcessing = true;

    try {
      while (true) {
        const next = state.uploadQueue.find((item) => item.status === 'pending');
        if (!next) break;

        next.status = 'processing';
        next.progress = 0;
        next.error = '';
        next.controller = new AbortController();
        renderUploadQueue();

        try {
          const record = await prepareMediaFromFile(next.file, {
            autoCompress: state.autoCompressVideo, approveCompression,
            compressThreshold: COMPRESS_THRESHOLD_BYTES,
            signal: next.controller.signal,
            onProgress: (pct) => {
              next.progress = pct;
              updateQueueItemDOM(next);
            }
          });

          if (record.type==='image' && await repeatedPhoto(record.blob,state)) {
            showToast('本篇已有相同照片，已保留两张，可按需移除','info');
          }
          next.controller.signal.throwIfAborted();
          // 提前注册预览 ObjectURL
          registerTempObjectUrl(`${record.id}:full`, record.blob);
          if (record.thumbBlob) {
            registerTempObjectUrl(`${record.id}:thumb`, record.thumbBlob);
          }

          state.editorPendingRecords.set(record.id, record);
          state.editorMedia.push({
            id: record.id,
            type: record.type,
            name: record.name,
            size: record.size,
            mimeType: record.mimeType,
            duration: record.duration,
            compressed: record.compressed,
            isNew: true
          });
          drafts.changed();

          next.status = 'done';
          next.progress = 100;
          if (record.audioWarning) {
            showToast(`${next.name}：${record.audioWarning}`, 'warning', 4000);
          } else if (record.compressed) {
            showToast(`视频已压缩并保留音轨：${formatFileSize(next.size)} → ${formatFileSize(record.size)}`, 'success');
          }
          renderEditorMedia();
        } catch (err) {
          if (err.name === 'AbortError') {
            next.status = 'canceled';
            next.error = '已取消';
          } else {
            console.error('处理文件失败:', err);
            next.status = 'error';
            next.error = err.message || '处理失败';
            showToast(`上传失败：${next.name}（${next.error}）`, 'error', 4000);
          }
        } finally {
          next.controller = null;
          renderUploadQueue();
        }
      }
    } finally {
      state.queueProcessing = false;
      // 自动清理已完成的队列条目，保持界面清爽
      setTimeout(() => {
        if (!state.queueProcessing && state.currentView === 'editor') {
          state.uploadQueue = state.uploadQueue.filter((item) => item.status === 'error');
          renderUploadQueue();
        }
      }, 1800);
    }
  }

  function cancelAllUploadTasks() {
    state.uploadQueue.forEach((item) => {
      if (item.status === 'pending') item.status = 'canceled';
      if (item.status === 'processing' && item.controller) {
        item.controller.abort();
      }
    });
  }

  function updateQueueItemDOM(item) {
    const el = document.querySelector(`[data-queue-id="${CSS.escape(item.queueId)}"]`);
    if (!el) return;
    const statusEl = el.querySelector('.queue-status');
    const barEl = el.querySelector('.progress-bar');
    if (statusEl && item.status === 'processing') {
      const isVideo = item.file.type.startsWith('video/');
      const label = isVideo && state.autoCompressVideo && item.size >= COMPRESS_THRESHOLD_BYTES
        ? `压缩中 ${item.progress}%`
        : `处理中 ${item.progress}%`;
      statusEl.textContent = label;
    }
    if (barEl) barEl.style.width = `${item.progress}%`;
  }

  function renderUploadQueue() {
    const container = document.getElementById('uploadQueueContainer');
    if (!container) return;

    if (state.uploadQueue.length === 0) {
      container.innerHTML = '';
      return;
    }

    container.innerHTML = state.uploadQueue.map((item) => {
      const isVideo = item.file.type.startsWith('video/');
      let statusText = '等待中';
      let statusClass = '';
      if (item.status === 'processing') {
        statusText = isVideo && state.autoCompressVideo && item.size >= COMPRESS_THRESHOLD_BYTES
          ? `压缩中 ${item.progress}%`
          : `处理中 ${item.progress}%`;
      } else if (item.status === 'done') {
        statusText = '已完成 ✓';
        statusClass = 'done';
      } else if (item.status === 'error') {
        statusText = `失败：${item.error}`;
        statusClass = 'error';
      } else if (item.status === 'canceled') {
        statusText = '已取消';
      }

      return `
        <div class="queue-item" data-queue-id="${escapeHtml(item.queueId)}">
          <div class="queue-item-top">
            <span class="queue-name" title="${escapeHtml(item.name)}">${isVideo ? '🎬' : item.file.type.startsWith('audio/') ? '🎙️' : '🖼️'} ${escapeHtml(item.name)} (${escapeHtml(formatFileSize(item.size))})</span>
            <span class="queue-status ${statusClass}">${escapeHtml(statusText)}</span>
            <div class="queue-actions">
              ${item.status === 'processing' || item.status === 'pending' ? `
                <button type="button" class="mini-btn" data-cancel-queue="${escapeHtml(item.queueId)}">取消</button>
              ` : ''}
              ${item.status === 'error' ? `
                <button type="button" class="mini-btn" data-retry-queue="${escapeHtml(item.queueId)}">重试</button>
                <button type="button" class="mini-btn" data-dismiss-queue="${escapeHtml(item.queueId)}">关闭</button>
              ` : ''}
            </div>
          </div>
          ${item.status === 'processing' || item.status === 'pending' ? `
            <div class="progress-track">
              <div class="progress-bar" style="width: ${item.progress}%"></div>
            </div>
          ` : ''}
        </div>
      `;
    }).join('');

    container.querySelectorAll('[data-cancel-queue]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const target = state.uploadQueue.find((i) => i.queueId === btn.dataset.cancelQueue);
        if (!target) return;
        if (target.status === 'pending') {
          target.status = 'canceled';
          renderUploadQueue();
        } else if (target.controller) {
          target.controller.abort();
        }
      });
    });

    container.querySelectorAll('[data-retry-queue]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const target = state.uploadQueue.find((i) => i.queueId === btn.dataset.retryQueue);
        if (!target) return;
        target.status = 'pending';
        target.progress = 0;
        target.error = '';
        renderUploadQueue();
        processUploadQueue();
      });
    });

    container.querySelectorAll('[data-dismiss-queue]').forEach((btn) => {
      btn.addEventListener('click', () => {
        state.uploadQueue = state.uploadQueue.filter((i) => i.queueId !== btn.dataset.dismissQueue);
        renderUploadQueue();
      });
    });
  }

  async function adjust(meta) {
    if (state.compressingMediaId) return;
    state.compressingMediaId = meta.id;
    try {
      const source = state.editorPendingRecords.get(meta.id) || await (state.readOriginal || getMediaRecord)(meta.id);
      if (!source?.blob) throw new Error('找不到原图');
      const file = await editPhoto(showDialog,source);
      if (!file) return;
      const record = await prepareMediaFromFile(file);
      if (!state.editorMedia.includes(meta)) return;
      if (state.editorPendingRecords.delete(meta.id)) revokeMediaObjectUrl(meta.id);
      state.editorPendingRecords.set(record.id,record);
      const {id,name,size,mimeType} = record;
      Object.assign(meta,{id,name,size,mimeType,isNew:true,compressed:size<source.size});
      drafts.changed();
    } catch (err) { showToast('照片未调整：'+err.message,'warning'); }
    finally { state.compressingMediaId=null; renderEditorMedia(); }
  }

  function move(from,to) {
    const list = state.editorMedia;
    if (from===to || from<0 || to<0 || to>=list.length || !list[from]) return;
    list.splice(to,0,list.splice(from,1)[0]);
    drafts.changed();
    renderEditorMedia();
  }

  function renderEditorMedia() {
    const container = document.getElementById('uploadedFilesContainer');
    if (!container) return;

    if (state.editorMedia.length === 0) {
      container.innerHTML = '';
      return;
    }

    container.innerHTML = state.editorMedia.map((m, idx) => {
      const isCompressing = state.compressingMediaId === m.id;
      return `
        <div class="uploaded-card" data-media-card="${escapeHtml(m.id)}">
          <div class="uploaded-preview" draggable="true" role="button" tabindex="0" aria-label="预览 ${escapeHtml(m.name)}" data-editor-preview="${idx}" title="点击预览 ${escapeHtml(m.name)}">
            ${m.type === 'audio' ? `<span>🎙️ 试听<br>${escapeHtml(m.duration ? formatDuration(m.duration) : '')}</span>` : m.type === 'video' ? `
              <img draggable="false" data-thumb-id="${escapeHtml(m.id)}" alt="${escapeHtml(m.name)}" hidden>
              <span class="thumb-video-placeholder" data-fallback-id="${escapeHtml(m.id)}">🎬</span>
              <span class="video-badge">
                <span>▶</span>
                <span>${escapeHtml(m.duration ? formatDuration(m.duration) : '视频')}</span>
              </span>
            ` : `
              <img draggable="false" data-thumb-id="${escapeHtml(m.id)}" alt="${escapeHtml(m.name)}">
            `}
          </div>
          <button type="button" class="uploaded-remove" data-remove-media="${idx}" aria-label="移除媒体">×</button>
          ${m.type==='image' ? `<input class="photo-note" aria-label="第 ${idx+1} 张照片说明" placeholder="写下照片说明" value="${escapeHtml(m.caption || '')}">` : ''}
          <div class="edit-line photo-actions">
            <button data-move="-1" aria-label="向前移动" ${idx===0?'disabled':''}>←</button>
            ${m.type==='image'?'<button data-edit-photo>调整</button>':''}
            <button data-move="1" aria-label="向后移动" ${idx===state.editorMedia.length-1?'disabled':''}>→</button>
          </div>
          <div class="uploaded-meta">
            <span class="uploaded-size">${escapeHtml(formatFileSize(m.size))}${m.compressed ? ' · 已压' : ''}</span>
            ${m.type === 'video' ? `
              <button type="button" class="compress-inline-btn" data-compress-media="${escapeHtml(m.id)}" ${state.compressingMediaId ? 'disabled' : ''}>
                ${isCompressing ? '压缩中…' : '压缩'}
              </button>
            ` : ''}
          </div>
        </div>
      `;
    }).join('');

    let dragged;
    container.querySelectorAll('[data-media-card]').forEach((card,i)=>{
      const meta = state.editorMedia[i];
      const note=card.querySelector('.photo-note');
      if (note) note.oninput=()=>{ meta.caption=note.value; drafts.changed(); };
      const edit=card.querySelector('[data-edit-photo]');
      if (edit) edit.onclick=()=>adjust(meta);
      card.querySelectorAll('[data-move]').forEach(b=>b.onclick=()=>move(i,i+Number(b.dataset.move)));
      card.ondragstart=e=>{
        if (!e.target.closest('.uploaded-preview')) return;
        dragged=i;
        e.dataTransfer.effectAllowed='move';
        e.dataTransfer.setData('text/plain',String(i+1));
      };
      card.ondragend=()=>{dragged=undefined;};
      card.ondragover=e=>{ if (dragged!=null) e.preventDefault(); };
      card.ondrop=e=>{
        if (dragged==null) return;
        e.preventDefault();
        move(dragged,i);
      };
    });

    container.querySelectorAll('[data-remove-media]').forEach((btn) => {
      btn.addEventListener('click', async (e) => {
        e.stopPropagation();
        const target=state.editorMedia[Number(btn.dataset.removeMedia)];
        if (!await showDialog({title:'移除这个附件？',message:target.caption || target.name,
          buttons:[{label:'取消'},{label:'移除',value:true,variant:'btn-danger'}]})) return;
        const idx = state.editorMedia.indexOf(target);
        if (idx<0) return;
        const removed = state.editorMedia.splice(idx, 1)[0];
        if (!removed) return;
        if (state.editorPendingRecords.has(removed.id)) {
          state.editorPendingRecords.delete(removed.id);
          revokeMediaObjectUrl(removed.id);
        }
        drafts.changed();
        renderEditorMedia();
      });
    });

    container.querySelectorAll('[data-editor-preview]').forEach((el) => {
      el.onkeydown=e=>{
        if (e.key==='Enter' || e.key===' ') {
          e.preventDefault();
          el.click();
        }
      };
      el.addEventListener('click', () => {
        const idx = Number(el.dataset.editorPreview) || 0;
        openLightbox(state.editorMedia, idx);
      });
    });

    container.querySelectorAll('[data-compress-media]').forEach((btn) => {
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        compressSingleEditorVideo(btn.dataset.compressMedia);
      });
    });

    hydrateThumbnails(container);
  }

  async function compressSingleEditorVideo(mediaId) {
    if (state.compressingMediaId) return;
    const meta = state.editorMedia.find((m) => m.id === mediaId);
    if (!meta) return;

    const sourceRecord = state.editorPendingRecords.get(mediaId) || await (state.readOriginal || getMediaRecord)(mediaId);
    if (!sourceRecord || !sourceRecord.blob) {
      showToast('未找到原视频数据', 'error');
      return;
    }

    state.compressingMediaId = mediaId;
    renderEditorMedia();

    const btn = document.querySelector(`[data-compress-media="${CSS.escape(mediaId)}"]`);
    try {
      const result = await compressVideoWithAudio(sourceRecord.blob, {
        onProgress: (pct) => {
          if (btn) btn.textContent = `${pct}%`;
        }
      });

      if (result.blob.size >= sourceRecord.blob.size) {
        showToast('压缩后体积未减小，已保留原视频', 'info');
        return;
      }

      if (!await approveCompression(sourceRecord.blob,result)) return;
      if (!state.editorMedia.includes(meta)) return;
      const newMeta = await extractVideoMetadata(result.blob);
      const oldSize = sourceRecord.blob.size;
      const ext = result.mimeType.includes('mp4') ? 'mp4' : 'webm';
      const newName = (sourceRecord.name || 'video').replace(/\.[^.]+$/, '') + `_compressed.${ext}`;

      const newRecord = {
        id: meta.isNew ? mediaId : generateId('vid'),
        blob: result.blob,
        thumbBlob: newMeta.thumbBlob || sourceRecord.thumbBlob || null,
        type: 'video',
        mimeType: result.mimeType,
        name: newName,
        size: result.blob.size,
        duration: newMeta.duration || sourceRecord.duration || null,
        createdAt: new Date().toISOString()
      };

      if (meta.isNew) {
        revokeMediaObjectUrl(mediaId);
      }

      registerTempObjectUrl(`${newRecord.id}:full`, newRecord.blob);
      if (newRecord.thumbBlob) {
        registerTempObjectUrl(`${newRecord.id}:thumb`, newRecord.thumbBlob);
      }

      state.editorPendingRecords.set(newRecord.id, newRecord);
      meta.id = newRecord.id;
      meta.name = newRecord.name;
      meta.size = newRecord.size;
      meta.mimeType = newRecord.mimeType;
      meta.duration = newRecord.duration;
      meta.compressed = true;
      meta.isNew = true;
      drafts.changed();

      if (result.audioWarning) {
        showToast(`已压缩（${formatFileSize(oldSize)} → ${formatFileSize(newRecord.size)}），注意：${result.audioWarning}`, 'warning', 4500);
      } else {
        showToast(`压缩完成（保留音轨）：${formatFileSize(oldSize)} → ${formatFileSize(newRecord.size)}`, 'success');
      }
    } catch (err) {
      console.error('手动压缩失败:', err);
      showToast(`压缩失败：${err.message}`, 'error', 4000);
    } finally {
      state.compressingMediaId = null;
      renderEditorMedia();
    }
  }

  return { enqueueMediaFiles, cancelAllUploadTasks, renderUploadQueue, renderEditorMedia };
}
