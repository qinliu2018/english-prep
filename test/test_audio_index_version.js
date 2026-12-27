/* 音频索引副本版本号单测：
   1. 旧格式副本（纯对象/无版本）→ 作废，不用
   2. 版本匹配副本 {v:2,data} → 可用
   3. 版本不匹配副本 → 作废
   4. 无副本 + 网络失败 → FAILED
   5. 导入旧备份（数组/对象）→ 还原为 {v,data} 包装
*/
'use strict';
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const src = fs.readFileSync(path.join(__dirname, '..', 'app.js'), 'utf8');

/* 按标记抽取代码段 */
function slice(a, b) {
  const i = src.indexOf(a);
  if (i < 0) throw new Error('marker A not found: ' + a.slice(0, 30));
  const j = src.indexOf(b, i);
  if (j < 0) throw new Error('marker B not found: ' + b.slice(0, 30));
  return src.slice(i, j);
}

/* store 段：let STORE_QUOTA_WARNED → const TTS_OK */
const storeCode = slice('let STORE_QUOTA_WARNED', 'const TTS_OK');
/* md5 + 版本 + loadAudioIndex + audioFileFor：const _md5Cache → const _probeCache */
const md5VerCode = slice('const _md5Cache', 'const _probeCache');
const loadCode = slice('function loadAudioIndex(', 'const _probeCache');
const probeCode = slice('function audioFileFor(', 'function stopAudio(');
const importCode = slice('function importData(', 'const TTS_OK');

/* 动态取当前版本号，避免 app.js 升版本后单测硬编码失效 */
const VER = (src.match(/const AUDIO_INDEX_VERSION\s*=\s*(\d+)/) || [])[1];
if (!VER) throw new Error('AUDIO_INDEX_VERSION not found in app.js');

function makeSandbox(lsData, fetchImpl) {
  const ls = {
    getItem: k => (k in lsData ? lsData[k] : null),
    setItem: (k, v) => { lsData[k] = v; },
    removeItem: k => { delete lsData[k]; },
    key: i => Object.keys(lsData)[i] || null,
    get length() { return Object.keys(lsData).length; }
  };
  const sandbox = {
    console,
    localStorage: ls,
    fetch: fetchImpl || (() => Promise.reject(new Error('net down'))),
    setTimeout: () => {},
    clearTimeout: () => {},
    speechSynthesis: undefined,
    Audio: function () { return { play: () => Promise.resolve(), addEventListener: () => {} }; },
    document: { getElementById: () => null, createElement: () => ({ style: { cssText: '' }, appendChild() {} }), body: { appendChild() {} }, addEventListener: () => {} },
    navigator: { serviceWorker: null },
    location: { protocol: 'https:', hostname: 'localhost' },
    __warnings: [],
    ttsWarn: m => sandbox.__warnings.push(m),
  };
  sandbox.window = sandbox;
  return { sandbox, ls };
}

let pass = 0, total = 0;
function ok(name) { total++; pass++; console.log('  ✓', name); }
function fail(name, msg) { total++; console.log('  ✗', name, '-', msg); }

const loadSandboxCode = [
  'let AUDIO_INDEX = null, AUDIO_INDEX_FAILED = false, AUDIO_INDEX_LOADING = false;',
  'let PREVIEW_QUEUE = [], PREVIEW_IN_FLIGHT = false;',
  'const _probeCache = {};',
  'function flushPreviewQueue() {}',
  'function speak() {}',
  md5VerCode,
  storeCode,
  loadCode,
  probeCode,
  'this.loadAudioIndex = loadAudioIndex;',
  'this.getAUDIO_INDEX = () => AUDIO_INDEX;',
].join('\n');

(async () => {
  /* 测试 1：旧格式副本（纯对象）→ 作废 */
  {
    const { sandbox } = makeSandbox({ ep_audio_index: JSON.stringify({ "Hello, I'm Mike.": 'abc.mp3' }) });
    vm.createContext(sandbox);
    vm.runInContext(loadSandboxCode, sandbox);
    sandbox.loadAudioIndex();
    await new Promise(r => setTimeout(r, 30));
    if (sandbox.getAUDIO_INDEX() !== null) fail('旧格式副本作废', '不应被使用');
    else ok('旧格式副本作废');
  }

  /* 测试 2：版本匹配副本 {v:VER,data} → 可用 */
  {
    const data = { "Hello, I'm Mike.": '7cab8bdf54426f875a2700ea07f6f8c7.mp3' };
    const { sandbox } = makeSandbox({ ep_audio_index: JSON.stringify({ v: +VER, data }) });
    vm.createContext(sandbox);
    vm.runInContext(loadSandboxCode, sandbox);
    sandbox.loadAudioIndex();
    await new Promise(r => setTimeout(r, 30));
    const idx = sandbox.getAUDIO_INDEX();
    if (idx && idx["Hello, I'm Mike."] === '7cab8bdf54426f875a2700ea07f6f8c7.mp3') ok('版本匹配副本可用');
    else fail('版本匹配副本可用', '应被使用');
  }

  /* 测试 3：版本不匹配副本 → 作废 */
  {
    const data = { "Hello, I'm Mike.": 'abc.mp3' };
    const { sandbox } = makeSandbox({ ep_audio_index: JSON.stringify({ v: 1, data }) });
    vm.createContext(sandbox);
    vm.runInContext(loadSandboxCode, sandbox);
    sandbox.loadAudioIndex();
    await new Promise(r => setTimeout(r, 30));
    if (sandbox.getAUDIO_INDEX() !== null) fail('版本不匹配作废', '不应被使用');
    else ok('版本不匹配作废');
  }

  /* 测试 4：无副本 + 网络失败 → FAILED */
  {
    const { sandbox } = makeSandbox({});
    vm.createContext(sandbox);
    vm.runInContext(loadSandboxCode, sandbox);
    sandbox.loadAudioIndex();
    await new Promise(r => setTimeout(r, 30));
    if (sandbox.getAUDIO_INDEX() === null) ok('无副本+网络失败→FAILED');
    else fail('无副本+网络失败', '应为 null');
  }

  /* 测试 5：导入旧备份（数组）→ 还原为 {v,data} */
  {
    const { sandbox } = makeSandbox({});
    vm.createContext(sandbox);
    vm.runInContext([
      md5VerCode.split('function loadAudioIndex')[0],
      'function ttsWarn(){}',
      importCode,
      'this.importData = importData;',
      'this.md5 = md5;',
    ].join('\n'), sandbox);
    const oldBackup = { app: 'english-prep', version: 1, data: { audio_index: ["Hello, I'm Mike.", 'cat'] } };
    sandbox.importData(oldBackup);
    const saved = JSON.parse(sandbox.localStorage.getItem('ep_audio_index'));
    if (saved && saved.v === +VER && saved.data && saved.data["Hello, I'm Mike."] === sandbox.md5("Hello, I'm Mike.") + '.mp3') {
      ok('导入数组备份→版本包装');
    } else fail('导入数组备份', JSON.stringify(saved).slice(0, 80));
  }

  /* 测试 6：导入旧备份（纯对象）→ 还原为 {v,data} */
  {
    const { sandbox } = makeSandbox({});
    vm.createContext(sandbox);
    vm.runInContext([
      md5VerCode.split('function loadAudioIndex')[0],
      'function ttsWarn(){}',
      importCode,
      'this.importData = importData;',
      'this.md5 = md5;',
    ].join('\n'), sandbox);
    const oldBackup = { app: 'english-prep', version: 1, data: { audio_index: { cat: 'x.mp3' } } };
    sandbox.importData(oldBackup);
    const saved = JSON.parse(sandbox.localStorage.getItem('ep_audio_index'));
    if (saved && saved.v === +VER && saved.data && saved.data.cat === 'x.mp3') ok('导入对象备份→版本包装');
    else fail('导入对象备份', JSON.stringify(saved).slice(0, 80));
  }

  console.log(`\n${pass}/${total} 通过`);
  process.exit(pass === total ? 0 : 1);
})();