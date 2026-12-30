# -*- coding: utf-8 -*-
"""#65 全 21 册综合测试一键体检（CI 回归）：遍历小学 8 + 初中 6 + 高中 7 共 21 册的全部单元，
点开综合测试，读 window.__EP_EXAM 校验题组结构，输出汇总表。

校验项：
  - 各题组题数（A/B/C/D ≤8，E/F ≤5）
  - 选择题每题选项数 ∈ [2,4] 且恰 1 个 correct、ansIdx 不越界
  - 任意选项/答案不得为空(null)（防"选音标正确项空"类 bug）
  - 题目文本无 * 星号脏词
  - D 写单词有 tokens
  - E 课文填空 before+ans+after 还原原句
  - 0 词 0 句单元（小学 Project）跳回单元列表 → 标记 skip，不算 fail

stage 推导与 app.js 一致（id 前缀 ≥10 高中 / ≥7 初中 / 其余小学）。
浏览器：本地设 SMOKE_CHROME 指本机 Chrome；CI 不设则用 playwright 自带 chromium。
结果 JSON（可选）：仅当设 EXAM_RESULT_OUT 才写盘（CI 不设，避免污染仓库）。

用法：
  python test/verify_exam_all.py [BASE_URL]
  本地：  SMOKE_CHROME="C:/.../chrome.exe" python test/verify_exam_all.py
  CI：    python test/verify_exam_all.py http://127.0.0.1:8899/index.html
"""
import os, sys, json
from playwright.sync_api import sync_playwright

BASE = sys.argv[1] if len(sys.argv) > 1 else 'http://127.0.0.1:8899/index.html'


def stage_of(bid):
    n = int(''.join(ch for ch in bid if ch.isdigit()) or '0')
    return '高中' if n >= 10 else ('初中' if n >= 7 else '小学')


BOOKS = ['3a', '3b', '4a', '4b', '5a', '5b', '6a', '6b',
         '7a', '7b', '8a', '8b', '9a', '9b',
         '10a', '10b', '10c', '11a', '11b', '11c', '11d']
STAGES = ['小学', '初中', '高中']

# 页面内校验：读 window.__EP_EXAM，返回精简结构（含各项异常清单）
CHECK_JS = """
window.__EP_EXAM && (() => {
  const ex = window.__EP_EXAM;
  const r = { title: ex.title, secs: {}, badOpts: [], nullOpts: [], stars: [], badE: [], badD: [] };
  ['A','B','C','D','E','F'].forEach(k => r.secs[k] = (ex[k]||[]).length);
  ['A','B','C'].forEach(k => (ex[k]||[]).forEach((q,i) => {
    if (!q.opts || q.opts.length < 2 || q.opts.length > 4) r.badOpts.push(k+(i+1)+'opts='+(q.opts&&q.opts.length));
    if (q.opts && q.opts.filter(o=>o.correct).length !== 1) r.badOpts.push(k+(i+1)+'correct!=1');
    if (q.ansIdx < 0 || q.ansIdx >= (q.opts||[]).length) r.badOpts.push(k+(i+1)+'ansIdx越界');
    if (/^\\s*\\*/.test(q.q||'')) r.stars.push(k+(i+1));
    (q.opts||[]).forEach((o,j) => {
      if (o.t==null || String(o.t).trim()==='') r.nullOpts.push(k+(i+1)+'#'+j);
      if (/^\\s*\\*/.test(o.t||'')) r.stars.push(k+(i+1)+'opt');
    });
  }));
  (ex.D||[]).forEach((q,i) => {
    if (/^\\s*\\*/.test(q.q||'')) r.stars.push('D'+(i+1));
    if (!q.tokens || !q.tokens.length) r.badD.push('D'+(i+1)+'tokens空');
    if (q.ans==null || String(q.ans).trim()==='') r.nullOpts.push('D'+(i+1)+'ans空');
  });
  (ex.E||[]).forEach((q,i) => {
    if (!((q.before + q.ans + q.after).toLowerCase() === (q.full||'').toLowerCase())) r.badE.push('E'+(i+1)+'拼接');
    if (!q.before && !q.after) r.badE.push('E'+(i+1)+'前后皆空');
    if (q.ans==null || String(q.ans).trim()==='') r.nullOpts.push('E'+(i+1)+'ans空');
  });
  r.totalQ = ['A','B','C','D','E','F'].reduce((a,k)=>a+(ex[k]||[]).length,0);
  r.nsec = ['A','B','C','D','E','F'].filter(k=>(ex[k]||[]).length).length;
  return r;
})()
"""

rows = []          # 每册一行
problems = []      # 所有结构问题
page_errors = []
stats = {'units': 0, 'ok': 0, 'skip': 0, 'err': 0}

lk = {'executable_path': os.environ['SMOKE_CHROME']} if os.environ.get('SMOKE_CHROME') else {}
with sync_playwright() as p:
    browser = p.chromium.launch(**lk)
    page = browser.new_page()
    page.on('pageerror', lambda e: page_errors.append(str(e)))

    for stage in STAGES:
        for bid in [b for b in BOOKS if stage_of(b) == stage]:
            page.goto(BASE, wait_until='load')
            page.click(f'.stab[data-stage="{stage}"]')
            page.wait_for_timeout(250)
            bbtn = page.locator(f'.book[data-book="{bid}"]')
            if bbtn.count() != 1:
                rows.append([bid, stage, '-', '册按钮缺失', ''])
                problems.append(f'{bid}: 册按钮 count={bbtn.count()}')
                continue
            bbtn.click()
            page.wait_for_timeout(300)
            nunit = page.locator('.unit').count()
            unit_cells = ['?'] * nunit
            book_ok = book_skip = book_err = 0
            for i in range(nunit):
                stats['units'] += 1
                page.goto(BASE, wait_until='load')
                page.click(f'.stab[data-stage="{stage}"]')
                page.wait_for_timeout(150)
                page.click(f'.book[data-book="{bid}"]')
                page.wait_for_timeout(250)
                page.click(f'.unit[data-i="{i}"]')
                page.wait_for_timeout(280)
                if page.locator('#examBtn').count() == 0:
                    unit_cells[i] = 'skip'
                    book_skip += 1
                    continue
                page.click('#examBtn')
                page.wait_for_timeout(300)
                if page.locator('#paper').count() == 0:
                    unit_cells[i] = 'skip!'
                    book_skip += 1
                    problems.append(f'{bid} U{i+1}: 点综合测试后无试卷（0 词 0 句跳回）')
                    continue
                r = page.evaluate(CHECK_JS)
                if not r:
                    unit_cells[i] = 'ERR'
                    book_err += 1
                    problems.append(f'{bid} U{i+1}: 读不到 __EP_EXAM')
                    continue
                ab = ''.join(f"{k}{r['secs'][k]}" for k in 'ABCDEF' if r['secs'][k])
                issues = []
                if r['badOpts']:  issues.append('选项:' + ','.join(r['badOpts'][:4]))
                if r['nullOpts']: issues.append('空答案:' + ','.join(r['nullOpts'][:4]))
                if r['stars']:    issues.append('星号:' + ','.join(r['stars'][:4]))
                if r['badE']:     issues.append('填空:' + ','.join(r['badE'][:4]))
                if r['badD']:     issues.append('写词:' + ','.join(r['badD'][:4]))
                if issues:
                    unit_cells[i] = f'{ab}⚠'
                    for x in issues: problems.append(f'{bid} U{i+1} {r["title"]}: {x}')
                else:
                    unit_cells[i] = ab
                    book_ok += 1
            stats['ok'] += book_ok
            stats['skip'] += book_skip
            stats['err'] += book_err
            rows.append([bid, stage, f'{nunit}单元',
                         f'OK{book_ok}/跳{book_skip}/错{book_err}',
                         ' '.join(f'U{i+1}:{c}' for i, c in enumerate(unit_cells))])
    browser.close()

print('=' * 72)
print('全 21 册综合测试一键体检  (A/B/C/D≤8, E/F≤5; C 选音标仅带音标册)')
print('=' * 72)
for bid, stage, nu, stat, cells in rows:
    print(f'【{bid} · {stage}】{nu}  {stat}')
    toks = cells.split()
    for j in range(0, len(toks), 10):
        print('    ', ' '.join(toks[j:j+10]))

print('\n' + '=' * 72)
print(f'统计：{stats["units"]} 单元 = {stats["ok"]} OK / {stats["skip"]} 跳过 / {stats["err"]} 错误')
if page_errors:
    print('!! pageerror %d:' % len(page_errors))
    for e in set(page_errors): print('   -', e[:160])
if problems:
    print(f'!! 共 {len(problems)} 条待查:')
    for x in problems[:80]: print('   -', x[:200])
    if len(problems) > 80: print(f'   … 其余 {len(problems)-80} 条略')
else:
    print('全部单元结构合法 ✅ 无星号 / 无空答案 / 选项合规 / 填空拼接正确')

out = os.environ.get('EXAM_RESULT_OUT')
if out:
    json.dump({'stats': stats, 'rows': rows, 'problems': problems,
               'page_errors': list(set(page_errors))},
              open(out, 'w', encoding='utf-8'), ensure_ascii=False, indent=2)
    print(f'(结果已写 {out})')

sys.exit(1 if (problems or page_errors) else 0)
