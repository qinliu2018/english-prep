# -*- coding: utf-8 -*-
"""#48/#49 验证新插入的 5a + 整册换新的 6a：册按钮→单元数→单词卡→跟读句→音频覆盖。
小学 tab。每本应 10 个 unit（8 Unit + 2 Project，Project 空词表）。"""
import os, sys, json, hashlib
from playwright.sync_api import sync_playwright

BASE = sys.argv[1] if len(sys.argv) > 1 else 'http://127.0.0.1:8899/index.html'
ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
errors, passed = [], []


def check(name, cond, detail=''):
    (passed if cond else errors).append(name + ('：' + str(detail) if detail else ''))


idx = json.load(open(os.path.join(ROOT, 'audio', 'index.json'), encoding='utf-8'))
def audio_ok(t):
    return os.path.exists(os.path.join(ROOT, 'audio', hashlib.md5(t.encode('utf-8')).hexdigest() + '.mp3'))

# 抽样音频覆盖（5a/6a 各取几词 + 一句）
probe = {'5a': ['habit', 'healthy', 'festival', 'mooncake', "Hello, Aunt Alice."],
         '6a': ['honesty', 'recycle', 'technology', 'high-speed train', "What a smart robot! How smart!"]}
for b, ws in probe.items():
    for w in ws:
        check(f'{b} 音频[{w}]', w in idx and audio_ok(w), idx.get(w))

BOOKS = {'5a': 10, '6a': 10}
with sync_playwright() as p:
    lk = {'executable_path': os.environ['SMOKE_CHROME']} if os.environ.get('SMOKE_CHROME') else {}
    browser = p.chromium.launch(**lk)
    page = browser.new_page()
    page.on('pageerror', lambda e: errors.append('pageerror: %s' % e))
    page.goto(BASE, wait_until='networkidle')
    for bid, nunit in BOOKS.items():
        page.goto(BASE, wait_until='networkidle')
        page.click('.stab[data-stage="小学"]')
        page.wait_for_timeout(250)
        bbtn = page.locator(f'.book[data-book="{bid}"]')
        check(f'{bid} 册按钮', bbtn.count() == 1, f'{bbtn.count()}')
        if bbtn.count() == 0:
            continue
        bbtn.click()
        page.wait_for_timeout(250)
        units = page.locator('.unit').count()
        check(f'{bid} 单元数', units == nunit, f'{units}/{nunit}')
        # 第一单元单词卡
        page.click('.unit[data-i="0"]')
        page.wait_for_timeout(300)
        wen = (page.text_content('.wen') or '').strip()
        wzh = (page.text_content('.wzh') or '').strip()
        check(f'{bid} U1 单词en', bool(wen), wen)
        check(f'{bid} U1 单词zh', bool(wzh), wzh)
        # 跟读句
        page.click('.tab[data-t="sent"]')
        page.wait_for_timeout(300)
        sents = page.locator('.sent[data-i]').count()
        check(f'{bid} U1 跟读句', sents > 0, f'{sents} 条')
        # 最后一个有词的真实单元 = Unit 8 (index 7)；Project 空词表不作断言
        page.goto(BASE, wait_until='networkidle')
        page.click('.stab[data-stage="小学"]')
        page.wait_for_timeout(200)
        page.click(f'.book[data-book="{bid}"]')
        page.wait_for_timeout(250)
        page.click(f'.unit[data-i="7"]')
        page.wait_for_timeout(300)
        wen8 = (page.text_content('.wen') or '').strip()
        check(f'{bid} U8 单词en', bool(wen8), wen8)

    browser.close()

print('=== 5a/6a 验证 ===')
for s in passed:
    print('  ✓', s)
if errors:
    print('!! %d 失败:' % len(errors))
    for e in errors:
        print('   -', e[:200])
    sys.exit(1)
print('全部通过 ✅')
