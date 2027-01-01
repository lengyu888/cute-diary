import { generateId } from './constants.js';
import { getMediaRecord } from './storage.js';

// ObjectURL 缓存（避免反复创建与内存泄漏）
const urlCache = new Map(); // cacheKey -> objectUrl

export async function getMediaObjectUrl(id, { thumb = false, record = null, read } = {}) {
  const key = thumb ? `${id}:thumb` : `${id}:full`;
  if (urlCache.has(key)) {
    const url = urlCache.get(key);
    urlCache.delete(key);
    urlCache.set(key, url);
    return url;
  }

  const rec = record || await (read || getMediaRecord)(id, thumb);
  if (urlCache.has(key)) return urlCache.get(key);
  if (!rec) return null;

  if (thumb && rec.type !== 'image' && !rec.thumbBlob) {
    return null; // 视频无缩略图时不将 video blob 赋给 <img>
  }

  const targetBlob = thumb && rec.thumbBlob ? rec.thumbBlob : rec.blob;
  if (!targetBlob) return null;

  trimCache();
  const url = URL.createObjectURL(targetBlob);
  urlCache.set(key, url);
  return url;
}

function trimCache() {
  // 已加载的图片可继续显示，正在播放的音视频仍需要其原始 URL。
  if (urlCache.size >= 96) {
    const playing = new Set([...document.querySelectorAll('audio,video')].map(el => el.src));
    for (const [id, url] of urlCache) {
      if (playing.has(url)) continue;
      URL.revokeObjectURL(url);
      urlCache.delete(id);
      if (urlCache.size < 80) break;
    }
  }
}

export function registerTempObjectUrl(key, blob) {
  revokeMediaObjectUrl(key);
  trimCache();
  const url = URL.createObjectURL(blob);
  urlCache.set(key, url);
  return url;
}

export function revokeMediaObjectUrl(idOrKey) {
  const candidates = [idOrKey, `${idOrKey}:full`, `${idOrKey}:thumb`];
  candidates.forEach((k) => {
    if (urlCache.has(k)) {
      URL.revokeObjectURL(urlCache.get(k));
      urlCache.delete(k);
    }
  });
}

export function revokeAllObjectUrls() {
  urlCache.forEach((url) => URL.revokeObjectURL(url));
  urlCache.clear();
}

export function createImageThumbnail(blob, maxSide = 520, quality = 0.82) {
  return new Promise((resolve) => {
    const url = URL.createObjectURL(blob);
    const img = new Image();
    img.onload = () => {
      try {
        let { naturalWidth: w, naturalHeight: h } = img;
        if (!w || !h) {
          resolve(null);
          return;
        }
        const scale = Math.min(1, maxSide / Math.max(w, h));
        if (scale === 1 && blob.size < 250 * 1024) {
          resolve(null); // 本身就很小，无需额外缩略图
          return;
        }
        w = Math.round(w * scale);
        h = Math.round(h * scale);
        const canvas = document.createElement('canvas');
        canvas.width = w;
        canvas.height = h;
        const ctx = canvas.getContext('2d');
        ctx.drawImage(img, 0, 0, w, h);
        canvas.toBlob((thumb) => resolve(thumb || null), 'image/webp', quality);
      } catch {
        resolve(null);
      } finally {
        URL.revokeObjectURL(url);
      }
    };
    img.onerror = () => {
      URL.revokeObjectURL(url);
      resolve(null);
    };
    img.src = url;
  });
}

export function extractVideoMetadata(blob, maxSide = 520) {
  return new Promise((resolve) => {
    const url = URL.createObjectURL(blob);
    const video = document.createElement('video');
    video.preload = 'metadata';
    video.muted = true;
    video.playsInline = true;

    let finished = false;
    const cleanup = () => {
      if (finished) return;
      finished = true;
      video.pause();
      video.removeAttribute('src');
      video.load();
      URL.revokeObjectURL(url);
    };

    const timer = setTimeout(() => {
      cleanup();
      resolve({ duration: null, width: null, height: null, thumbBlob: null });
    }, 8000);

    video.onloadedmetadata = () => {
      const duration = Number.isFinite(video.duration) ? video.duration : null;
      const width = video.videoWidth || null;
      const height = video.videoHeight || null;
      const seekTo = duration && duration > 0.2 ? Math.min(0.6, duration * 0.25) : 0;

      const captureFrame = () => {
        try {
          if (!width || !height) {
            clearTimeout(timer);
            cleanup();
            resolve({ duration, width, height, thumbBlob: null });
            return;
          }
          const scale = Math.min(1, maxSide / Math.max(width, height));
          const canvas = document.createElement('canvas');
          canvas.width = Math.max(1, Math.round(width * scale));
          canvas.height = Math.max(1, Math.round(height * scale));
          const ctx = canvas.getContext('2d');
          ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
          canvas.toBlob((thumbBlob) => {
            clearTimeout(timer);
            cleanup();
            resolve({ duration, width, height, thumbBlob: thumbBlob || null });
          }, 'image/jpeg', 0.8);
        } catch {
          clearTimeout(timer);
          cleanup();
          resolve({ duration, width, height, thumbBlob: null });
        }
      };

      if (seekTo > 0) {
        video.onseeked = captureFrame;
        try {
          video.currentTime = seekTo;
        } catch {
          captureFrame();
        }
      } else {
        video.onloadeddata = captureFrame;
      }
    };

    video.onerror = () => {
      clearTimeout(timer);
      cleanup();
      resolve({ duration: null, width: null, height: null, thumbBlob: null });
    };

    video.src = url;
  });
}

function pickSupportedRecorderMimeType() {
  if (typeof MediaRecorder === 'undefined') return '';
  const candidates = [
    'video/webm;codecs=vp9,opus',
    'video/webm;codecs=vp8,opus',
    'video/webm;codecs=vp8',
    'video/webm',
    'video/mp4;codecs=avc1.42E01E,mp4a.40.2',
    'video/mp4'
  ];
  if (typeof MediaRecorder.isTypeSupported !== 'function') return '';
  return candidates.find((type) => MediaRecorder.isTypeSupported(type)) || '';
}

function makeEven(num) {
  const n = Math.max(2, Math.round(num));
  return n % 2 === 0 ? n : n - 1;
}

/**
 * 压缩视频并完整保留音轨：
 * - 通过 AudioContext.createMediaElementSource() -> createMediaStreamDestination() 捕获音轨
 * - 不连接 audioCtx.destination，压缩过程静音无外放
 * - 使用 canvas.captureStream() 录制画面，合并音轨后送入 MediaRecorder
 * - 支持 AbortSignal 取消、后台定时器防卡顿、完整资源释放
 */
export async function compressVideoWithAudio(fileOrBlob, options = {}) {
  const {
    maxWidth = 960,
    maxHeight = 720,
    fps = 24,
    videoBitsPerSecond = 1_100_000,
    audioBitsPerSecond = 96_000,
    onProgress,
    signal
  } = options;

  if (typeof MediaRecorder === 'undefined') {
    throw new Error('当前浏览器不支持视频压缩（缺少 MediaRecorder）');
  }

  const mimeType = pickSupportedRecorderMimeType();
  const objectUrl = URL.createObjectURL(fileOrBlob);
  const video = document.createElement('video');
  video.src = objectUrl;
  video.playsInline = true;
  video.preload = 'auto';
  video.crossOrigin = 'anonymous';

  let audioCtx = null;
  let canvasStream = null;
  let mixedStream = null;
  let drawTimer = null;
  let recorder = null;
  let audioWarning = null;

  const abortError = () => {
    const err = new Error('已取消视频压缩');
    err.name = 'AbortError';
    return err;
  };

  try {
    // 等待元数据与首帧就绪
    await new Promise((resolve, reject) => {
      if (signal?.aborted) return reject(abortError());
      const onAbort = () => reject(abortError());
      signal?.addEventListener('abort', onAbort, { once: true });

      const ready = () => {
        signal?.removeEventListener('abort', onAbort);
        resolve();
      };
      video.onloadeddata = ready;
      video.onerror = () => {
        signal?.removeEventListener('abort', onAbort);
        reject(new Error('无法解码该视频文件，浏览器可能不支持此编码格式'));
      };
      if (video.readyState >= 2) ready();
    });

    if (signal?.aborted) throw abortError();

    const duration = Number.isFinite(video.duration) && video.duration > 0 ? video.duration : 0;
    let width = video.videoWidth || 640;
    let height = video.videoHeight || 480;
    const scale = Math.min(1, maxWidth / width, maxHeight / height);
    width = makeEven(width * scale);
    height = makeEven(height * scale);

    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext('2d');

    if (typeof canvas.captureStream !== 'function') {
      throw new Error('当前浏览器不支持 Canvas 视频流捕获');
    }

    canvasStream = canvas.captureStream(fps);
    const tracks = [...canvasStream.getVideoTracks()];

    // 捕获音轨（优先 Web Audio，避免外放且兼容更多浏览器）
    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    if (AudioCtx) {
      try {
        audioCtx = new AudioCtx();
        if (audioCtx.state === 'suspended') {
          await audioCtx.resume().catch(() => {});
        }
        const source = audioCtx.createMediaElementSource(video);
        const dest = audioCtx.createMediaStreamDestination();
        source.connect(dest); // 刻意不连接 audioCtx.destination，避免外放声音
        const audioTracks = dest.stream.getAudioTracks();
        if (audioTracks.length > 0) {
          tracks.push(...audioTracks);
        }
      } catch (err) {
        console.warn('Web Audio 捕获音轨失败，尝试 captureStream 备选:', err);
        audioWarning = '音轨捕获受限';
      }
    }

    // 备选：如果 Web Audio 未拿到音轨，尝试 video.captureStream()
    if (!tracks.some((t) => t.kind === 'audio')) {
      const videoStreamFn = video.captureStream || video.mozCaptureStream;
      if (typeof videoStreamFn === 'function') {
        try {
          const vs = videoStreamFn.call(video);
          const aTracks = vs.getAudioTracks();
          if (aTracks.length > 0) {
            tracks.push(...aTracks);
            audioWarning = null;
          }
        } catch {
          // 忽略备选失败
        }
      }
    }

    mixedStream = new MediaStream(tracks);

    const recorderOptions = { videoBitsPerSecond, audioBitsPerSecond };
    if (mimeType) recorderOptions.mimeType = mimeType;

    try {
      recorder = new MediaRecorder(mixedStream, recorderOptions);
    } catch {
      recorder = new MediaRecorder(mixedStream);
    }

    const chunks = [];
    const stopped = new Promise((resolve, reject) => {
      recorder.ondataavailable = (e) => {
        if (e.data && e.data.size > 0) chunks.push(e.data);
      };
      recorder.onerror = (e) => reject(e.error || new Error('视频录制编码失败'));
      recorder.onstop = () => resolve();
    });

    const onAbort = () => {
      try {
        video.pause();
        if (recorder && recorder.state !== 'inactive') recorder.stop();
      } catch {
        // ignore
      }
    };
    signal?.addEventListener('abort', onAbort, { once: true });

    // 先绘制首帧再启动录制
    ctx.drawImage(video, 0, 0, width, height);
    recorder.start(250);

    try {
      await video.play();
    } catch (playErr) {
      // 自动播放受限兜底：静音播放
      video.muted = true;
      audioWarning = '浏览器限制自动播放，压缩视频可能不含声音';
      await video.play().catch(() => {
        throw new Error(`无法播放视频以进行压缩：${playErr.message || playErr}`);
      });
    }

    await new Promise((resolve, reject) => {
      const draw = () => {
        if (signal?.aborted) {
          reject(abortError());
          return;
        }
        ctx.drawImage(video, 0, 0, width, height);
        if (duration > 0 && typeof onProgress === 'function') {
          onProgress(Math.min(99, Math.round((video.currentTime / duration) * 100)));
        }
      };

      drawTimer = setInterval(draw, Math.max(20, Math.round(1000 / fps)));

      video.onended = () => {
        draw();
        resolve();
      };
      video.onerror = () => reject(new Error('视频播放中断'));
    });

    if (drawTimer) {
      clearInterval(drawTimer);
      drawTimer = null;
    }
    signal?.removeEventListener('abort', onAbort);

    if (recorder.state !== 'inactive') {
      recorder.stop();
    }
    await stopped;

    if (signal?.aborted) throw abortError();
    if (typeof onProgress === 'function') onProgress(100);

    const outType = recorder.mimeType || mimeType || 'video/webm';
    const blob = new Blob(chunks, { type: outType });
    if (blob.size === 0) {
      throw new Error('压缩结果为空，请直接保留原视频');
    }

    return {
      blob,
      mimeType: outType,
      audioWarning
    };
  } finally {
    if (drawTimer) clearInterval(drawTimer);
    try {
      video.pause();
      video.removeAttribute('src');
      video.load();
    } catch {
      // ignore
    }
    if (canvasStream) canvasStream.getTracks().forEach((t) => t.stop());
    if (mixedStream) mixedStream.getTracks().forEach((t) => t.stop());
    if (audioCtx) audioCtx.close().catch(() => {});
    URL.revokeObjectURL(objectUrl);
  }
}

export async function prepareMediaFromFile(file, { autoCompress = false, compressThreshold = 0, onProgress, signal, approveCompression } = {}) {
  const isVideo = file.type.startsWith('video/');
  const isImage = file.type.startsWith('image/');
  if (file.type.startsWith('audio/')) {
    if (!file.size) throw new Error('录音为空');
    return {id:generateId('audio'),type:'audio',blob:file,name:file.name,size:file.size,mimeType:file.type,
      duration:file.recordedSeconds || null, thumbBlob:null, createdAt:new Date().toISOString()};
  }
  if (!isVideo && !isImage) {
    throw new Error(`不支持的文件类型：${file.name}`);
  }

  let finalBlob = file;
  let finalName = file.name;
  let compressed = false;
  let audioWarning = null;

  if (isVideo && autoCompress && file.size >= compressThreshold) {
    const result = await compressVideoWithAudio(file, { onProgress, signal });
    if (result.blob.size < file.size && await approveCompression?.(file,result)) {
      finalBlob = result.blob;
      compressed = true;
      audioWarning = result.audioWarning;
      const ext = result.mimeType.includes('mp4') ? 'mp4' : 'webm';
      finalName = file.name.replace(/\.[^.]+$/, '') + `_compressed.${ext}`;
    } else if (result.blob.size >= file.size) {
      audioWarning = '压缩后体积未减小，已保留原视频';
    }
  } else if (typeof onProgress === 'function') {
    onProgress(100);
  }

  let thumbBlob = null;
  let duration = null;
  if (isImage) {
    thumbBlob = await createImageThumbnail(finalBlob);
  } else {
    const meta = await extractVideoMetadata(finalBlob);
    thumbBlob = meta.thumbBlob;
    duration = meta.duration;
  }

  return {
    id: generateId(isVideo ? 'vid' : 'img'),
    blob: finalBlob,
    thumbBlob,
    type: isVideo ? 'video' : 'image',
    mimeType: finalBlob.type || file.type,
    name: finalName,
    size: finalBlob.size,
    duration,
    compressed,
    audioWarning,
    createdAt: new Date().toISOString()
  };
}
