# -*- coding: utf-8 -*-
"""#47 专门验证新补录的 7b/8b/9b 三本初中下册：册→单元列表→单词卡渲染 + 音频索引覆盖。"""
import os, sys, json
from playwright.sync_api import sync_playwright

BASE = sys.argv[1] if len(sys.argv) > 1 else 'http://127.0.0.1:8899/index.html'
errors, passed = [], []

def check(name, cond, detail=''):
    (passed if cond else errors).append(name + ('：' + str(detail) if detail else ''))

# 音频索引覆盖（磁盘）
ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
idx = json.load(open(os.path.join(ROOT, 'audio', 'index.json'), encoding='utf-8'))
import hashlib
import os as _os
def audio_ok(t):
    f = hashlib.md5(t.encode('utf-8')).hexdigest() + '.mp3'
    return _os.path.exists(_os.path.join(ROOT, 'audio', f))

probe_words = {'7b': ['palace', 'town', 'France'], '8b': ['used to', 'roller coaster', 'manners'],
               '9b': ['Mars', 'Chinese knot', 'interplanetary']}
for b, ws in probe_words.items():
    for w in ws:
        check(f'{b} 音频[{w}]', w in idx and audio_ok(w), idx.get(w))

BOOKS = {'7b': 8, '8b': 8, '9b': 4}
with sync_playwright() as p:
    lk = {}
    if os.environ.get('SMOKE_CHROME'):
        lk['executable_path'] = os.environ['SMOKE_CHROME']
    browser = p.chromium.launch(**lk)
    page = browser.new_page()
    page.on('pageerror', lambda e: errors.append('pageerror: %s' % e))
    page.goto(BASE, wait_until='networkidle')

    for bid, nunit in BOOKS.items():
        page.goto(BASE, wait_until='networkidle')
        page.click('.stab[data-stage="初中"]')   # 7b/8b/9b 在初中 tab
        page.wait_for_timeout(250)
        bbtn = page.locator(f'.book[data-book="{bid}"]')
        check(f'{bid} 册按钮', bbtn.count() == 1)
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
        # 最后一个单元（点 unit 会导航走，需重新进单元列表再点）
        page.goto(BASE, wait_until='networkidle')
        page.click('.stab[data-stage="初中"]')
        page.wait_for_timeout(200)
        page.click(f'.book[data-book="{bid}"]')
        page.wait_for_timeout(250)
        page.click(f'.unit[data-i="{nunit-1}"]')
        page.wait_for_timeout(300)
        wen2 = (page.text_content('.wen') or '').strip()
        check(f'{bid} U{nunit} 单词en', bool(wen2), wen2)

    browser.close()

print('=== 7b/8b/9b 验证 ===')
for s in passed:
    print('  ✓', s)
if errors:
    print('!! %d 失败:' % len(errors))
    for e in errors:
        print('   -', e[:200])
    sys.exit(1)
print('全部通过 ✅')
