// 修改应用资源时递增版本号。每个 Pages 子目录只管理自己的缓存。
const PREFIX = 'cute-diary:' + self.registration.scope + ':';
const CACHE_NAME = PREFIX + 'v4.3.0';
const ASSETS = new Set([
  './', './index.html', './styles.css', './manifest.json', './icons/icon.svg',
  './js/catalog.js', './js/writing.js', './js/search.js', './js/shelf.js',
  './js/prompts.js', './js/emoji.js', './js/writer-prefs.js', './js/template-picker.js', './js/emoji-picker.js',
  './js/publish.js', './js/volumes.js', './js/secure-sync.js',
  './js/recovery.js', './js/compare.js', './js/migration.js',
  './js/edit-tools.js', './js/editor-session.js', './js/gestures.js', './js/review.js', './js/voice.js', './js/photos.js',
  './js/editor-media.js', './js/timeline.js', './js/jobs.js',
  './js/vault.js', './js/zip.js', './js/archive.js', './js/notebook.js', './js/drafts.js',
  './js/constants.js', './js/storage.js', './js/backup.js', './js/media.js', './js/app.js'
].map(path => new URL(path, self.registration.scope).href));

self.addEventListener('install', event => {
  // 整组更新成功才启用，保留旧版本直到用户点击更新或关闭所有页面。
  event.waitUntil(caches.open(CACHE_NAME).then(cache =>
    cache.addAll([...ASSETS].map(url => new Request(url, { cache: 'reload' })))
  ));
});

self.addEventListener('message', event => {
  if (event.data === 'activate-update') event.waitUntil(self.skipWaiting());
});

self.addEventListener('activate', event => {
  event.waitUntil((async () => {
    for (const key of await caches.keys()) {
      if (key.startsWith(PREFIX) && key !== CACHE_NAME) await caches.delete(key);
      // 旧版使用固定名称。仅当其中的所有资源均属于当前应用时才回收。
      if (/^cute-diary-v[1-5]$/.test(key)) {
        const entries = await (await caches.open(key)).keys();
        if (entries.length && entries.every(req => ASSETS.has(req.url))) await caches.delete(key);
      }
    }
    await self.clients.claim();
  })());
});

self.addEventListener('fetch', event => {
  const { request } = event;
  if (request.method !== 'GET') return;
  const url = new URL(request.url);
  url.search = '';
  if (!ASSETS.has(url.href)) return;

  event.respondWith((async () => {
    const cache = await caches.open(CACHE_NAME);
    const cached = await cache.match(url.href);
    if (cached) return cached;
    try {
      return await fetch(request);
    } catch (err) {
      if (request.mode !== 'navigate') throw err;
      return (await cache.match(new URL('index.html', self.registration.scope).href)) || Response.error();
    }
  })());
});
