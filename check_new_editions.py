# -*- coding: utf-8 -*-
"""新教材季度检查（P2 #45，2026-12-29 重写 v4）

判定口径（弃用旧版的 PDF CreationDate——扫描版日期是扫描日期，会误判）：
  每册设一个**基线源 PDF**（data.js 当前版次当初解析自哪份教材，用 --set 指定，
  存 md5/页数/Module 特征/单元数 指纹）。工作区扫描到的同册其他 PDF 逐一比对：
    - md5 与基线相同              → ✓ 基线副本
    - 页数±2 且 Module 特征同      → ✓ 同版（不同扫描/来源）
    - 单元数、Module 或页数差 >2   → ⚠️ 疑似新版（提醒重新解析替换）
    - 无文字（扫描版）             → ? 无法结构判定（需人工翻纸质书确认）
  某册可判定候选里只要有一份「疑似新版」即提醒该册（已 --mark 的册除外）。

用法：
  python check_new_editions.py               # 检查；退出码 0=无提醒 1=有 2=出错
  python check_new_editions.py --scan        # 只列各册候选 PDF 与结构指纹
  python check_new_editions.py --set 5上 "英语五年级上册（译林版）.pdf"   # 设基线源
  python check_new_editions.py --mark 8上    # 标记已知版次差异（完成替换前临时静音）
  python check_new_editions.py --unmark 8上  # 取消标记

基线存储：.workbuddy/edition_baseline.json
  {"source": {"5上": {"pdf": "...", "md5": "...", "pages": 119, "units": 8, "module": true, "set": "2026-12-29"}},
   "marked": {"8上": "2026-12-29"},
   "legacy": {"5上": ["译林版小学英语PDF/译林版英语五年级上册.pdf"]}}
  legacy = 已知旧版残留（结构不同但确认是更旧教材的 PDF）：检查时忽略，不当作"疑似新版"提醒。
    python check_new_editions.py --legacy 5上 "译林版小学英语PDF/译林版英语五年级上册.pdf"
    python check_new_editions.py --unlegacy 5上 "..."   # 撤销
"""
import os, re, json, sys, datetime, hashlib
try:
    import fitz   # PyMuPDF：提取单元结构
    HAS_FITZ = True
except ImportError:
    fitz = None
    HAS_FITZ = False

ROOT = os.environ.get('ENGLISH_PREP_ROOT', r'F:/english')
BASELINE = os.path.join(ROOT, 'english-prep', '.workbuddy', 'edition_baseline.json')

KEY2BID = {'3上': '3a', '3下': '3b', '4上': '4a', '4下': '4b',
           '5上': '5a', '5下': '5b', '6上': '6a', '6下': '6b',
           '7上': '7a', '7下': '7b', '8上': '8a', '8下': '8b',
           '9上': '9a', '9下': '9b'}
GRADE_ALIAS = {'3': '三年级', '4': '四年级', '5': '五年级', '6': '六年级',
               '7': '七年级', '8': '八年级', '9': '九年级'}
TITLE_CHARS = r"A-Za-z0-9, !&'’."


def norm_grade_sem(fname):
    """文件名 → 年级+册 键（'9上'）。
    年级：中文「N年级」优先（修复 '4（…九年级上册.pdf' 被误归 4 上）；
    否则阿拉伯数字必须紧跟 A/B。册：中文「上/下」> A/B。"""
    base = os.path.basename(fname)
    m = re.search(r'([三四五六七八九])年级', base)
    if m:
        g = {'三': '3', '四': '4', '五': '5', '六': '6', '七': '7', '八': '8', '九': '9'}[m.group(1)]
    else:
        m = re.search(r'(?<![0-9])([3-9])\s*([ABab])\b', base)
        if not m:
            return None
        g = m.group(1)
    if '上' in base:
        s = '上'
    elif '下' in base:
        s = '下'
    else:
        m = re.search(r'(?<![0-9])[3-9]\s*([ABab])\b', base)
        if not m:
            return None
        s = '上' if m.group(1).upper() == 'A' else '下'
    return g + s


def md5_12(path):
    h = hashlib.md5()
    with open(path, 'rb') as f:
        for chunk in iter(lambda: f.read(1 << 20), b''):
            h.update(chunk)
    return h.hexdigest()[:12]


def pdf_fingerprint(path):
    """返回 {'pages':N,'units':int,'module':bool,'titles':{n:title}}；扫描版 units=0。
    单元数 = 正文各页 'Unit N'（独立行/同行标题/折行 Unit\\nN）首次出现的页数。
    Module 特征 = 全书是否出现 'Module N 标题'。"""
    if not HAS_FITZ:
        return {'pages': 0, 'units': 0, 'module': False, 'titles': {}}
    try:
        d = fitz.open(path)
    except Exception:
        return {'pages': 0, 'units': 0, 'module': False, 'titles': {}}
    try:
        pages = len(d)
        texts = [d[p].get_text() for p in range(pages)]
        if not any(t.strip() for t in texts):
            return {'pages': pages, 'units': 0, 'module': False, 'titles': {}}
        first = {}
        module = False
        for p, t in enumerate(texts):
            if re.search(r'\bModule\s*\d{1,2}\s+[A-Z]', t):
                module = True
            for m in re.finditer(r'\bUnit\s*(\d{1,2})(?:\s+([A-Z][%s]{3,45}))?' % TITLE_CHARS, t):
                n = int(m.group(1))
                if 1 <= n <= 12 and n not in first:
                    first[n] = m.group(2)
        return {'pages': pages, 'units': len(first), 'module': module,
                'titles': {n: (t or '(?)') for n, t in first.items()}}
    finally:
        d.close()


def load_state():
    st = json.load(open(BASELINE, encoding='utf-8')) if os.path.exists(BASELINE) else {}
    st.setdefault('source', {})
    st.setdefault('marked', {})
    st.setdefault('legacy', {})
    return st


def save_state(st):
    os.makedirs(os.path.dirname(BASELINE), exist_ok=True)
    json.dump(st, open(BASELINE, 'w', encoding='utf-8'), ensure_ascii=False, indent=1)


def scan_workspace():
    """工作区全部教材 PDF，按 年级+册 归组（同文件去重）。{键: [relpath,...]}"""
    groups, seen = {}, set()
    for dirpath, _, files in os.walk(ROOT):
        if os.path.abspath(dirpath).startswith(os.path.join(ROOT, 'english-prep')):
            continue
        for fn in files:
            if not fn.lower().endswith('.pdf'):
                continue
            key = norm_grade_sem(fn)
            if not key or key not in KEY2BID:
                continue
            p = os.path.abspath(os.path.join(dirpath, fn))
            if p in seen:
                continue
            seen.add(p)
            groups.setdefault(key, []).append(os.path.relpath(p, ROOT))
    for k in groups:
        groups[k].sort()
    return groups


def classify(fp, base):
    """候选 PDF 相对基线的判定：'same'|'new'|'noscan'。"""
    if fp['units'] == 0:
        return 'noscan'
    if base.get('md5'):
        # 调用方已对 md5 相同的直接判 same，这里比结构
        pass
    if (abs(fp['pages'] - base.get('pages', 0)) <= 2
            and fp['module'] == base.get('module', False)
            and abs(fp['units'] - base.get('units', 0)) <= 1):
        return 'same'
    return 'new'


def main():
    argv = sys.argv[1:]
    st = load_state()

    # --set 键 PDF路径...
    if '--set' in argv:
        i = argv.index('--set')
        key, pdfs = argv[i + 1], argv[i + 2:]
        if key not in KEY2BID:
            nk = norm_grade_sem(key)
            key = nk if nk in KEY2BID else key
            if key not in KEY2BID:
                print('!! 无法识别年级+册：' + key)
                return 2
        if not pdfs:
            print('用法：--set <年级+册> <PDF路径...>')
            return 2
        p = pdfs[0]
        p = p if os.path.isabs(p) or os.path.exists(p) else os.path.join(ROOT, p)
        if not os.path.exists(p):
            print('!! 文件不存在：' + p)
            return 2
        fp = pdf_fingerprint(p)
        if fp['units'] == 0:
            print('!! 该 PDF 无文字（扫描版），不能当基线源。')
            return 2
        st['source'][key] = {
            'pdf': os.path.relpath(os.path.abspath(p), ROOT),
            'md5': md5_12(p), 'pages': fp['pages'], 'units': fp['units'],
            'module': fp['module'], 'set': datetime.date.today().isoformat()}
        st['marked'].pop(key, None)   # 设了基线就取消静音
        save_state(st)
        print('已设 %s%s 基线源：%s（%dp/%d单元%s，%s）'
              % (GRADE_ALIAS[key[0]], key[1], st['source'][key]['pdf'],
                 fp['pages'], fp['units'], '/Module' if fp['module'] else '', st['source'][key]['set']))
        return 0

    # --mark / --unmark
    for flag in ('--mark', '--unmark'):
        if flag in argv:
            i = argv.index(flag)
            for key in argv[i + 1:]:
                if key not in KEY2BID:
                    nk = norm_grade_sem(key)
                    key = nk if nk in KEY2BID else key
                    if key not in KEY2BID:
                        print('!! 无法识别年级+册：' + key)
                        return 2
                if flag == '--mark':
                    st['marked'][key] = datetime.date.today().isoformat()
                else:
                    st['marked'].pop(key, None)
            save_state(st)
            print('已%s：%s' % ('标记静音' if flag == '--mark' else '取消标记',
                              ' '.join(argv[i + 1:])))
            return 0

    # --legacy / --unlegacy：登记/撤销「已知旧版残留」PDF（结构不同但确认是旧版，忽略不提醒）
    for flag in ('--legacy', '--unlegacy'):
        if flag in argv:
            i = argv.index(flag)
            rest = argv[i + 1:]
            if len(rest) < 2:
                print('用法：--%s <年级+册> <PDF路径...>' % flag.strip('-'))
                return 2
            key, pdfs = rest[0], rest[1:]
            if key not in KEY2BID:
                nk = norm_grade_sem(key)
                key = nk if nk in KEY2BID else key
            if key not in KEY2BID:
                print('!! 无法识别年级+册：' + rest[0])
                return 2
            lst = st['legacy'].setdefault(key, [])
            for p in pdfs:
                if os.path.isabs(p):
                    rel = os.path.relpath(p, ROOT)
                elif os.path.exists(os.path.join(ROOT, p)):
                    rel = p
                elif os.path.exists(p):
                    rel = os.path.relpath(os.path.abspath(p), ROOT)
                else:
                    print('!! 文件不存在：' + p)
                    continue
                rel = rel.replace('\\', '/')
                if flag == '--legacy':
                    if rel not in [x.replace('\\', '/') for x in lst]:
                        lst.append(rel)
                else:
                    lst[:] = [x for x in lst if x.replace('\\', '/') != rel]
            if not lst:
                st['legacy'].pop(key, None)
            save_state(st)
            print('已%s旧版残留：%s %s' % ('登记' if flag == '--legacy' else '撤销', key, ' '.join(pdfs)))
            return 0

    if not HAS_FITZ:
        print('!! 缺少 PyMuPDF（pip install PyMuPDF）。')
        return 2

    groups = scan_workspace()

    # --scan：只列指纹
    if '--scan' in argv:
        print('=== 教材 PDF 结构指纹扫描 ===')
        for k in sorted(KEY2BID, key=lambda x: (int(x[0]), x[1])):
            print('  %s%s:' % (GRADE_ALIAS[k[0]], k[1]))
            base = st['source'].get(k)
            if base:
                print('    基线: %s (%dp/%d单元%s, 设 %s)'
                      % (base['pdf'], base['pages'], base['units'],
                         '/Module' if base['module'] else '', base['set']))
            for rel in groups.get(k, []):
                fp = pdf_fingerprint(os.path.join(ROOT, rel))
                tag = '（扫描版/无文字）' if fp['units'] == 0 else \
                      ' / '.join(fp['titles'].get(n, '?') for n in sorted(fp['titles'])[:8])
                legacy_set = {x.replace('\\', '/') for x in st['legacy'].get(k, [])}
                mark = '（已知旧版残留·忽略）' if rel.replace('\\', '/') in legacy_set else ''
                print('      [%dp/%d单元%s] %s%s' % (fp['pages'], fp['units'],
                                                  '/Module' if fp['module'] else '', rel, mark))
                if tag:
                    print('               %s' % tag)
            if not groups.get(k):
                print('      (工作区无 PDF)')
        return 0

    # 主检查
    print('=== 新教材季度检查（基线源结构比对口径）===')
    flags, nscans = [], []
    for k in sorted(KEY2BID, key=lambda x: (int(x[0]), x[1])):
        label = '%s%s' % (GRADE_ALIAS[k[0]], k[1])
        cands = groups.get(k, [])
        if not cands:
            print('  – %s: 工作区无 PDF，跳过' % label)
            continue
        base = st['source'].get(k)
        if not base:
            print('  · %s: 未设基线源（%d 份 PDF，--set %s 指定）' % (label, len(cands), k))
            continue
        legacy_set = {x.replace('\\', '/') for x in st['legacy'].get(k, [])}
        verdict = 'same'
        detail = None
        n_legacy = 0
        for rel in cands:
            if rel.replace('\\', '/') in legacy_set:
                n_legacy += 1
                continue   # 已登记的旧版残留
            p = os.path.join(ROOT, rel)
            if base.get('md5') and md5_12(p) == base['md5']:
                continue   # 基线副本
            fp = pdf_fingerprint(p)
            v = classify(fp, base)
            if v == 'new':
                verdict, detail = 'new', rel
            elif v == 'noscan' and verdict == 'same':
                verdict = 'mixed'   # 有基线副本 + 扫描版
        if verdict == 'new':
            if k in st['marked']:
                print('  - %s: 版次差异 %s（已 %s 标记静音）' % (label, detail, st['marked'][k]))
            else:
                flags.append((label, detail, k))
                print('  ⚠️ %s: 与基线版次不符 → %s（基线 %s）' % (label, detail, base['pdf']))
        elif verdict == 'mixed':
            print('  ✓ %s: 有基线同版；另有扫描版无法结构判定（%d 份）'
                  % (label, len(cands)))
            nscans.append(label)
        else:
            print('  ✓ %s: 与基线同版（%d 份 PDF）' % (label, len(cands)))
        if n_legacy:
            print('      ↳ 另忽略 %d 份已登记的旧版残留（--legacy）' % n_legacy)

    print()
    if flags:
        print('!! 共 %d 册存在与基线版次不符的 PDF（可能更新或更旧，需人工确认用哪份）：' % len(flags))
        for label, rel, k in flags:
            print('   - %s: 确认用 %s 后重新解析 → 替换 data.js → 音频重建 → 发布；完成后 --set %s "%s"'
                  % (label, rel, k, rel))
        return 1
    if nscans:
        print('注：以下册存在扫描版 PDF，结构判定不了，需人工翻书确认版次：%s' % '、'.join(nscans))
    print('✓ 无待处理的新版教材。')
    return 0


if __name__ == '__main__':
    sys.exit(main())
