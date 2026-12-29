// README 数字自动化：从 data.js + audio/index.json 算权威数字，校验/回写 README 全局统计行。
// 用法：
//   node tools/update-readme-stats.js          # 校验模式：README 全局数字与 data.js 不符则退出码 1（CI 用它当漂移检查）
//   node tools/update-readme-stats.js --apply  # 回写 README 全局数字行（L78 册/词/句 + 发音行音频条数）
// 只管「全局统计行」；逐册表（每册词/句数）随换书时手工同步，脚本不碰，避免正则误伤表格。
'use strict';
const fs = require('fs');
const path = require('path');
const ROOT = path.join(__dirname, '..');

// ---- 从 data.js 结构化取数（eval，不靠正则漏抓）----
const src = fs.readFileSync(path.join(ROOT, 'data.js'), 'utf8');
let BOOKS, HOMEWORK;
eval(src.replace(/\bconst\s+(BOOKS|HOMEWORK)\s*=/g, '$1 ='));

let words = 0, sentences = 0, books = 0;
for (const b of BOOKS) {
  if (!b.ready) continue;
  books++;
  for (const u of (b.units || [])) {
    for (const w of (u.words || [])) words++;
    for (const s of (u.sentences || [])) sentences++;
  }
}
const idx = JSON.parse(fs.readFileSync(path.join(ROOT, 'audio', 'index.json'), 'utf8'));
const audio = Object.keys(idx).length;

// ---- 从 README 提取当前全局数字 ----
const rdPath = path.join(ROOT, 'README.md');
let rd = fs.readFileSync(rdPath, 'utf8');
const mBook = rd.match(/\*\*(\d+)\s*册\*\*/);
const mWS = rd.match(/\*\*(\d+)\s*词\s*\/\s*(\d+)\s*句\*\*/);
const mAudio = rd.match(/`audio\/` 目录，(\d+)\s*条/);
const cur = {
  books: mBook ? +mBook[1] : null,
  words: mWS ? +mWS[1] : null,
  sents: mWS ? +mWS[2] : null,
  audio: mAudio ? +mAudio[1] : null,
};

console.log('权威（data.js/audio）: %d 册 / %d 词 / %d 句 / %d 音频', books, words, sentences, audio);
console.log('README 当前            : %s 册 / %s 词 / %s 句 / %s 音频', cur.books, cur.words, cur.sents, cur.audio);

const drift = [
  [ '册数', cur.books, books ],
  [ '词数', cur.words, words ],
  [ '句数', cur.sents, sentences ],
  [ '音频条数', cur.audio, audio ],
];
const bad = drift.filter(([, c, t]) => c !== t);

const apply = process.argv.includes('--apply');
if (bad.length) {
  if (!apply) {
    console.log('\n!! README 全局数字与 data.js 不符：');
    for (const [k, c, t] of bad) console.log('   %s: README=%s 实际=%s', k, c, t);
    console.log('   运行  node tools/update-readme-stats.js --apply  回写');
    process.exit(1);
  }
  // 每处回写：先确认匹配到（防正则失配误伤），再 replaceAll 成确定性字符串
  const rep = (re, repl, key) => {
    if (!re.test(rd)) { console.error('!! 未匹配到 %s 行，未改动，请人工核对', key); process.exit(2); }
    rd = rd.replace(re, repl);
  };
  if (cur.books !== books) rep(/\*\*\d+\s*册\*\*/, `**${books} 册**`, '册');
  if (cur.words !== words || cur.sents !== sentences)
    rep(/\*\*\d+\s*词\s*\/\s*\d+\s*句\*\*/, `**${words} 词 / ${sentences} 句**`, '词/句');
  if (cur.audio !== audio)
    rep(/(`audio\/` 目录，)\d+(\s*条)/, `$1${audio}$2`, '音频');
  fs.writeFileSync(rdPath, rd, 'utf8');
  console.log('\n已回写 README 全局数字。');
} else if (apply) {
  console.log('\nREADME 全局数字已一致，无需改动。');
} else {
  console.log('\n✅ README 全局数字与 data.js 一致。');
}
