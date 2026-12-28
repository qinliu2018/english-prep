// SRS 间隔复习调度回归测试
// 目标：锁定「到期判断按日期序号比较（不补零 YYYY-M-D 不能字面比大小）」+「三档 box 转移」不回归。
// 做法：从 app.js 抽出真实的 dayKey / dayNum（纯函数）来跑日期断言；用源码契约断言锁定
//       reviewDue 走 dayNum、rateReview 的三档 box 转移表达式。退出码 0 全过 / 1 有硬失败。
const fs = require('fs');
const path = require('path');
const src = fs.readFileSync(path.join(__dirname, '..', 'app.js'), 'utf8');

let errors = [];
const fail = m => errors.push(m);
const pass = m => console.log('  ✓', m);

// ---- 从 app.js 抽真实 dayKey / dayNum（小且纯，按声明边界切）----
function extractDayFns() {
  const mk = src.match(/const dayKey = off => \{[\s\S]*?\n  \};/);
  const mn = src.match(/function dayNum\(s\) \{[\s\S]*?\n  \}/);
  if (!mk || !mn) { fail('未能从 app.js 抽出 dayKey / dayNum'); return null; }
  const body = mk[0].replace(/^const dayKey = /, 'var dayKey = ') + '\n' + mn[0];
  const f = new Function(body + '; return { dayKey: dayKey, dayNum: dayNum };');
  return f();
}

const fns = extractDayFns();
if (fns) {
  const { dayKey, dayNum } = fns;
  const today = dayKey(0);
  const todayN = dayNum(today);

  // 1) 不补零格式下的到期比较（历史 bug：字面字符串比大小会漏掉个位日的过期词）
  //    构造「本月 5 号」这样的过期日，验证 dayNum 判其为已到期；字面比较则会漏。
  const now = new Date();
  const d5 = new Date(now.getFullYear(), now.getMonth(), 5);
  // 只在该日确实在今天之前时测（避免月初 1-5 号时 5 号在未来）
  if (d5.getTime() < now.getTime()) {
    const due5 = d5.getFullYear() + '-' + (d5.getMonth() + 1) + '-' + d5.getDate(); // 不补零
    const litWrong = due5 <= today;          // 旧实现的字面比较
    const numRight = dayNum(due5) <= todayN; // 修复后的数值比较
    if (!numRight) fail(`dayNum 漏判过期：${due5} 应已到期`);
    pass(`dayNum 正确判 ${due5}（过期）为到期` + (litWrong === numRight ? '' : `（旧字面比较=${litWrong} 会漏）`));
  } else {
    pass('当前在月初，跳过个位日过期场景（改天自动覆盖）');
  }

  // 2) 未到期（明天）绝不能判为到期
  const tomorrow = dayKey(-1);
  if (dayNum(tomorrow) <= todayN) fail(`dayNum 误判未来 ${tomorrow} 为已到期`);
  else pass(`dayNum 正确判 ${tomorrow}（明天）为未到期`);

  // 3) 今天到期 = 到期
  if (!(dayNum(today) <= todayN)) fail('今天到期未判为到期');
  else pass('今天到期判为到期');

  // 4) 跨年：去年今天+1 天必已到期，今年未来月必未到期
  const lastYear = dayNum((now.getFullYear() - 1) + '-' + (now.getMonth() + 1) + '-' + now.getDate());
  if (!(lastYear <= todayN)) fail('去年的日期未判为已到期');
  else pass('去年同日判为已到期（跨年正确）');
  const nextYear = dayNum((now.getFullYear() + 1) + '-' + (now.getMonth() + 1) + '-' + now.getDate());
  if (nextYear <= todayN) fail('明年的日期误判为已到期');
  else pass('明年同日判为未到期（跨年正确）');

  // 5) 非法/空 dueDate → 0（视为最旧），但不能因此把「无 dueDate」当已到期泄漏（reviewDue 有 dueDate 非空前置）
  if (dayNum('') !== 0 || dayNum(null) !== 0) fail('dayNum 空值未归 0');
  else pass('dayNum 空值归 0');
}

// ---- 源码契约断言：reviewDue 必须走 dayNum 比较（防回退成字面字符串比）----
const dueFn = src.match(/function reviewDue\(\) \{[\s\S]*?\n  \}/);
if (!dueFn) fail('未找到 reviewDue 函数');
else {
  if (!/dayNum\(m\[k\]\.dueDate\)\s*<=\s*today/.test(dueFn[0]))
    fail('reviewDue 未按 dayNum 数值比较 dueDate（疑似回退成字符串比较，个位日会漏到期）');
  else pass('reviewDue 使用 dayNum 数值比较 dueDate');
  if (!/dueDate\s*&&/.test(dueFn[0]))
    fail('reviewDue 未对空 dueDate 做前置过滤（无 dueDate 的旧记录会被误纳入）');
  else pass('reviewDue 过滤空 dueDate');
}

// ---- 源码契约断言：rateReview 三档 box 转移 ----
const rr = src.match(/function rateReview\(type, en, zh, rating\) \{[\s\S]*?\n  \}/);
if (!rr) fail('未找到 rateReview 函数');
else {
  const b = rr[0];
  if (!/forget[\s\S]{0,40}?it\.box\s*=\s*0/.test(b))
    fail('「忘了」未把 box 归 0（应立即再排）');
  else pass('「忘了」box 归 0');
  if (!/unsure[\s\S]{0,80}?Math\.max\(\(it\.box\s*\|\|\s*0\)\s*-\s*1,\s*1\)/.test(b))
    fail('「不确定」未按「降一格、底 1」调度（疑似回退成一律归 box1，会清掉高 box 词的间隔进度）');
  else pass('「不确定」降一格（底 1），不硬清零');
  if (!/Math\.min\(\(it\.box\s*\|\|\s*0\)\s*\+\s*1,\s*5\)/.test(b))
    fail('「会」未按「升一格、顶 5」调度');
  else pass('「会」升一格（顶 5）');
}

// ---- REVIEW_INTERVALS 间隔表 ----
const iv = src.match(/const REVIEW_INTERVALS = (\[[^\]]*\])/);
if (!iv) fail('未找到 REVIEW_INTERVALS');
else {
  const arr = eval(iv[1]);
  if (!Array.isArray(arr) || arr.length < 6) fail('REVIEW_INTERVALS 长度异常');
  else if (arr.some((v, i) => i > 0 && v <= arr[i - 1])) fail('REVIEW_INTERVALS 非递增');
  else pass(`REVIEW_INTERVALS 递增：${arr.join(',')}`);
}

console.log('\n=== SRS 调度测试 ===');
if (errors.length) {
  console.log('❌ ' + errors.length + ' 处失败：');
  errors.forEach(e => console.log('  -', e));
  process.exit(1);
}
console.log('✅ SRS 调度全部通过');
