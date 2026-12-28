# -*- coding: utf-8 -*-
"""新教材季度检查（P2 #45）
扫描工作区全部英语教材 PDF，按「年级+册」归组，提取 PDF 创建日期（版次代理指标），
与「data.js 当前已录入版次」的基线指纹（.workbuddy/edition_baseline.json）比对：
- 某年级+册存在**创建日期更新**的 PDF（且不是当前基线那份）→ 判定「有新版本，提醒替换」；
- 无更新 → 「无新版」。
退出码：0 = 无新版；1 = 发现新版（供季度自动化据此提醒刘钦）；2 = 出错。

用法：
  python check_new_editions.py           # 跑检查，对比基线，打印报告
  python check_new_editions.py --init    # 首次：用当前各年级+册「基线源 PDF」建立指纹
  python check_new_editions.py --scan    # 只扫描列出各年级+册现有 PDF 的版次，不比对
基线源 PDF 映射见 BASELINE_SOURCE（data.js 各册当初从哪份教材解析而来）。
版次判定口径：PyMuPDF 读 CreationDate（教材 PDF 生成日期），取「年级+册」下最新一份与基线比。
"""
import os, re, json, sys, hashlib, time
try:
    import fitz   # PyMuPDF：读 CreationDate（版次最准）
    HAS_FITZ = True
except ImportError:
    fitz = None
    HAS_FITZ = False

# 工作区根可被环境变量覆盖（默认 F:/english），便于不同环境跑
ROOT = os.environ.get('ENGLISH_PREP_ROOT', r'F:/english')
BASELINE = os.path.join(ROOT, 'english-prep', '.workbuddy', 'edition_baseline.json')

# data.js 各册当初解析的源教材（基线）。键=年级+册 归一化，值=(基线源 PDF 相对 ROOT 的路径, 年级, 册)
# 小学 4-6 年级 = 2022 版（译林版小学英语PDF/）；初中 7-9 = 译林版初中英语PDF/；高中 = 译林版高中英语PDF/
GRADE_ALIAS = {'3': '三年级', '4': '四年级', '5': '五年级', '6': '六年级',
               '7': '七年级', '8': '八年级', '9': '九年级'}
# (year, month, day) 归一化为可比较整数
BASELINE_SOURCE = {
    '3上': ('译林版小学英语PDF/译林版英语三年级上册.pdf', '3', '上'),
    '3下': ('译林版小学英语PDF/译林版英语三年级下册.pdf', '3', '下'),
    '4上': ('译林版小学英语PDF/译林版英语四年级上册.pdf', '4', '上'),
    '4下': ('译林版小学英语PDF/译林版英语四年级下册.pdf', '4', '下'),
    '5上': ('译林版小学英语PDF/译林版英语五年级上册.pdf', '5', '上'),
    '5下': ('译林版小学英语PDF/译林版英语五年级下册.pdf', '5', '下'),
    '6上': ('译林版小学英语PDF/译林版英语六年级上册.pdf', '6', '上'),
    '6下': ('译林版小学英语PDF/译林版英语六年级下册.pdf', '6', '下'),
    '7上': ('译林版初中英语PDF/译林版英语七年级上册.pdf', '7', '上'),
    '7下': ('译林版初中英语PDF/译林版英语七年级下册.pdf', '7', '下'),
    '8上': ('译林版初中英语PDF/译林版英语八年级上册.pdf', '8', '上'),
    '8下': ('译林版初中英语PDF/译林版英语八年级下册.pdf', '8', '下'),
    '9上': ('译林版初中英语PDF/译林版英语九年级上册.pdf', '9', '上'),
    '9下': ('译林版初中英语PDF/译林版英语九年级下册.pdf', '9', '下'),
}


def norm_grade_sem(fname):
    """从文件名提取 (年级, 册) → 键 '5上'；识别 5A/6B/五年级上/七年级上册/5A-2026 等写法。返回 None 若无法识别。"""
    base = os.path.basename(fname)
    g = None
    m = re.search(r'([3-9])\s*[AB]?', base)
    if m:
        g = m.group(1)
    else:
        m = re.search(r'([三四五六七八九])年级', base)
        if m:
            g = {'三': '3', '四': '4', '五': '5', '六': '6', '七': '7', '八': '8', '九': '9'}[m.group(1)]
    if not g:
        return None
    # 册：① 上/下 汉字 ② 数字后 A/B（5A=上 6B=下）③ (A)/(B)
    if '上' in base:
        s = '上'
    elif '下' in base:
        s = '下'
    elif re.search(r'[3-9]\s*A\b|[（(]\s*A\s*[)）]', base):
        s = '上'
    elif re.search(r'[3-9]\s*B\b|[（(]\s*B\s*[)）]', base):
        s = '下'
    else:
        s = None
    if not s:
        return None
    return g + s


def pdf_edition(path):
    """返回 (版次 yyyymmdd int, 页数, md5 前12)。优先 PDF CreationDate；无 fitz 时退回文件 mtime。"""
    h = hashlib.md5()
    with open(path, 'rb') as f:
        h.update(f.read(65536))  # 前 64KB 足够区分版次
    md5 = h.hexdigest()[:12]
    if HAS_FITZ:
        try:
            d = fitz.open(path)
            cd = (d.metadata or {}).get('creationDate') or ''
            mm = re.search(r'(\d{8})', cd)
            ymd = int(mm.group(1)) if mm else 0
            pages = len(d)
            d.close()
            if ymd:
                return ymd, pages, md5
        except Exception:
            pass
    # 兜底：文件 mtime
    ymd = int(__import__('time').strftime('%Y%m%d', __import__('time').localtime(
        os.path.getmtime(path))))
    return ymd, 0, md5


def ymd_str(ymd):
    s = str(ymd)
    return f'{s[:4]}-{s[4:6]}-{s[6:8]}' if len(s) == 8 else str(ymd)


def scan_workspace():
    """扫描 ROOT 下所有 PDF，按 年级+册 归组。返回 {键: [(relpath, ymd, pages, md5), ...]}"""
    groups = {}
    for dirpath, _, files in os.walk(ROOT):
        # 跳过 english-prep 内的构建产物与 .workbuddy
        if os.path.abspath(dirpath).startswith(os.path.join(ROOT, 'english-prep')):
            continue
        for fn in files:
            if not fn.lower().endswith('.pdf'):
                continue
            key = norm_grade_sem(fn)
            if not key:
                continue
            p = os.path.join(dirpath, fn)
            try:
                ymd, pages, md5 = pdf_edition(p)
            except Exception as e:
                print(f'  !! 无法读 {p}: {e}', file=sys.stderr)
                continue
            rel = os.path.relpath(p, ROOT)
            groups.setdefault(key, []).append((rel, ymd, pages, md5))
    for k in groups:
        groups[k].sort(key=lambda x: -x[1])   # 创建日期新→旧
    return groups


def _load_baseline():
    if not os.path.exists(BASELINE):
        print('基线不存在，先运行  python check_new_editions.py --init  建立基线。')
        sys.exit(2)
    return json.load(open(BASELINE, encoding='utf-8'))


def _save_baseline(bl):
    os.makedirs(os.path.dirname(BASELINE), exist_ok=True)
    json.dump(bl, open(BASELINE, 'w', encoding='utf-8'), ensure_ascii=False, indent=1)


def main():
    init = '--init' in sys.argv
    scan_only = '--scan' in sys.argv

    # --mark KEY PDF路径... ：把某年级+册的当前版次记为新基线（完成替换后运行，避免下次重复提醒）
    if '--mark' in sys.argv:
        i = sys.argv.index('--mark')
        if i + 1 >= len(sys.argv):
            print('用法：--mark <年级+册 如 5上/5A> <PDF相对ROOT路径...>');
            return 2
        key = sys.argv[i + 1]
        pdfs = sys.argv[i + 2:]
        # 归一化键（5A→5上，支持直接给 '5上'）
        if key in BASELINE_SOURCE:
            k = key
        else:
            nk = norm_grade_sem(key)
            if not nk:
                print(f'!! 无法识别年级+册：{key}'); return 2
            k = nk
        bl = _load_baseline()
        if not pdfs:
            # 未指定 PDF → 用该年级+册下现有最新一份
            groups = scan_workspace()
            cands = groups.get(k)
            if not cands:
                print(f'!! {k} 下无可用 PDF'); return 2
            rel, ymd, pages, md5 = cands[0]
        else:
            rel = pdfs[0]
            p = rel if os.path.isabs(rel) or os.path.exists(rel) else os.path.join(ROOT, rel)
            ymd, pages, md5 = pdf_edition(p)
            rel = os.path.relpath(p, ROOT)
        g, s = k[0], k[1]   # 归一化键形如 '5上'
        bl[k] = {'grade': g, 'sem': s, 'source': rel, 'creation': ymd,
                 'pages': pages, 'md5': md5, 'recorded': ymd_str(ymd)}
        _save_baseline(bl)
        print(f'已把 {GRADE_ALIAS.get(g, g)}{s} 基线更新为 {rel} ({ymd_str(ymd)})')
        return 0

    groups = scan_workspace()

    if scan_only:
        print('=== 工作区现有教材 PDF 版次扫描 ===')
        for k in sorted(groups, key=lambda x: (int(x[0]), x[1])):
            print(f'  {GRADE_ALIAS.get(k[0], k[0])}{k[1]}:')
            for rel, ymd, pages, md5 in groups[k]:
                print(f'      {ymd_str(ymd)}  {pages:4d}p  {md5}  {rel}')
        return 0

    if init:
        bl = {}
        for k, (rel, g, s) in BASELINE_SOURCE.items():
            p = os.path.join(ROOT, rel)
            if not os.path.exists(p):
                print(f'  !! 基线源缺失 {rel}，跳过 {k}')
                continue
            ymd, pages, md5 = pdf_edition(p)
            bl[k] = {'grade': g, 'sem': s, 'source': rel, 'creation': ymd,
                     'pages': pages, 'md5': md5, 'recorded': ymd_str(ymd)}
        os.makedirs(os.path.dirname(BASELINE), exist_ok=True)
        json.dump(bl, open(BASELINE, 'w', encoding='utf-8'), ensure_ascii=False, indent=1)
        print(f'已建立基线（{len(bl)} 册）→ {BASELINE}')
        for k, v in sorted(bl.items(), key=lambda x: (int(x[0][0]), x[0][1])):
            print(f'  {GRADE_ALIAS.get(v["grade"], v["grade"])}{v["sem"]}: {v["recorded"]}  {v["source"]}')
        return 0

    # 正常检查
    if not os.path.exists(BASELINE):
        print('基线不存在，先运行  python check_new_editions.py --init  建立基线。')
        return 2
    bl = json.load(open(BASELINE, encoding='utf-8'))

    flags = []
    print('=== 新教材季度检查 ===')
    for k, (rel, g, s) in sorted(BASELINE_SOURCE.items(), key=lambda x: (int(x[1][1]), x[1][2])):
        b = bl.get(k)
        if not b:
            continue
        base_ymd = b['creation']
        base_path = os.path.join(ROOT, b['source'])
        base_abs = os.path.abspath(base_path)
        # 候选 = 该年级+册下所有 PDF（排除基线源本身），找创建日期比基线更新的
        newer = []
        for (rel, ymd, pages, md5) in groups.get(k, []):
            if ymd <= base_ymd:
                continue
            if rel == b['source']:
                continue
            cand_abs = os.path.abspath(os.path.join(ROOT, rel))
            try:
                if os.path.samefile(cand_abs, base_abs):
                    continue
            except OSError:
                pass
            newer.append((rel, ymd, pages, md5))
        label = f'{GRADE_ALIAS.get(g, g)}{s}'
        if newer:
            best = newer[0]  # 已按日期降序
            flags.append((label, b, best))
            print(f'  ⚠️ {label}: 发现新版  {best[0]}  ({ymd_str(best[1])})  当前基线 {b["source"]} ({ymd_str(base_ymd)})')
        else:
            print(f'  ✓ {label}: 无新版（基线 {ymd_str(base_ymd)}）')

    print()
    if flags:
        print(f'!! 共 {len(flags)} 册有新版本，建议重新解析并替换 data.js 对应词表：')
        for label, b, best in flags:
            print(f'   - {label}: 用 {best[0]} 重新解析 → 替换 data.js 该册 → 音频重建 → 发布')
        return 1
    print('✓ 全部为当前版次，无新教材。')
    return 0


if __name__ == '__main__':
    sys.exit(main())
