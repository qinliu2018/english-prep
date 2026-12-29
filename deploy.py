# -*- coding: utf-8 -*-
"""
deploy.py —— GitHub Pages 发布【兜底通道】（Git Data API 原子提交）

⚠️ 主通道是 git push，不是本脚本（见《发布操作手册.md》）。
   正常发布请走：git add -A && git commit -m "..." && git push origin main
   —— 一次提交同时带走 站点文件 + audio/index.json + 全部 MP3，单提交原子生效，
   不存在双通道脱节。本脚本只在 **git push 失败**（国内网络直连 github.com 不通、
   API rate limit 等）时作为兜底使用。

本脚本走 api.github.com 的 Git Data API，把 FILES 清单 + audio/index.json 合成
**一个提交**（blob → tree → commit → update ref）。注意它**不经过本地 git**，
也**不含 MP3**（MP3 体积大，只能 git push）——所以用本脚本发布 index.json 时，
必须确保 MP3 已先 git push 到 origin，否则线上索引指向尚不存在的 MP3（404 脱节）。
这也是为什么主通道是 git push：让 index.json 和 MP3 落在同一个提交里，天然不脱节。

凭据：自动使用 Windows 凭据管理器里保存的 GitHub 令牌（git push 用过的那份）。
"""
import argparse
import base64
import hashlib
import json
import os
import re
import subprocess
import sys
import time
import urllib.error
import urllib.parse
import urllib.request

REPO = 'qinliu2018/english-prep'
SITE = 'https://qinliu2018.github.io/english-prep/'
API = 'https://api.github.com'
BRANCH = 'main'
# 需要发布的文件（网页运行所需 + 说明文档）
FILES = ['index.html', 'app.js', 'data.js', 'sw.js', 'manifest.json', 'README.md',
         '发布操作手册.md', '发布流程图.svg',
         'icon-180.png', 'icon-192.png', 'icon-512.png',
         'audio/index.json']   # 音频索引：内容变更需随站点发布（MP3 用 git push 发布）
# 需要从远端删除的历史遗留文件（本地已不在发布清单里）
REMOVED = ['vocab.js']
# 影响页面内容的文件（变化时递增 SW 缓存名）
SITE_FILES = {'index.html', 'app.js', 'data.js', 'manifest.json', 'sw.js',
              'icon-180.png', 'icon-192.png', 'icon-512.png'}
SW_FILE = 'sw.js'
INDEX_JSON = 'audio/index.json'   # 音频索引：走 API 发布，但 MP3 走 git push —— 双通道，易脱节

TOKEN = None


def check_audio_synced(fail=False):
    """发布前防护：若本次要发布 audio/index.json，检查本地 audio/ 是否已提交且推送到 origin。
    双通道脱节风险：index.json 走 API 立刻上线，但 MP3 走 git push；若 MP3 还没 push，
    线上 index 指向的 MP3 就会 404（或残留孤儿）。
    检查两项：①audio/ 有未提交变更 ②本地有触及 audio/ 但未推送的提交。
    任一非空 → fail 时 sys.exit 中止，否则告警。返回是否通过。"""
    if not os.path.exists(INDEX_JSON):
        return True
    try:
        uncommitted = subprocess.run(
            ['git', 'status', '--porcelain', '--', 'audio/'],
            capture_output=True, text=True).stdout.strip()
    except Exception:
        uncommitted = ''
    try:
        unpushed = subprocess.run(
            ['git', 'log', '--oneline', 'origin/%s..HEAD' % BRANCH, '--', 'audio/'],
            capture_output=True, text=True).stdout.strip()
    except Exception:
        unpushed = ''

    if not uncommitted and not unpushed:
        print('>> 音频双通道检查通过：audio/ 已提交且推送到 origin')
        return True

    msg = ['!! 检测到本地 audio/ 有未同步到 origin 的变更：']
    if uncommitted:
        n = len([l for l in uncommitted.splitlines() if l.strip()])
        msg.append('   未提交变更 %d 个（git status audio/）:' % n)
        msg.extend('     ' + l for l in uncommitted.splitlines()[:10])
    if unpushed:
        n = len([l for l in unpushed.splitlines() if l.strip()])
        msg.append('   未推送提交 %d 个（origin/%s..HEAD audio/）:' % (n, BRANCH))
        msg.extend('     ' + l for l in unpushed.splitlines()[:10])
    msg.append('   → 本次要发布 audio/index.json，但 MP3 还没 push 到 origin。')
    msg.append('     若继续，线上索引会指向尚不存在的 MP3（404 脱节）。')
    msg.append('     请先执行：git add audio/ && git commit -m "..." && git push origin %s' % BRANCH)
    msg.append('     再重新运行 deploy.py（加 --force 可跳过此检查，不推荐）。')
    print('\n'.join(msg))
    if fail:
        sys.exit(2)
    return False


def check_git_diverged(fail=True):
    """双通道分叉防护：本脚本经 API 在 origin 上直接建 commit（不经本地 git），
    跑过一次后本地 HEAD 就会落后 origin——此后 git push 主通道会 non-fast-forward 失败。
    发布前先看 git rev-list 两侧差异，非空 → 中止并给恢复指引（git fetch && git reset）。
    rev-list 只比 commit 图不比对文件内容，离线本地也能跑。"""
    try:
        out = subprocess.run(
            ['git', 'rev-list', '--left-right', '--count',
             'origin/%s...HEAD' % BRANCH],
            capture_output=True, text=True)
        if out.returncode != 0:
            print('>> git 差异检查不可用（%s），跳过' % (out.stderr.strip()[:80] or 'unknown'))
            return True
        behind, ahead = [int(x) for x in out.stdout.split()]
    except Exception as e:
        print('>> git 差异检查失败（%s），跳过' % e)
        return True
    if not behind and not ahead:
        return True
    msg = ['!! 本地 git 指针与 origin/%s 已分叉（本地领先 %d / 落后 %d）。' % (BRANCH, ahead, behind)]
    msg.append('   本脚本经 API 直接推 origin，跑过一次后本地会落后——再 git push 主通道会 non-fast-forward 失败。')
    msg.append('   恢复：git fetch origin && git reset --hard origin/%s（工作区改动请先 git stash）' % BRANCH)
    msg.append('   之后一律走 git push 主通道；确要继续用 API 发布可加 --force（不推荐）。')
    print('\n'.join(msg))
    if fail:
        sys.exit(3)
    return False


def get_token():
    global TOKEN
    if TOKEN:
        return TOKEN
    out = subprocess.run(
        ['git', 'credential', 'fill'],
        input=b'protocol=https\nhost=github.com\n\n',
        capture_output=True,
    ).stdout.decode('utf-8', 'ignore')
    for line in out.splitlines():
        if line.startswith('password='):
            TOKEN = line.split('=', 1)[1]
            return TOKEN
    sys.exit('未找到 GitHub 凭据：请先用 git push 成功一次，或运行 gh auth login')


def api(path, data=None, method=None):
    # 路径里的中文/特殊字符需 percent-encoding（保留 / 分隔符）
    path = urllib.parse.quote(path, safe='/:?=&')
    body = None
    if data is not None:
        body = json.dumps(data).encode('utf-8')
    last_err = None
    for attempt in range(3):  # GitHub API 偶发 5xx，重试 2 次
        req = urllib.request.Request(  # 每次重试都新建 Request（复用会污染内部状态）
            API + path,
            method=method or ('POST' if data is not None else 'GET'),
        )
        req.add_header('Authorization', 'token ' + get_token())
        req.add_header('Accept', 'application/vnd.github+json')
        req.add_header('User-Agent', 'english-prep-deploy')
        if body is not None:
            req.add_header('Content-Type', 'application/json; charset=utf-8')
        try:
            with urllib.request.urlopen(req, body, timeout=30) as r:
                txt = r.read()
                return r.status, (json.loads(txt) if txt else None)
        except urllib.error.HTTPError as e:
            detail = e.read().decode('utf-8', 'ignore')[:300]
            if e.code >= 500 and attempt < 2:
                last_err = e
                time.sleep(2 * (attempt + 1))
                continue
            raise RuntimeError('GitHub API %s %s -> HTTP %d: %s' % (method or 'GET', path, e.code, detail)) from e
    raise RuntimeError('GitHub API %s %s -> 重试 3 次仍失败: %s' % (method or 'GET', path, last_err))


def get_remote_sha(path):
    """返回远端当前分支上该文件的 blob sha；不存在返回 None"""
    try:
        _, cur = api('/repos/%s/contents/%s?ref=%s' % (REPO, path, BRANCH))
    except RuntimeError as e:
        if 'HTTP 404' in str(e):
            return None
        raise
    return cur['sha'] if isinstance(cur, dict) else None


def remote_content(path):
    """返回远端文件原始字节；不存在返回 None"""
    try:
        _, cur = api('/repos/%s/contents/%s?ref=%s' % (REPO, path, BRANCH))
    except RuntimeError as e:
        if 'HTTP 404' in str(e):
            return None
        raise
    if not isinstance(cur, dict):
        return None
    return base64.b64decode(cur['content'])


def get_remote_tree():
    _, ref = api('/repos/%s/git/ref/heads/%s' % (REPO, BRANCH))
    return ref['object']['sha']


TEXT_EXT = {'.html', '.js', '.json', '.md', '.svg', '.py', '.txt', '.css'}


def is_text_file(path):
    return os.path.splitext(path)[1].lower() in TEXT_EXT


def norm_bytes(data, path):
    """文本文件统一行尾为 LF 后再比对/上传（避免本地 CRLF 与远端 LF 假变更）；
    二进制文件（png 等）原样保留——其文件头本身含 \\r\\n，不能动"""
    if not is_text_file(path):
        return data
    return data.replace(b'\r\n', b'\n')


def local_norm(path):
    with open(path, 'rb') as fh:
        return norm_bytes(fh.read(), path)


def sha_of(data):
    return hashlib.sha1(b'blob %d\0' % len(data) + data).hexdigest()


def bump_sw_cache(local_src):
    """递增 sw.js 缓存名 eng-prep-vN；返回 (新内容, 是否变化)"""
    m = re.search(r"const CACHE = 'eng-prep-v(\d+)'", local_src)
    if not m:
        return local_src, False
    new = local_src.replace(
        "const CACHE = 'eng-prep-v%s'" % m.group(1),
        "const CACHE = 'eng-prep-v%d'" % (int(m.group(1)) + 1), 1)
    return new, new != local_src


def main():
    ap = argparse.ArgumentParser(
        description='发布本项目到 GitHub Pages（Git Data API 兜底通道；主通道是 git push）')
    ap.add_argument('-m', '--message', default='发布更新', help='commit message')
    ap.add_argument('--dry-run', action='store_true', help='只预览哪些文件会变，不提交')
    ap.add_argument('--sync-git', action='store_true', help='发布后同步本地 git 指针（保留工作区文件）')
    ap.add_argument('--force', action='store_true',
                    help='跳过 audio/ 双通道同步检查与 git 分叉检查'
                         '（不推荐：MP3 未 push 时发布 index 会 404 脱节；指针分叉后 git push 主通道会失败）')
    args = ap.parse_args()

    print('>> 提示：主发布通道是 git push（git add -A && git commit && git push origin main），'
          '一次提交带走站点文件+index.json+MP3，无脱节。本脚本仅在 git push 失败时作兜底。')

    # ---- 0a. 双通道分叉防护：本地指针与 origin 不一致时，本次 API 发布会让分叉加重，
    #         且后续 git push 主通道必然 non-fast-forward 失败——先拦住 ----
    check_git_diverged(fail=not (args.dry_run or args.force))

    # ---- 0. 音频双通道脱节防护（index.json 走 API，MP3 走 git push）----
    # 仅当本次确实要发布 index.json 时才检查；否则（纯站点/文档发布）不拦
    if os.path.exists(INDEX_JSON):
        remote_idx = remote_content(INDEX_JSON)
        will_publish_index = remote_idx is None or sha_of(remote_idx) != sha_of(local_norm(INDEX_JSON))
    else:
        will_publish_index = False
    if will_publish_index and not args.force:
        check_audio_synced(fail=not args.dry_run)   # dry-run 仅告警，正式发布才中止

    # ---- 1. 计算变更集（行尾统一为 LF 后比对）----
    base_tree_sha = get_remote_tree()   # 分支当前 commit 的 tree sha（字符串）
    actions = []   # (path, 'add'|'update'|'delete', local_path|None)
    for f in FILES:
        if not os.path.exists(f):
            print('!! 本地缺少 %s（跳过）' % f)
            continue
        remote = remote_content(f)
        local = local_norm(f)
        if remote is not None and sha_of(remote) == sha_of(local):
            continue  # 内容未变，跳过
        actions.append((f, 'add' if remote is None else 'update', f))
    for f in REMOVED:
        if get_remote_sha(f) is not None:
            actions.append((f, 'delete', None))

    # ---- 2. SW 缓存名递增（站点文件有变化时）----
    site_changed = any(p in SITE_FILES for p, _, _ in actions)
    if site_changed and os.path.exists(SW_FILE):
        src = local_norm(SW_FILE).decode('utf-8')
        new_src, changed = bump_sw_cache(src)
        if changed:
            if not args.dry_run:
                with open(SW_FILE, 'wb') as fh:
                    fh.write(new_src.encode('utf-8'))
                print('>> sw.js 缓存名已递增（本地文件已更新，纳入本次提交）')
            else:
                print('>> sw.js 缓存名将递增（--dry-run 未落盘）')
            # 重新纳入变更集
            if any(p == SW_FILE for p, _, _ in actions):
                actions = [(p, k, lp) for p, k, lp in actions if p != SW_FILE]
            remote = get_remote_sha(SW_FILE)
            actions.append((SW_FILE, 'add' if remote is None else 'update', SW_FILE))

    if not actions:
        print('没有需要发布的变化。')
        return

    print('本次将提交 %d 个变更：' % len(actions))
    for p, k, _ in actions:
        print('  %s %s' % ({'add': '新建', 'update': '更新', 'delete': '删除'}[k], p))

    if args.dry_run:
        print('--dry-run：未提交。')
        return

    # ---- 3. 组装单个提交 ----
    base_sha = None
    _, ref = api('/repos/%s/git/ref/heads/%s' % (REPO, BRANCH))
    base_sha = ref['object']['sha']

    tree_items = []
    for p, k, lp in actions:
        if k == 'delete':
            tree_items.append({'path': p, 'mode': '100644', 'type': 'blob', 'sha': None})
        else:
            content = local_norm(lp)  # 统一 LF 上传，与远端行尾一致
            st, blob = api('/repos/%s/git/blobs' % REPO,
                           {'content': base64.b64encode(content).decode('ascii'),
                            'encoding': 'base64'})
            tree_items.append({'path': p, 'mode': '100644', 'type': 'blob', 'sha': blob['sha']})

    st, tree = api('/repos/%s/git/trees' % REPO,
                   {'base_tree': base_tree_sha, 'tree': tree_items})
    st, commit = api('/repos/%s/git/commits' % REPO,
                     {'message': args.message, 'tree': tree['sha'], 'parents': [base_sha]})
    st, _ = api('/repos/%s/git/refs/heads/%s' % (REPO, BRANCH),
                {'sha': commit['sha']}, method='PATCH')
    print('>> 发布成功：commit %s（原子提交，%d 个文件）' % (commit['sha'][:10], len(actions)))
    print('   稍等 1-2 分钟生效 →', SITE)

    # ---- 4. 可选：同步本地 git 指针 ----
    if args.sync_git:
        try:
            subprocess.run(['git', 'fetch', 'origin'], check=True,
                           stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
            subprocess.run(['git', 'reset', '--mixed', 'origin/' + BRANCH], check=True,
                           stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
            print('>> 本地 git 指针已同步到 origin/%s（工作区文件未动）' % BRANCH)
        except subprocess.CalledProcessError as e:
            print('!! git 同步失败（不影响线上发布）：%s' % e)


if __name__ == '__main__':
    main()
