/* sw.js 音频 LRU 缓存逻辑单测（node 模拟 Cache Storage API） */
'use strict';
const fs = require('fs');
const vm = require('vm');

/* 抽取 sw.js 中纯逻辑部分（isAudio + trimAudioCache + 常量），不注册事件监听 */
function extractLogic() {
  const path = require('path');
  const src = fs.readFileSync(path.join(__dirname, '..', 'sw.js'), 'utf8');
  const start = src.indexOf('const CACHE');
  const end = src.indexOf("self.addEventListener('install'");
  if (start < 0 || end < 0) throw new Error('markers not found');
  return src.slice(start, end);
}

/* Mock Cache Storage */
function makeCacheStore() {
  const store = {}; // key -> {response, body}
  return {
    _store: store,
    open: (name) => Promise.resolve({
      put: (req, res) => {
        const key = typeof req === 'string' ? req : req.url;
        store[key] = { body: res._body || '' };
        return Promise.resolve();
      },
      match: (req) => {
        const key = typeof req === 'string' ? req : req.url;
        if (key in store) {
          return Promise.resolve({ json: () => Promise.resolve(JSON.parse(store[key].body)) });
        }
        return Promise.resolve(undefined);
      },
      delete: (req) => {
        const key = typeof req === 'string' ? req : req.url;
        delete store[key];
        return Promise.resolve(true);
      }
    })
  };
}

function makeResponse(body) {
  return { _body: body, json() { return Promise.resolve(JSON.parse(body)); } };
}

const logic = extractLogic();
let pass = 0, total = 0;
function runTest(name, fn) {
  return fn().then(() => { console.log('  ✅ ' + name); return true; })
    .catch(e => { console.log('  ❌ ' + name + ': ' + e.message); return false; });
}

/* 测试 1：isAudio 正确识别音频 URL */
total++;
if (true) {
  const sb = { caches: null, Response: function (b) { this._body = b; }, Date };
  sb.Response.prototype.json = function () { return Promise.resolve(JSON.parse(this._body)); };
  const ctx = vm.createContext(sb);
  vm.runInContext(logic + '\nthis.isAudio = isAudio; this.trimAudioCache = trimAudioCache; this.AUDIO_CACHE = AUDIO_CACHE; this.AUDIO_MAX_ITEMS = AUDIO_MAX_ITEMS;', ctx);
  runTest('isAudio 识别音频 URL', async () => {
    if (!sb.isAudio('https://x.com/audio/abc123.mp3')) throw new Error('应识别 mp3');
    if (sb.isAudio('https://x.com/app.js')) throw new Error('不应识别 js');
    if (!sb.isAudio('https://x.com/audio/abc.mp3?v=2')) throw new Error('应识别带查询串');
    if (sb.isAudio('https://x.com/audioindex.json')) throw new Error('不应识别 index.json');
  }).then(ok => { if (ok) pass++; });
}

/* 测试 2：LRU 淘汰——超过上限删最旧 */
total++;
{
  const sb = { Response: function (b) { this._body = b; }, Date };
  sb.Response.prototype.json = function () { return Promise.resolve(JSON.parse(this._body)); };
  const ctx = vm.createContext(sb);
  vm.runInContext(logic + '\nthis.trimAudioCache = trimAudioCache; this.AUDIO_MAX_ITEMS = AUDIO_MAX_ITEMS;', ctx);
  runTest('LRU 淘汰最旧文件', async () => {
    const cacheStore = makeCacheStore();
    sb.caches = cacheStore;
    const cache = await cacheStore.open('eng-prep-audio');
    const MAX = sb.AUDIO_MAX_ITEMS; // 150
    // 写入 MAX+10 个音频 + meta
    const meta = {};
    const now = Date.now();
    for (let i = 0; i < MAX + 10; i++) {
      const url = 'https://x.com/audio/f' + i + '.mp3';
      meta[url] = now + i; // f0 最旧，f(MAX+9) 最新
      await cache.put(url, makeResponse('audio-data-' + i));
    }
    await cache.put('__meta__', makeResponse(JSON.stringify(meta)));
    // 触发 trim
    await sb.trimAudioCache(cache);
    // 验证：最旧的 10 个被删，最新的保留
    const kept = await cache.match('https://x.com/audio/f' + (MAX + 9) + '.mp3');
    const dropped = await cache.match('https://x.com/audio/f0.mp3');
    if (!kept) throw new Error('最新文件应保留');
    if (dropped) throw new Error('最旧文件应被删除');
    // meta 应只含保留的
    const metaRes = await cache.match('__meta__');
    const metaObj = await metaRes.json();
    if (Object.keys(metaObj).length !== MAX) throw new Error('meta 应只剩 ' + MAX + ' 条，实际 ' + Object.keys(metaObj).length);
  }).then(ok => { if (ok) pass++; });
}

/* 测试 3：meta 不存在时 trim 不报错 */
total++;
{
  const sb = { Response: function (b) { this._body = b; }, Date };
  sb.Response.prototype.json = function () { return Promise.resolve(JSON.parse(this._body)); };
  const ctx = vm.createContext(sb);
  vm.runInContext(logic + '\nthis.trimAudioCache = trimAudioCache;', ctx);
  runTest('meta 不存在时 trim 安全返回', async () => {
    const cacheStore = makeCacheStore();
    sb.caches = cacheStore;
    const cache = await cacheStore.open('eng-prep-audio');
    const r = await sb.trimAudioCache(cache);
    if (r !== null) throw new Error('应返回 null');
  }).then(ok => { if (ok) pass++; });
}

setTimeout(() => {
  console.log(`\n${pass}/${total} 通过`);
  process.exit(pass === total ? 0 : 1);
}, 500);
