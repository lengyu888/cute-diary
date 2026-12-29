import { COMPRESS_THRESHOLD_BYTES, escapeHtml, formatDuration, formatFileSize, generateId } from './constants.js';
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
      if (!file.type.startsWith('image/') && !file.type.startsWith('video/')) {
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
            <span class="queue-name" title="${escapeHtml(item.name)}">${isVideo ? '🎬' : '🖼️'} ${escapeHtml(item.name)} (${escapeHtml(formatFileSize(item.size))})</span>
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
          <div class="uploaded-preview" data-editor-preview="${idx}" title="点击预览 ${escapeHtml(m.name)}">
            ${m.type === 'video' ? `
              <img data-thumb-id="${escapeHtml(m.id)}" alt="${escapeHtml(m.name)}" hidden>
              <span class="thumb-video-placeholder" data-fallback-id="${escapeHtml(m.id)}">🎬</span>
              <span class="video-badge">
                <span>▶</span>
                <span>${escapeHtml(m.duration ? formatDuration(m.duration) : '视频')}</span>
              </span>
            ` : `
              <img data-thumb-id="${escapeHtml(m.id)}" alt="${escapeHtml(m.name)}">
            `}
          </div>
          <button type="button" class="uploaded-remove" data-remove-media="${idx}" aria-label="移除媒体">×</button>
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

    container.querySelectorAll('[data-remove-media]').forEach((btn) => {
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        const idx = Number(btn.dataset.removeMedia);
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

    const sourceRecord = state.editorPendingRecords.get(mediaId) || await getMediaRecord(mediaId);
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
