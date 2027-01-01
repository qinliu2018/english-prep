# -*- coding: utf-8 -*-
"""自动换书：新教材 PDF + 新册 JSON → 安全替换 data.js → 补音频 → 校验 → 基线更新 →（可选）PR

配合 check_new_editions.py 的季度检查：检查报「疑似新版」后，由季度定时任务调本脚本完成换书。

用法（在 english-prep 仓库根目录，用带 PyMuPDF / edge-tts 的 Python，如 py312）：
  python auto_replace_book.py --book 9a --pdf "F:/english/英语九年级上册（译林版）.pdf" --json .workbuddy/9a_new.json
  ... --dry-run   # 只校验 JSON + 输出摘要，不落盘
  ... --no-pr     # 本地做完（替换/音频/校验/基线），不建分支不提 PR
  ... --force     # 忽略词数突变保护（人已确认）

新册 JSON 结构（与 data.js 单册一致，也接受直接给 {units:[...]} 或 units 数组）：
  {"id":"9a","name":"九年级上册","edition":"译林版 · 新教材（2026秋）","ready":true,
   "units":[{"title":"Unit 1 ...","words":[{"en":"...","zh":"...","emoji":"...","ex":"..."}],
             "sentences":[{"en":"...","zh":"..."}]}]}

流程：fast 指纹对比（同版直接退出 1）→ 校验 JSON → safe_replace_book 整体替换 data.js
→ bump sw.js CACHE 与 app.js AUDIO_INDEX_VERSION → 导出文本并 gen_tts 补音频
→ node --check / test_schema / check_audio → check_new_editions --set 更新基线 →（可选）建分支提交开 PR。
**任一步失败自动回滚**（恢复 data.js/sw.js/app.js/audio/index.json，删除本次新增 mp3）。
退出码：0=成功  1=PDF 与基线同版（无需换）  2=失败
"""
import argparse
import datetime
import json
import os
import re
import shutil
import subprocess
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.environ.get('ENGLISH_PREP_ROOT', os.path.dirname(HERE))
sys.path.insert(0, HERE)
import check_new_editions as cne  # noqa: E402

BID2KEY = {v: k for k, v in cne.KEY2BID.items()}
SAFE_REPLACE = os.path.join(os.path.expanduser('~'), '.workbuddy', 'skills',
                            'english-prep-safe-replace', 'assets', 'safe_replace_book.js')

EXPORT_TTS_JS = r"""const fs=require('fs');
const src=fs.readFileSync('data.js','utf8');
const texts=new Set();
for(const m of src.matchAll(/(?:en|ex):\s*'((?:[^'\\]|\\.)*)'/g)){try{texts.add(JSON.parse('"'+m[1].replace(/"/g,'\\"')+'"'))}catch(e){}}
for(const m of src.matchAll(/(?:en|ex):\s*"((?:[^"\\]|\\.)*)"/g)){try{texts.add(JSON.parse('"'+m[1]+'"'))}catch(e){}}
fs.writeFileSync('.workbuddy/tts_texts.json',JSON.stringify([...texts],null,1));
console.log('tts_texts:',texts.size);
"""


def sh(cmd, cwd=None, timeout=None):
    """跑子进程，返回 (rc, stdout, stderr)。"""
    try:
        p = subprocess.run(cmd, cwd=cwd or HERE, capture_output=True, text=True,
                           encoding='utf-8', errors='replace', timeout=timeout)
        return p.returncode, (p.stdout or ''), (p.stderr or '')
    except FileNotFoundError as e:
        return 127, '', str(e)


def fail(msg):
    print('❌ ' + msg)
    sys.exit(2)


def read_text(path):
    with open(path, 'r', encoding='utf-8', newline='') as f:
        return f.read()


def write_text(path, s):
    with open(path, 'w', encoding='utf-8', newline='') as f:
        f.write(s)


def norm_units(raw_units):
    """校验并规范化 units；有结构问题直接 fail。返回 (units, 统计)。"""
    units = []
    nw = ns = 0
    for ui, u in enumerate(raw_units):
        if not isinstance(u, dict):
            fail('第 %d 个单元不是对象' % (ui + 1))
        title = str(u.get('title') or '').strip()
        if not title:
            fail('第 %d 个单元缺 title' % (ui + 1))
        words = []
        for wi, w in enumerate(u.get('words') or []):
            if not isinstance(w, dict):
                fail('%s 第 %d 个词不是对象' % (title, wi + 1))
            en = str(w.get('en') or '').strip()
            zh = str(w.get('zh') or '').strip()
            if not en or not zh:
                fail('%s 有词条缺 en/zh：%r' % (title, w))
            item = {'en': en, 'zh': zh}
            for k in ('emoji', 'ex'):
                v = w.get(k)
                if v is not None and str(v).strip() != '':
                    item[k] = str(v).strip()
            words.append(item)
        sents = []
        for si, s in enumerate(u.get('sentences') or []):
            if not isinstance(s, dict):
                fail('%s 第 %d 个句子不是对象' % (title, si + 1))
            en = str(s.get('en') or '').strip()
            if not en:
                fail('%s 有句子缺 en' % title)
            sents.append({'en': en, 'zh': str(s.get('zh') or '').strip()})
        nw += len(words)
        ns += len(sents)
        units.append({'title': title, 'words': words, 'sentences': sents})
    return units, nw, ns


def bump_regex_file(fname, pattern, repl_fmt):
    """把文件里 pattern 捕获到的数字 +1。返回 (old,new) 或 None。"""
    p = os.path.join(HERE, fname)
    s = read_text(p)
    m = re.search(pattern, s)
    if not m:
        return None
    old = m.group(1)
    new = str(int(old) + 1)
    write_text(p, s.replace(m.group(0), repl_fmt(old, new), 1))
    return old, new


def main():
    ap = argparse.ArgumentParser(description='自动换书：data.js 替换 + 音频 + 校验 + 基线 +（可选）PR')
    ap.add_argument('--book', required=True, help='册号，如 9a / 5a')
    ap.add_argument('--pdf', required=True, help='新教材 PDF 路径（绝对或相对 F:/english）')
    ap.add_argument('--json', required=True, dest='json_path', help='新册 JSON 路径')
    ap.add_argument('--dry-run', action='store_true', help='只校验与摘要，不写任何文件')
    ap.add_argument('--no-pr', action='store_true', help='本地做完但不建分支/不创建 PR')
    ap.add_argument('--force', action='store_true', help='忽略词数突变保护与同版预检')
    ap.add_argument('--note', default='', help='附加到提交信息里的备注')
    a = ap.parse_args()

    bid = a.book.strip()
    if bid not in BID2KEY:
        fail('未知册号：%s（可选 %s）' % (bid, ' '.join(sorted(BID2KEY))))
    key = BID2KEY[bid]

    if not cne.HAS_FITZ:
        fail('当前 Python 缺 PyMuPDF；请用带 PyMuPDF 的 Python（如 py312）运行本脚本')

    pdf = a.pdf if os.path.isabs(a.pdf) else os.path.join(ROOT, a.pdf)
    if not os.path.exists(pdf):
        fail('PDF 不存在：' + pdf)
    pdf_abs = os.path.abspath(pdf)

    # --- PDF 指纹 & 基线同版预检 -------------------------------------
    fp = cne.pdf_fingerprint(pdf_abs)
    if fp['units'] == 0:
        fail('PDF 无文字（扫描版），无法自动换书：' + pdf_abs)
    st = cne.load_state()
    base = st['source'].get(key)
    if base and not a.force:
        if base.get('md5') == cne.md5_12(pdf_abs) or cne.classify(fp, base) == 'same':
            print('ℹ️ PDF 与当前基线同版（%d页/%d单元）→ 无需换书' % (fp['pages'], fp['units']))
            return 1
    print('PDF: %s（%dp / %d单元 / %s）' % (os.path.basename(pdf_abs), fp['pages'], fp['units'],
                                          'Module' if fp['module'] else 'Unit'))
    if base:
        print('基线: %s（%dp / %d单元）→ 判定为新版，开始换书' % (base['pdf'], base['pages'], base['units']))

    # --- 读新册 JSON --------------------------------------------------
    jp = a.json_path if os.path.exists(a.json_path) else os.path.join(HERE, a.json_path)
    if not os.path.exists(jp):
        fail('新册 JSON 不存在：' + a.json_path)
    raw = json.load(open(jp, encoding='utf-8'))
    if isinstance(raw, list):
        raw = {'units': raw}
    if not isinstance(raw, dict) or not isinstance(raw.get('units'), list) or not raw['units']:
        fail('新册 JSON 缺 units（应为非空数组）')
    units, nw, ns = norm_units(raw['units'])
    if len(units) > 20:
        fail('单元数 %d 异常（>20）' % len(units))
    if nw == 0:
        fail('新册 0 个单词，拒绝换书')

    # 旧册（对比用）
    rc, out, err = sh(['node', SAFE_REPLACE, '--id', bid, '--extract',
                        '--file', os.path.join(HERE, 'data.js')])
    if rc != 0:
        fail('读取当前册失败：' + (err or out)[:300])
    old_book = json.loads(out)
    old_units = old_book.get('units') or []
    old_w = sum(len(u.get('words') or []) for u in old_units)
    old_s = sum(len(u.get('sentences') or []) for u in old_units)

    # 校验摘要
    print('旧册: %d 单元 / %d 词 / %d 句' % (len(old_units), old_w, old_s))
    print('新册: %d 单元 / %d 词 / %d 句' % (len(units), nw, ns))
    print('单元标题:')
    for i, u in enumerate(units, 1):
        print('  %2d. %s  (%d词/%d句)' % (i, u['title'], len(u['words']), len(u['sentences'])))

    # 词数突变保护
    if old_w and not a.force and not (0.5 * old_w <= nw <= 2.0 * old_w):
        fail('词数突变：旧 %d → 新 %d（超出 0.5~2 倍；确认无误可加 --force）' % (old_w, nw))
    if old_units and len(units) < max(1, int(len(old_units) * 0.4)):
        fail('单元数骤减：旧 %d → 新 %d（确认无误可加 --force）' % (len(old_units), len(units)))

    book = {
        'id': bid,
        'name': str(raw.get('name') or old_book.get('name') or bid),
        'edition': str(raw.get('edition') or old_book.get('edition') or ''),
        'ready': True,
        'units': units,
    }

    if a.dry_run:
        print('（--dry-run：校验通过，未写入任何文件）')
        return 0

    # --- 写盘前快照（失败回滚用） ------------------------------------
    snap = {}
    for rel in ('data.js', 'sw.js', 'app.js', 'audio/index.json'):
        p = os.path.join(HERE, rel)
        snap[rel] = open(p, 'rb').read()
    audio_dir = os.path.join(HERE, 'audio')
    before_audio = set(os.listdir(audio_dir))

    def rollback():
        for rel, b in snap.items():
            with open(os.path.join(HERE, rel), 'wb') as f:
                f.write(b)
        for fn in os.listdir(audio_dir):
            if fn.endswith('.mp3') and fn not in before_audio:
                try:
                    os.remove(os.path.join(audio_dir, fn))
                except OSError:
                    pass
        print('↩️ 已回滚 data.js / sw.js / app.js / audio/index.json，并删除本次新增 mp3')

    try:
        # 1) 写规范化 JSON 并整体替换 data.js
        os.makedirs(os.path.join(HERE, '.workbuddy'), exist_ok=True)
        nj = os.path.join(HERE, '.workbuddy', '%s_auto_new.json' % bid)
        with open(nj, 'w', encoding='utf-8') as f:
            json.dump(book, f, ensure_ascii=False, indent=1)
        rc, out, err = sh(['node', SAFE_REPLACE, '--id', bid,
                           '--file', os.path.join(HERE, 'data.js'), '--json', nj])
        print(out.strip())
        if rc != 0 or 'DATA_OK' not in out:
            print(err.strip()[:500])
            raise RuntimeError('safe_replace_book 替换失败')

        # 2) bump 版本号
        sw = bump_regex_file('sw.js', r"const CACHE = 'eng-prep-v(\d+)';",
                             lambda o, n: "const CACHE = 'eng-prep-v%s';" % n)
        av = bump_regex_file('app.js', r'const AUDIO_INDEX_VERSION = (\d+);',
                             lambda o, n: 'const AUDIO_INDEX_VERSION = %s;' % n)
        print('版本: sw CACHE %s；AUDIO_INDEX_VERSION %s' % (
            ('v%s→v%s' % sw) if sw else '未找到（跳过）',
            ('%s→%s' % av) if av else '未找到（跳过）'))

        # 3) 导出文本并生成新音频
        exp_js = os.path.join(HERE, '.workbuddy', 'tts_export.js')
        write_text(exp_js, EXPORT_TTS_JS)
        rc, out, err = sh(['node', exp_js])
        print(out.strip() or err.strip())
        if rc != 0:
            raise RuntimeError('导出 tts 文本失败')
        rc, out, err = sh([sys.executable, os.path.join(HERE, '.workbuddy', 'gen_tts.py')],
                          timeout=1800)
        tail = (out or '').strip().splitlines()[-3:]
        print('\n'.join(tail) or (err or '')[:300])
        if rc != 0:
            raise RuntimeError('gen_tts 失败: %s' % ((err or out)[-300:]))
        m = re.search(r'fail=(\d+)', out or '')
        if m and int(m.group(1)) > 0:
            raise RuntimeError('gen_tts 有 %s 条失败' % m.group(1))

        # 4) 校验
        for cmd in (['node', '--check', 'app.js'], ['node', '--check', 'sw.js'],
                    ['node', '--check', 'data.js']):
            rc, out, err = sh(cmd)
            if rc != 0:
                raise RuntimeError('node --check 失败: %s' % (err or out)[:200])
        rc, out, err = sh(['node', os.path.join(HERE, 'test', 'test_schema.js')])
        print((out or '').strip().splitlines()[-1] if out else '')
        if rc != 0:
            print((out or '')[-800:])
            raise RuntimeError('test_schema 未通过')
        rc, out, err = sh([sys.executable, os.path.join(HERE, 'test', 'check_audio.py')])
        print((out or '').strip().splitlines()[-1] if out else '')
        if rc != 0:
            print((out or '')[-800:])
            raise RuntimeError('check_audio 未通过')

        # 5) 更新基线
        rc, out, err = sh([sys.executable, os.path.join(HERE, 'check_new_editions.py'),
                           '--set', key, pdf_abs])
        print((out or '').strip() or (err or '')[:200])
        if rc != 0:
            raise RuntimeError('更新基线失败')
    except Exception as e:  # noqa: BLE001
        rollback()
        fail(str(e))

    # 统计新音频
    after_audio = set(os.listdir(audio_dir))
    new_mp3 = len([x for x in (after_audio - before_audio) if x.endswith('.mp3')])
    print('新增音频: %d 条' % new_mp3)

    summary = '%s %d单元/%d词/%d句，新增音频%d条' % (bid, len(units), nw, ns, new_mp3)

    # 6) 分支 / 提交 / PR（可选）
    if not a.no_pr:
        rc, out, err = sh(['git', 'status', '--porcelain', '-uall'])
        dirty = [ln for ln in (out or '').splitlines() if ln.strip()]
        bad = []
        for ln in dirty:
            p = ln[3:].strip().strip('"').replace('\\', '/')
            if not (p in ('data.js', 'sw.js', 'app.js') or p.startswith('audio/')):
                bad.append(p)
        if bad:
            print('⚠️ 工作区有无关改动，未建分支/PR：', bad[:10])
            return 2

        date = datetime.date.today().strftime('%Y%m%d')
        branch = 'auto/book-%s-%s' % (bid, date)
        rc, out, err = sh(['git', 'checkout', '-b', branch])
        if rc != 0:
            # 分支已存在（同一天跑了多次）→ 换后缀
            branch = branch + '-' + datetime.datetime.now().strftime('%H%M%S')
            rc, out, err = sh(['git', 'checkout', '-b', branch])
            if rc != 0:
                fail('建分支失败：' + (err or out)[:200])

        sh(['git', 'add', '-A', 'data.js', 'sw.js', 'app.js', 'audio'])
        title = 'feat(%s): 换 %s 新版教材（自动换书）' % (bid, date)
        body = ('- %s %d 单元 / %d 词 / %d 句\n'
                '- 音频新增 %d 条；sw CACHE %s；AUDIO_INDEX_VERSION %s\n'
                '- 做法：auto_replace_book.py（safe_replace 整册重建 + gen_tts + schema/check_audio 校验 + 基线更新）' % (
                    bid, len(units), nw, ns, new_mp3,
                    ('v%s→v%s' % sw) if sw else '未变',
                    ('%s→%s' % av) if av else '未变'))
        if a.note:
            body += '\n- ' + a.note
        rc, out, err = sh(['git', 'commit', '-m', title + '\n\n' + body])
        if rc != 0:
            fail('git commit 失败：' + (err or out)[:300])
        rc, out, err = sh(['git', 'push', '-u', 'origin', branch])
        if rc != 0:
            fail('git push 失败：' + (err or out)[:300])
        rc, out, err = sh(['gh', 'pr', 'create', '--title', title, '--body', body])
        if rc != 0:
            fail('gh pr create 失败：' + (err or out)[:300])
        print('✅ %s' % summary)
        print('PR: %s' % (out.strip().splitlines()[-1] if out.strip() else ''))
        return 0

    print('✅ %s' % summary)
    print('（--no-pr：本地已改好，未建分支）')
    return 0


if __name__ == '__main__':
    sys.exit(main())
