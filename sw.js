/* 离线缓存（Service Worker）
   部署到 HTTPS 后，平板"添加到主屏幕"即可离线使用：不开电脑、没网也能照常学习。
   策略：网络优先——在线时总能拿到最新内容，离线时用上次缓存。 */

const CACHE = 'eng-prep-v4';
const ASSETS = ['./', './index.html', './app.js', './data.js', './manifest.json', './icon-180.png', './icon-192.png', './icon-512.png'];

self.addEventListener('install', e => {
  e.waitUntil(
    caches.open(CACHE)
      .then(c => Promise.all(ASSETS.map(a => c.add(a).catch(() => {}))))
      .then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', e => {
  e.waitUntil(
    caches.keys()
      .then(ks => Promise.all(ks.filter(k => k !== CACHE).map(k => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', e => {
  if (e.request.method !== 'GET') return;
  e.respondWith(
    fetch(e.request)
      .then(res => {
        const copy = res.clone();
        caches.open(CACHE).then(c => c.put(e.request, copy)).catch(() => {});
        return res;
      })
      .catch(() => caches.match(e.request).then(hit => {
        if (hit) return hit;
        // 只有导航请求（打开页面）才回退到 index.html；
        // JS/图片等静态资源未命中时不要塞 HTML，避免把 HTML 当脚本解析报错
        if (e.request.mode === 'navigate') return caches.match('./index.html');
        return Response.error();
      }))
  );
});
