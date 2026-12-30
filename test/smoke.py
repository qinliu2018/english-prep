# -*- coding: utf-8 -*-
"""english-prep 端到端冒烟测试
用法：python test/smoke.py [base_url]
默认 http://127.0.0.1:8899/index.html（需先启动本地服务：python -m http.server 8899）
CI 中由 GitHub Actions 自动启动服务并调用。
"""
import os
import sys
from playwright.sync_api import sync_playwright

BASE = sys.argv[1] if len(sys.argv) > 1 else 'http://127.0.0.1:8899/index.html'
errors = []
passed = []


def check(name, cond, detail=''):
    if cond:
        passed.append(name + ('：' + detail if detail else ''))
    else:
        errors.append(name + ('：' + detail if detail else ''))


with sync_playwright() as p:
    # 本地可用 SMOKE_CHROME 指定浏览器路径；CI 用 playwright 自装的
    launch_kwargs = {}
    if os.environ.get('SMOKE_CHROME'):
        launch_kwargs['executable_path'] = os.environ['SMOKE_CHROME']
    browser = p.chromium.launch(**launch_kwargs)
    page = browser.new_page()
    page.on('pageerror', lambda e: errors.append('pageerror: %s' % e))
    page.on('console', lambda m: errors.append('console.%s: %s' % (m.type, m.text)) if m.type == 'error' else None)
    page.goto(BASE, wait_until='networkidle')

    # 1. 首页
    title = page.text_content('.title') or ''
    check('首页渲染', '英语预习小助手' in title, title)
    books = page.locator('.book').count()
    check('册按钮', books >= 2, '%d 个' % books)

    # 2. 单元列表
    page.click('.book[data-book="3a"]')
    page.wait_for_timeout(250)
    units = page.locator('.unit').count()
    check('3a 单元列表', units == 8, '%d 个' % units)

    # 3. 单词卡
    page.click('.unit[data-i="0"]')
    page.wait_for_timeout(250)
    wen = (page.text_content('.wen') or '').strip()
    check('单词卡', bool(wen), wen)

    # 4. 测一测
    page.click('#quizBtn')
    page.wait_for_timeout(400)
    opts = page.locator('.opt').count()
    check('测一测选项', opts >= 2, '%d 个' % opts)
    page.click('.opt')
    page.wait_for_timeout(2200)
    check('答题交互', len(page.text_content('#app') or '') > 50)

    # 5. 课文跟读（清洗后：句子与短语分区）
    page.goto(BASE, wait_until='networkidle')
    page.click('.book[data-book="3a"]')
    page.wait_for_timeout(200)
    page.click('.unit[data-i="0"]')
    page.wait_for_timeout(200)
    page.click('.tab[data-t="sent"]')
    page.wait_for_timeout(300)
    sents = page.locator('.sent[data-i]').count()
    phrases = page.locator('.sent[data-p]').count()
    check('跟读-句子', sents > 0, '%d 条' % sents)
    check('跟读-短语区', phrases > 0, '%d 条' % phrases)

    # 6. 填空练习
    page.click('#clozeBtn')
    page.wait_for_timeout(400)
    holes = page.locator('.hole').count()
    check('填空练习', holes > 0, '%d 个空' % holes)

    # 7. 听写
    page.goto(BASE, wait_until='networkidle')
    page.click('.book[data-book="3a"]')
    page.wait_for_timeout(200)
    page.click('.unit[data-i="0"]')
    page.wait_for_timeout(200)
    page.click('#dictBtn')
    page.wait_for_timeout(400)
    check('听写入口', page.locator('#say').count() == 1)

    # 8. 学习报告 + 导出按钮
    page.goto(BASE, wait_until='networkidle')
    page.click('#toolReport')
    page.wait_for_timeout(300)
    stats = page.locator('.stat').count()
    check('学习报告', stats >= 4, '%d 项' % stats)
    check('导出按钮', page.locator('#expBtn').count() == 1)
    check('导入按钮', page.locator('#impBtn').count() == 1)

    # 9. 工具区
    page.goto(BASE, wait_until='networkidle')
    tools = page.locator('.tool').count()
    check('工具区', tools >= 6, '%d 个' % tools)

    # 10. Service Worker
    sw = page.evaluate("() => navigator.serviceWorker.getRegistrations().then(rs => rs.length)")
    check('SW 注册', sw >= 1, '%d 个' % sw)

    # 11. 离线验证（SW 预缓存是否真正生效——iPad 离线的核心价值）
    # 等 SW 激活 + 预缓存完成后，CDP 模拟断网 → 重新导航 → 页面仍应渲染
    if sw >= 1:
        try:
            page.evaluate("() => Promise.race([navigator.serviceWorker.ready, new Promise(r => setTimeout(r, 8000))])")
            page.wait_for_timeout(500)  # 给预缓存落盘一点余量
            cdp = page.context.new_cdp_session(page)
            try:
                cdp.send('Network.emulateNetworkConditions',
                         {'offline': True, 'latency': 0, 'downloadThroughput': -1, 'uploadThroughput': -1})
                page.goto(BASE, wait_until='load', timeout=15000)
                offline_title = (page.text_content('.title') or '').strip()
                check('离线-页面渲染', '英语预习小助手' in offline_title, offline_title)
                offline_books = page.locator('.book').count()
                check('离线-册按钮', offline_books >= 2, '%d 个' % offline_books)
            finally:
                cdp.send('Network.emulateNetworkConditions',
                         {'offline': False, 'latency': 0, 'downloadThroughput': -1, 'uploadThroughput': -1})
        except Exception as e:
            check('离线-页面渲染', False, 'CDP 离线模拟失败: %s' % str(e)[:100])

    browser.close()

print('=== 冒烟结果 ===')
for i, s in enumerate(passed, 1):
    print('  %d. %s' % (i, s))
print()
if errors:
    print('!! %d 个失败:' % len(errors))
    for e in errors:
        print('   -', e[:200])
    sys.exit(1)
print('全部通过，无 JS 报错 ✅')