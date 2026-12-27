/* store.set 配额溢出处理单测（node 环境模拟 localStorage） */
'use strict';
const fs = require('fs');
const vm = require('vm');

/* 从 app.js 抽取 store 相关代码段（store 定义 + ttsWarn 桩） */
function extractStoreCode() {
  const path = require('path');
  const src = fs.readFileSync(path.join(__dirname, '..', 'app.js'), 'utf8');
  // 抽取 let STORE_QUOTA_WARNED 到 store 定义结束
  const start = src.indexOf('let STORE_QUOTA_WARNED');
  const endMarker = 'const TTS_OK';
  const end = src.indexOf(endMarker);
  if (start < 0 || end < 0) throw new Error('extract markers not found');
  return src.slice(start, end);
}

function makeSandbox(opts) {
  const warnings = [];
  const sandbox = {
    console,
    document: {
      getElementById: () => null,
      createElement: () => ({ style: { cssText: '' }, appendChild() {} }),
      body: { appendChild() {} }
    },
    setTimeout: (fn) => { /* 不执行定时器 */ },
    ttsWarn: (msg) => { warnings.push(msg); },
    __warnings: warnings,
    __opts: opts
  };
  return vm.createContext(sandbox);
}

function runTest(name, fn) {
  try {
    fn();
    console.log('  ✅ ' + name);
    return true;
  } catch (e) {
    console.log('  ❌ ' + name + ': ' + e.message);
    return false;
  }
}

/* 模拟 localStorage：可配置容量、可注入失败 */
function makeLocalStorage(capacity, failAfter) {
  const data = {};
  let used = 0;
  let calls = 0;
  return {
    getItem: (k) => (k in data ? data[k] : null),
    setItem: (k, v) => {
      calls++;
      if (failAfter != null && calls > failAfter) {
        const err = new Error('quota exceeded');
        err.name = 'QuotaExceededError';
        err.code = 22;
        throw err;
      }
      const size = (k + v).length * 2; /* UTF-16 */
      if (used + size > capacity) {
        const err = new Error('quota exceeded');
        err.name = 'QuotaExceededError';
        err.code = 22;
        throw err;
      }
      if (k in data) used -= (k + data[k]).length * 2;
      data[k] = v;
      used += size;
    },
    removeItem: (k) => {
      if (k in data) { used -= (k + data[k]).length * 2; delete data[k]; }
    },
    get length() { return Object.keys(data).length; },
    key: (i) => Object.keys(data)[i] || null,
    _used: () => used,
    _calls: () => calls
  };
}

const storeCode = extractStoreCode();
let pass = 0, total = 0;

/* 测试 1：正常写入成功 */
total++;
if (runTest('正常写入成功', () => {
  const sb = makeSandbox();
  sb.localStorage = makeLocalStorage(100000);
  vm.runInContext(storeCode + '\nthis.store = store;', sb);
  const ok = sb.store.set('test', { a: 1 });
  if (ok !== true) throw new Error('set 应返回 true');
  if (sb.localStorage.getItem('ep_test') !== '{"a":1}') throw new Error('值未写入');
  if (sb.__warnings.length !== 0) throw new Error('不应有告警');
})) pass++;

/* 测试 2：配额溢出 → 删音频索引副本重试成功 */
total++;
if (runTest('配额溢出→删副本重试成功', () => {
  const sb = makeSandbox();
  const ls = makeLocalStorage(100000);
  sb.localStorage = ls;
  vm.runInContext(storeCode + '\nthis.store = store;', sb);
  /* 先塞音频索引副本占空间 */
  sb.localStorage.setItem('ep_audio_index', 'x'.repeat(20000));
  /* 注入：第一次 setItem('ep_test') 抛配额错；removeItem 后再 setItem('ep_test') 成功 */
  let firstCall = true;
  const origSet = ls.setItem.bind(ls);
  ls.setItem = (k, v) => {
    if (k === 'ep_test' && firstCall) {
      firstCall = false;
      const err = new Error('quota'); err.name = 'QuotaExceededError'; err.code = 22;
      throw err;
    }
    return origSet(k, v);
  };
  const ok = sb.store.set('test', { a: 1 });
  if (ok !== true) throw new Error('重试后应成功');
  if (sb.localStorage.getItem('ep_audio_index') !== null) throw new Error('音频索引副本应被删除');
  if (sb.localStorage.getItem('ep_test') !== '{"a":1}') throw new Error('值应写入');
  if (sb.__warnings.length !== 0) throw new Error('重试成功不应告警');
})) pass++;

/* 测试 3：配额溢出且重试仍失败 → 告警一次 */
total++;
if (runTest('配额溢出且重试失败→告警', () => {
  const sb = makeSandbox();
  const ls = makeLocalStorage(100000);
  sb.localStorage = ls;
  vm.runInContext(storeCode + '\nthis.store = store;', sb);
  /* 让所有 setItem 都抛配额错误 */
  ls.setItem = () => { const err = new Error('quota'); err.name = 'QuotaExceededError'; err.code = 22; throw err; };
  const ok1 = sb.store.set('test1', { a: 1 });
  const ok2 = sb.store.set('test2', { b: 2 });
  if (ok1 !== false || ok2 !== false) throw new Error('应返回 false');
  if (sb.__warnings.length !== 1) throw new Error('告警应只出现一次，实际 ' + sb.__warnings.length);
  if (!/存储空间不足/.test(sb.__warnings[0])) throw new Error('告警内容不对: ' + sb.__warnings[0]);
})) pass++;

/* 测试 4：写入成功后撤销告警标记 */
total++;
if (runTest('写入成功撤销告警标记', () => {
  const sb = makeSandbox();
  const ls = makeLocalStorage(100000);
  sb.localStorage = ls;
  vm.runInContext(storeCode + '\nthis.store = store;', sb);
  /* 第一次失败 */
  ls.setItem = () => { const err = new Error('quota'); err.name = 'QuotaExceededError'; err.code = 22; throw err; };
  sb.store.set('test1', { a: 1 });
  if (sb.__warnings.length !== 1) throw new Error('应先告警一次');
  /* 恢复写入能力 */
  const data = {};
  ls.setItem = (k, v) => { data[k] = v; };
  ls.getItem = (k) => (k in data ? data[k] : null);
  ls.removeItem = (k) => { delete data[k]; };
  const ok = sb.store.set('test2', { b: 2 });
  if (ok !== true) throw new Error('恢复后应成功');
  /* 再次失败应再告警（标记已撤销） */
  ls.setItem = () => { const err = new Error('quota'); err.name = 'QuotaExceededError'; err.code = 22; throw err; };
  sb.store.set('test3', { c: 3 });
  if (sb.__warnings.length !== 2) throw new Error('撤销后应能再告警，实际 ' + sb.__warnings.length);
})) pass++;

/* 测试 5：非配额错误（如隐私模式安全错误）不触发恢复/告警 */
total++;
if (runTest('非配额错误不触发恢复', () => {
  const sb = makeSandbox();
  const ls = makeLocalStorage(100000);
  sb.localStorage = ls;
  vm.runInContext(storeCode + '\nthis.store = store;', sb);
  ls.setItem = () => { const err = new Error('security'); err.name = 'SecurityError'; throw err; };
  const ok = sb.store.set('test', { a: 1 });
  if (ok !== false) throw new Error('应返回 false');
  if (sb.__warnings.length !== 0) throw new Error('非配额错误不应告警');
})) pass++;

console.log(`\n${pass}/${total} 通过`);
process.exit(pass === total ? 0 : 1);
