/* 离线缓存（Service Worker）
   部署到 HTTPS 后，平板"添加到主屏幕"即可离线使用：不开电脑、没网也能照常学习。
   策略：网络优先——在线时总能拿到最新内容，离线时用上次缓存。

   缓存分层（2026-12 改造）：
   - 站点资源（HTML/JS/CSS/图标）→ eng-prep-vN：体积小、必须离线可用，全量缓存。
   - 音频文件（audio/*.mp3）→ eng-prep-audio：体积大（87MB+ 且随新教材增长），
     单独缓存并做 LRU 上限（最多 AUDIO_MAX_ITEMS 个，约 2-3MB），
     超出时淘汰最久未使用的。音频已有 localStorage 索引副本 + 播放即预热兜底，
     离线听已缓存的音频即可，不必无限囤积。 */

const CACHE = 'eng-prep-v25';
const AUDIO_CACHE = 'eng-prep-audio';
const AUDIO_MAX_ITEMS = 150;          /* 最多缓存的音频文件数（约 2-3MB，按平均 18KB/个估算） */
const AUDIO_META = '__meta__';        /* 存 LRU 时间戳的元数据键 */
const ASSETS = ['./', './index.html', './app.js', './data.js', './manifest.json', './icon-180.png', './icon-192.png', './icon-512.png', './vendor/jspdf.umd.min.js', './vendor/html2canvas.min.js'];

function isAudio(url) {
  return /\/audio\/[^/]+\.mp3(\?|$)/.test(url);
}

/* 音频缓存 LRU 淘汰：读取 meta（{url: ts}），按时间戳排序，超出上限的删掉 */
function trimAudioCache(cache) {
  return cache.match(AUDIO_META).then(res => {
    if (!res) return null;
    return res.json();
  }).then(meta => {
    if (!meta) return null;
    const entries = Object.keys(meta).map(u => ({ url: u, ts: meta[u] }));
    /* 只保留最近 AUDIO_MAX_ITEMS 个 */
    entries.sort((a, b) => b.ts - a.ts);
    const keep = entries.slice(0, AUDIO_MAX_ITEMS);
    const drop = entries.slice(AUDIO_MAX_ITEMS);
    const keepMeta = {};
    keep.forEach(e => { keepMeta[e.url] = e.ts; });
    const ops = drop.map(e => cache.delete(e.url));
    ops.push(cache.put(AUDIO_META, new Response(JSON.stringify(keepMeta))));
    return Promise.all(ops).then(() => keepMeta);
  }).catch(() => null);
}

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
      .then(ks => Promise.all(ks.filter(k => k !== CACHE && k !== AUDIO_CACHE).map(k => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', e => {
  if (e.request.method !== 'GET') return;
  const url = e.request.url;

  if (isAudio(url)) {
    /* 音频：网络优先；成功后写入音频缓存并做 LRU 淘汰；离线时回退音频缓存 */
    e.respondWith(
      fetch(e.request)
        .then(res => {
          const copy = res.clone();
          caches.open(AUDIO_CACHE).then(c =>
            c.put(e.request, copy)
              .then(() => c.match(AUDIO_META).then(r => r ? r.json() : {}))
              .then(meta => {
                meta[url] = Date.now();
                return c.put(AUDIO_META, new Response(JSON.stringify(meta)));
              })
              .then(() => trimAudioCache(c))
              .catch(() => {})
          ).catch(() => {});
          return res;
        })
        .catch(() => caches.match(e.request))
    );
    return;
  }

  /* 站点资源：网络优先，全量缓存 */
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
