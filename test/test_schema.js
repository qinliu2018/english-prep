// data.js schema 回归测试
// 目标：防止「IPA 级联错位」「en 字段混入音标/中文」「ready 册空壳」「结构缺字段」这类 bug 回归。
// 用 node eval 结构化读取（不靠引号正则——曾误判 4b 双引号写法为空壳）。
// 退出码：0 全过；1 有硬失败。
const fs = require('fs');
const path = require('path');
const src = fs.readFileSync(path.join(__dirname, '..', 'data.js'), 'utf8');

let errors = [];
let warns = [];
const fail = (msg) => errors.push(msg);
const warn = (msg) => warns.push(msg);

// ---- eval 结构化（去掉 const 前缀让其成为可访问变量）----
let BOOKS, HOMEWORK;
try {
  eval(src.replace(/\bconst\s+(BOOKS|HOMEWORK)\s*=/g, '$1 ='));
} catch (e) {
  console.error('❌ data.js eval 失败（语法错误？）：', e.message);
  process.exit(1);
}

if (!Array.isArray(BOOKS) || BOOKS.length === 0) {
  console.error('❌ BOOKS 不是非空数组');
  process.exit(1);
}

// ---- IPA 专属字符集（正常英语单词绝不含这些；合法斜杠词 sth/sb/on 也不含）----
const IPA_CHARS = /[ˈˌːˑæɒɜəɪʊʌɔθðʃʒŋɾɫ˞]/;
// 结尾词性（n/v/vt/vi/adj/adv/prep/conj/pron/num/int/art.）；带 " (= 注释" 的是一词多义有意格式，放行
const POS_TAIL = /\b(n|v|vt|vi|adj|adv|prep|conj|pron|num|int|art)\.\s*(\(=.*?\))?\s*$/;

function checkWord(bid, uid, w) {
  const en = (w.en || '').trim();
  if (!en) return fail(`${bid}/${uid} word.en 为空`);
  if (IPA_CHARS.test(en)) fail(`${bid} en 混入 IPA 字符: ${en}`);
  if (/[一-龥]/.test(en)) fail(`${bid} en 混入中文: ${en}`);
  // 结尾词性但**无** " (= " 注释 → 解析残留违例；带注释的是一词多义格式，放行
  const m = en.match(POS_TAIL);
  if (m && !/\(=\s/.test(en)) fail(`${bid} en 结尾词性残留(无注释): ${en}`);
  if (w.zh === undefined) warn(`${bid} word 缺 zh: ${en}`);
}

function checkSent(bid, uid, s, label) {
  const en = (s.en || '').trim();
  if (!en) fail(`${bid}/${uid} ${label} 的 en 为空`);
  if (IPA_CHARS.test(en)) fail(`${bid} ${label} 混入 IPA 字符: ${en}`);
  if (/[一-龥]/.test(en)) fail(`${bid} ${label} 混入中文: ${en}`);
}

/* 单元内重复词检测：单词卡 renderWords 直接遍历 u.words 不过滤，
   同一 en 在单元内出现两次，学员翻卡就会看到重复。
   - 同词同义（zh 也相同）→ fail，基本是录入错误；
   - 同词不同义（zh 不同）→ warn，一词多义合法保留，留痕即可。 */
function checkDupInUnit(bid, uid, words) {
  const seen = new Map();
  (words || []).forEach(w => {
    const k = (w.en || '').trim().toLowerCase();
    if (!k) return;
    if (seen.has(k)) {
      const first = seen.get(k);
      if ((first.zh || '').trim() === (w.zh || '').trim()) {
        fail(`${bid}/${uid} 重复词（同词同义，疑似录入错误）: ${w.en}`);
      } else {
        warn(`${bid}/${uid} 一词多义（已保留）: ${w.en}`);
      }
    } else {
      seen.set(k, w);
    }
  });
}

let readyCount = 0, offCount = 0;
BOOKS.forEach(b => {
  // 结构：id / name / ready / units
  if (!b.id) fail('存在无 id 的册');
  if (!b.name) fail(`${b.id} 缺 name`);
  if (typeof b.ready !== 'boolean') fail(`${b.id} ready 非布尔值: ${b.ready}`);
  if (!Array.isArray(b.units) || b.units.length === 0) {
    if (b.ready) fail(`${b.id} 是 ready 但 units 为空（空壳册）`);
    offCount++;
    return;
  }
  let w = 0, s = 0, p = 0;
  b.units.forEach((u, i) => {
    if (!u.title) fail(`${b.id} unit[${i}] 缺 title`);
    const uid = u.title || i;
    (u.words || []).forEach(x => { checkWord(b.id, uid, x); w++; });
    checkDupInUnit(b.id, uid, u.words);
    (u.sentences || []).forEach(x => { checkSent(b.id, uid, x, 'sentence'); s++; });
    (u.phrases || []).forEach(x => { checkSent(b.id, uid, x, 'phrase'); p++; });
  });
  if (b.ready) {
    readyCount++;
    const total = w + s + p;
    if (total === 0) fail(`${b.id} ready 但无任何词/句/短语（空壳册）`);
    else if (total < 50) warn(`${b.id} ready 但内容偏少（total=${total}），请确认是否占位`);
  } else {
    offCount++;
  }
});

// HOMEWORK（可选，存在时做基本结构校验）
if (HOMEWORK !== undefined) {
  if (!Array.isArray(HOMEWORK)) fail('HOMEWORK 不是数组');
  else HOMEWORK.forEach((h, i) => {
    if (typeof h === 'object' && h) {
      (h.units || []).forEach((u, j) => {
        (u.words || []).forEach(x => checkWord('HW' + i, (u.title || j) + '', x));
      });
    }
  });
}

// ---- 输出 ----
console.log(`数据规模: ${BOOKS.length} 册（ready ${readyCount} / 占位 ${offCount}）`);
warns.forEach(m => console.warn('  ⚠️ ' + m));
if (errors.length === 0) {
  console.log('✅ schema 校验通过：无硬错误' + (warns.length ? `（${warns.length} 条软告警）` : ''));
  process.exit(0);
} else {
  errors.forEach(m => console.error('  ❌ ' + m));
  console.error(`❌ schema 校验失败：${errors.length} 处硬错误`);
  process.exit(1);
}
