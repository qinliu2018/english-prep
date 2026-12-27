# -*- coding: utf-8 -*-
"""CI 音频完整性校验：索引 ↔ 文件 ↔ data.js 三方一致。

检查项：
1. 索引里每个条目指向的 mp3 文件都存在且非空
2. 每个文件名 == md5(文本) + '.mp3'（与 gen_tts.py 命名规则一致）
3. 无 0 字节 mp3 文件
4. data.js 全部 en/ex 文本在索引中 100% 覆盖

用法：python test/check_audio.py
退出码：0 通过 / 1 失败
"""
import hashlib
import json
import os
import re
import sys

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
AUDIO_DIR = os.path.join(ROOT, 'audio')
INDEX = os.path.join(AUDIO_DIR, 'index.json')
DATA = os.path.join(ROOT, 'data.js')


def parse_js_str(raw):
    """还原 JS 字符串字面量内容（处理转义）。"""
    return json.loads('"' + raw.replace('"', '\\"') + '"')


def collect_texts():
    src = open(DATA, encoding='utf-8').read()
    texts = set()
    for m in re.finditer(r"(?:en|ex):\s*'((?:[^'\\]|\\.)*)'", src):
        try:
            texts.add(parse_js_str(m.group(1)))
        except Exception:  # noqa: BLE001
            pass
    for m in re.finditer(r'(?:en|ex):\s*"((?:[^"\\]|\\.)*)"', src):
        try:
            texts.add(parse_js_str(m.group(1)))
        except Exception:  # noqa: BLE001
            pass
    return texts


def main():
    idx = json.load(open(INDEX, encoding='utf-8'))
    files = set(f for f in os.listdir(AUDIO_DIR) if f.endswith('.mp3'))
    errors = []

    # 1. 索引条目 → 文件存在且非空
    missing = [t for t, f in idx.items() if f not in files]
    if missing:
        errors.append(f'索引指向不存在的文件 {len(missing)} 条: {missing[:5]}')
    empties = [f for f in files if os.path.getsize(os.path.join(AUDIO_DIR, f)) == 0]
    if empties:
        errors.append(f'0 字节 mp3 文件 {len(empties)} 个: {empties[:5]}')

    # 2. 文件名 == md5(文本)
    bad_md5 = [(t, f) for t, f in idx.items()
               if f != hashlib.md5(t.encode('utf-8')).hexdigest() + '.mp3']
    if bad_md5:
        errors.append(f'MD5 命名不一致 {len(bad_md5)} 条: {bad_md5[:5]}')

    # 3. 孤儿文件（有文件但索引没有）
    indexed = set(idx.values())
    orphans = files - indexed
    if orphans:
        errors.append(f'孤儿 mp3（无索引指向）{len(orphans)} 个: {sorted(orphans)[:5]}')

    # 4. data.js 文本 100% 覆盖
    texts = collect_texts()
    uncovered = sorted(t for t in texts if t not in idx)
    if uncovered:
        errors.append(f'data.js 文本未覆盖 {len(uncovered)}/{len(texts)}: {uncovered[:5]}')

    if errors:
        print('❌ 音频校验失败:')
        for e in errors:
            print('  -', e)
        sys.exit(1)
    print(f'✅ 音频校验通过：索引 {len(idx)} 条 / mp3 {len(files)} 个 / '
          f'data.js 文本 {len(texts)} 条全覆盖，MD5 一致，无空文件')


if __name__ == '__main__':
    main()