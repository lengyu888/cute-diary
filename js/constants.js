export const MOODS = [
  { emoji: '😄', label: '开心' },
  { emoji: '😊', label: '愉快' },
  { emoji: '🥰', label: '幸福' },
  { emoji: '🤩', label: '兴奋' },
  { emoji: '😌', label: '平静' },
  { emoji: '🤔', label: '思考' },
  { emoji: '😴', label: '困倦' },
  { emoji: '😰', label: '焦虑' },
  { emoji: '😢', label: '难过' },
  { emoji: '😡', label: '生气' }
];

export const WEATHER_OPTIONS = [
  { emoji: '☀️', label: '晴天' },
  { emoji: '🌤️', label: '多云' },
  { emoji: '🌈', label: '彩虹' },
  { emoji: '🌧️', label: '雨天' },
  { emoji: '⛈️', label: '雷雨' },
  { emoji: '❄️', label: '雪天' },
  { emoji: '🌫️', label: '雾天' },
  { emoji: '🌙', label: '夜晚' }
];

export const COMPRESS_THRESHOLD_BYTES = 15 * 1024 * 1024; // 15MB 提示/自动压缩阈值

export function getMoodByEmoji(emoji) {
  return MOODS.find((m) => m.emoji === emoji) || null;
}

export function getWeatherByEmoji(emoji) {
  return WEATHER_OPTIONS.find((w) => w.emoji === emoji) || null;
}

export function escapeHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export function generateId(prefix = 'id') {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return `${prefix}_${crypto.randomUUID()}`;
  }
  return `${prefix}_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`;
}

export function formatDate(dateStr) {
  const date = new Date(dateStr);
  if (Number.isNaN(date.getTime())) return '未知日期';
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  const weekdays = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'];
  const weekday = weekdays[date.getDay()];
  return `${year}年${month}月${day}日 ${weekday}`;
}

export function formatTime(dateStr) {
  const date = new Date(dateStr);
  if (Number.isNaN(date.getTime())) return '';
  const hh = String(date.getHours()).padStart(2, '0');
  const mm = String(date.getMinutes()).padStart(2, '0');
  return `${hh}:${mm}`;
}

export function toLocalDateTimeInput(dateStr) {
  const date = dateStr ? new Date(dateStr) : new Date();
  if (Number.isNaN(date.getTime())) return toLocalDateTimeInput(new Date().toISOString());
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  const hh = String(date.getHours()).padStart(2, '0');
  const mm = String(date.getMinutes()).padStart(2, '0');
  return `${y}-${m}-${d}T${hh}:${mm}`;
}

export function formatFileSize(bytes) {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB'];
  let value = bytes;
  let unitIndex = 0;
  while (value >= 1024 && unitIndex < units.length - 1) {
    value /= 1024;
    unitIndex += 1;
  }
  return `${value >= 10 || unitIndex === 0 ? value.toFixed(0) : value.toFixed(1)} ${units[unitIndex]}`;
}

export function formatDuration(seconds) {
  if (!Number.isFinite(seconds) || seconds < 0) return '';
  const total = Math.round(seconds);
  const mins = Math.floor(total / 60);
  const secs = total % 60;
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
}

export function dataUrlToBlob(dataUrl) {
  if (typeof dataUrl !== 'string' || !dataUrl.startsWith('data:')) {
    throw new Error('无效的 DataURL 数据');
  }
  // MediaRecorder 的 MIME 参数可能包含逗号（如 codecs=vp9,opus）。
  const marker = dataUrl.search(/;base64,/i);
  const commaIdx = marker < 0 ? dataUrl.indexOf(',') : marker + ';base64'.length;
  if (commaIdx === -1) throw new Error('DataURL 格式错误');
  const header = dataUrl.slice(5, commaIdx);
  const body = dataUrl.slice(commaIdx + 1);
  const mimeMatch = header.match(/^([^;]+)/);
  const mimeType = mimeMatch ? mimeMatch[1] : 'application/octet-stream';
  const isBase64 = /;base64$/i.test(header);

  if (!isBase64) {
    return new Blob([decodeURIComponent(body)], { type: mimeType });
  }

  const binary = atob(body);
  const len = binary.length;
  const bytes = new Uint8Array(len);
  for (let i = 0; i < len; i += 1) {
    bytes[i] = binary.charCodeAt(i);
  }
  return new Blob([bytes], { type: mimeType });
}

export function blobToDataUrl(blob) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result);
    reader.onerror = () => reject(reader.error || new Error('读取文件失败'));
    reader.readAsDataURL(blob);
  });
}

export function normalizeDateQuery(query) {
  return query.toLowerCase().replace(/(\d+)年(\d+)月(\d+)日/g, (_, y, m, d) => {
    return `${y}年${String(m).padStart(2, '0')}月${String(d).padStart(2, '0')}日`;
  });
}
