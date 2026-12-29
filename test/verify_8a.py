# -*- coding: utf-8 -*-
"""#61 验证 8a 换 2026 新版后：册按钮→单元数→单词卡(含音标)→跟读句→音频覆盖。初中 tab。"""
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

# 8a 新版特有词/短语/跟读句探针（旧版没有的）
probe = ['ecosystem', 'handyman', 'polar bear', 'carbon dioxide',
         "What do you think makes good friends, boys and girls?"]
for w in probe:
    check(f'8a 音频[{w}]', w in idx and audio_ok(w), idx.get(w))

with sync_playwright() as p:
    lk = {'executable_path': os.environ['SMOKE_CHROME']} if os.environ.get('SMOKE_CHROME') else {}
    browser = p.chromium.launch(**lk)
    page = browser.new_page()
    page.on('pageerror', lambda e: errors.append('pageerror: %s' % e))
    page.goto(BASE, wait_until='networkidle')
    page.click('.stab[data-stage="初中"]')
    page.wait_for_timeout(250)
    bbtn = page.locator('.book[data-book="8a"]')
    check('8a 册按钮', bbtn.count() == 1, f'{bbtn.count()}')
    bbtn.click()
    page.wait_for_timeout(250)
    units = page.locator('.unit').count()
    check('8a 单元数', units == 8, f'{units}/8')
    # U1 单词卡（应含音标：新版 friendship 带 IPA）
    page.click('.unit[data-i="0"]')
    page.wait_for_timeout(300)
    wen = (page.text_content('.wen') or '').strip()
    wzh = (page.text_content('.wzh') or '').strip()
    check('8a U1 单词en', bool(wen), wen)
    check('8a U1 单词zh', bool(wzh), wzh)
    wph = (page.text_content('.wph') or '').strip()
    check('8a U1 音标显示', bool(wph), wph)
    # U1 跟读句（新版 Welcome 对话）
    page.click('.tab[data-t="sent"]')
    page.wait_for_timeout(300)
    sents = page.locator('.sent[data-i]').count()
    check('8a U1 跟读句', sents > 0, f'{sents} 条')
    # U5 Wild animals（新版特有单元，旧版无）
    page.goto(BASE, wait_until='networkidle')
    page.click('.stab[data-stage="初中"]')
    page.wait_for_timeout(200)
    page.click('.book[data-book="8a"]')
    page.wait_for_timeout(250)
    # 确认单元标题
    u5 = (page.locator('.unit[data-i="4"]').text_content() or '').strip()
    check('8a U5 标题', 'Wild animals' in u5, u5[:40])
    page.click('.unit[data-i="4"]')
    page.wait_for_timeout(300)
    wen5 = (page.text_content('.wen') or '').strip()
    check('8a U5 单词en', bool(wen5), wen5)
    browser.close()

print('=== 8a 新版验证 ===')
for s in passed:
    print('  ✓', s)
if errors:
    print('!! %d 失败:' % len(errors))
    for e in errors:
        print('   -', e[:200])
    sys.exit(1)
print('全部通过 ✅')
