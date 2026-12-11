#!/usr/bin/env python3
"""Two-stage zero-drift deconfounded ListNet & zero-ML runtime shortlist replay.

Reads local Fast Context child logs strictly read-only and immutable pre-window
Git tree blobs via `git --no-lazy-fetch` (never touching the mutable checkout).
Learns no file paths, task IDs, or parent IDs; enforces parent-disjoint splits;
absorbs `absent_from_snap` as a nuisance term during fitting and zeroes it at
evaluation; requires exact coordinate + stripped-text match for every snapshot
anchor. Outputs aggregate JSON metrics only.

Zero third-party dependencies (Python 3.9+); uses NumPy when installed for
identical float64 optimization speedup.
"""
import argparse
import collections
import hashlib
import json
import math
import posixpath
import random
import re
import runpy
import sqlite3
import subprocess
import sys
import threading
import time
from pathlib import Path, PurePosixPath

try:
    import numpy as np
except ImportError:
    np = None

SCRIPTS_DIR = Path(__file__).resolve().parent
if str(SCRIPTS_DIR) not in sys.path:
    sys.path.insert(0, str(SCRIPTS_DIR))

from fast_context_passages import EXT, tokens

DEFAULT_WORKSPACE = SCRIPTS_DIR.parent.parent
DEFAULT_DATA = Path.home() / '.kun' / 'data'

REVS = {
    'train': '1a6c8f679baf025f6883cf2370e9c3b162f4310c',
    'archive': 'e645391880a413cbb0eb98fc3a9303704e72fbc6',
    'dev': 'f8a6a38f731572be6293ff3905b2cb885c5e178f',
    'holdout': '3fb5456d3b6ff29745cbe19554dfe2bd98c5dd8a',
    'fresh': '209c7d620f4f04754df03959239bc553d4cb367a',
    'later': '209c7d620f4f04754df03959239bc553d4cb367a',
}

ALIASES = {
    '缓存': 'cache', '权限': 'permission', '会话': 'session', '线程': 'thread',
    '任务': 'task', '事件': 'event', '模型': 'model', '搜索': 'search',
    '检索': 'retrieval', '工具': 'tool', '配置': 'config', '请求': 'request',
    '存储': 'store', '记忆': 'memory', '调度': 'schedule', '重试': 'retry',
    '超时': 'timeout', '渲染': 'render', '测试': 'test', '单测': 'test',
    '回归': 'regression', '组件': 'component', '预算': 'budget', '索引': 'index',
    '取消': 'cancel', '审批': 'approval', '沙箱': 'sandbox', '路径': 'path',
    '文件': 'file', '日志': 'log', '错误': 'error', '异常': 'error',
    '状态': 'state', '上下文': 'context', '压缩': 'compact', '摘要': 'summary',
    '子代理': 'subagent', '委派': 'delegation', '代理': 'agent', '路由': 'route',
    '流式': 'stream', '解码': 'decoder', '编码': 'codec', '消息': 'message',
    '快照': 'snapshot', '恢复': 'resume', '重启': 'restart', '窗口': 'window',
    '菜单': 'menu', '面板': 'panel', '按钮': 'button', '主题': 'theme',
    '样式': 'style', '图标': 'icon', '附件': 'attachment', '图片': 'image',
    '队列': 'queue', '并发': 'concurrent', '限流': 'limit', '钩子': 'hook',
    '插件': 'plugin', '扩展': 'extension', '技能': 'skill', '协议': 'protocol',
    '端口': 'port', '网络': 'network', '连接': 'connect', '同步': 'sync',
    '写入': 'write', '读取': 'read', '删除': 'delete', '更新': 'update',
    '创建': 'create', '初始化': 'init', '启动': 'start', '停止': 'stop',
    '构建': 'build', '打包': 'bundle', '发布': 'release', '安装': 'install',
    '文档': 'doc', '基准': 'benchmark', '性能': 'performance', '优化': 'optimize',
    '排序': 'rank', '截断': 'truncate', '分页': 'page', '符号': 'symbol',
    '证据': 'evidence', '提示词': 'prompt', '模板': 'template', '设置': 'settings',
    '账号': 'account', '登录': 'login', '认证': 'auth', '密钥': 'secret',
    '工作区': 'workspace', '目录': 'directory', '分支': 'branch', '提交': 'commit',
    '侧边栏': 'sidebar', '对话框': 'dialog', '弹窗': 'modal', '通知': 'notification',
    '剪贴板': 'clipboard', '快捷键': 'shortcut', '终端': 'terminal', '编辑器': 'editor',
    '滚动': 'scroll', '焦点': 'focus', '拖拽': 'drag', '上传': 'upload',
    '下载': 'download', '升级': 'update', '校验': 'validate', '解析': 'parse',
    '过滤': 'filter', '合并': 'merge', '拆分': 'split', '映射': 'map',
    '注册': 'register', '广播': 'broadcast', '订阅': 'subscribe', '监听': 'listen',
    '队列化': 'queue', '锁定': 'lock', '释放': 'release', '清理': 'cleanup',
    '生命周期': 'lifecycle', '入口': 'entry', '出口': 'exit', '边界': 'boundary',
    '回退': 'fallback', '降级': 'fallback', '鉴权': 'auth', '隔离': 'isolation',
}

EXPLICIT_PATH = re.compile(r'(?<![\w/.-])((?:[\w.-]+/)+[\w.-]+\.[A-Za-z0-9]{1,8})(?![\w/.-])')
BARE_FILE = re.compile(
    r'(?<![\w/.-])([A-Za-z0-9][A-Za-z0-9._-]{2,}\.'
    r'(?:ts|tsx|js|jsx|mjs|cjs|mts|cts|py|rs|go|java|kt|swift|json|md|css|html|yml|yaml|sql|sh|ps1|c|h|cpp))(?!\w)'
)
BACKTICK = re.compile(r'`([^`\n]{2,120})`')
IDENT = re.compile(r'\b[A-Za-z_$][A-Za-z0-9_$]{3,}\b')
DECL_ML = re.compile(
    r'^(?:export\s+(?:default\s+)?)?(?:declare\s+)?(?:abstract\s+)?(?:async\s+)?'
    r'(?:function\*?|class|interface|type|const|let|var|enum|namespace|def|fn|func|struct|trait|'
    r'pub\s+(?:async\s+)?(?:fn|struct|enum|trait))\s+([A-Za-z_$][A-Za-z0-9_$]{2,})',
    re.M,
)
EXPORT_ML = re.compile(
    r'^export\s+(?:default\s+)?(?:declare\s+)?(?:abstract\s+)?(?:async\s+)?'
    r'(?:function\*?|class|interface|type|const|let|var|enum|namespace)\s+([A-Za-z_$][A-Za-z0-9_$]{2,})',
    re.M,
)
FN_ID = re.compile(
    r'^\s*(?:export\s+(?:default\s+)?)?(?:declare\s+)?(?:abstract\s+)?(?:async\s+)?'
    r'(?:function\*?|class|interface|type|enum|namespace|def|fn|func|struct|trait|mod|impl|'
    r'pub\s+(?:async\s+)?(?:fn|struct|enum|trait))\s+([A-Za-z_$][A-Za-z0-9_$]*)'
)
CONST_FN_ID = re.compile(
    r'^\s*(?:export\s+)?(?:const|let|var)\s+([A-Za-z_$][A-Za-z0-9_$]*)\s*(?::[^=]+)?=\s*(?:async\s+)?(?:\(|function\b)'
)
CONST_VAL_ID = re.compile(r'^\s*(?:export\s+)?(?:const|let|var)\s+([A-Za-z_$][A-Za-z0-9_$]*)')
METHOD_DEF = re.compile(
    r'^\s*(?:public\s+|private\s+|protected\s+|static\s+|override\s+|readonly\s+|async\s+)+'
    r'[A-Za-z_$][A-Za-z0-9_$]*\s*(?:<[^>]*>)?\s*\('
)
IMP_RE = re.compile(r'^\s*(?:import\b|from\b|export\s+(?:type\s+)?\{|\}\s+from\b|require\(|export\s+\*\s+from\b)')
CMT_RE = re.compile(r'^\s*(?://|/\*|\*|#)')
TEST_RE = re.compile(
    r'(?:^|/)(?:__tests__|__mocks__|__snapshots__|__fixtures__|test|tests|spec|specs|e2e|fixtures?|mocks?|bench|benchmarks?)/|'
    r'(?:^|[._/-])(?:test|tests|spec|specs|bench|stories|story)(?:[._-]|$)|(?:^|/)test_',
    re.I,
)
DOC_RE = re.compile(r'(?:^|/)(?:docs?|documentation|changelogs?)/|\.(?:md|mdx|rst|adoc)$', re.I)
DATA_RE = re.compile(r'\.(?:json|lock|ya?ml|toml|csv|tsv|txt|snap|svg|xml|log|css|scss|html)$', re.I)
GEN_RE = re.compile(r'\.d\.ts$|(?:^|/)(?:generated|gen|__generated__|dist|build)/', re.I)
REL_IMPORT = re.compile(r'''(?:\bfrom\s*|\bimport\s*(?:\(\s*)?|\brequire\(\s*)['"](\.{1,2}/[^'"\n]+)['"]''')
CODE_EXTS = ('.ts', '.tsx', '.js', '.jsx', '.mjs', '.cjs', '.py', '.rs', '.go', '.java', '.kt', '.swift')

# Runtime-ranking constants matching kun/src/adapters/tool/fast-context-ranking.ts.
FC_STOP = frozenset(
    'about after again also and any are before but can code does each file files find for from get has have how '
    'into its just line lines look make more not only other out over path repo repository return same should show '
    'some such than that the their them then there these this those through use used uses using what when where '
    'which while who why will with within without you your inspect explain trace locate evidence implementation '
    'exact relevant cite summarize task'.split()
)
FC_TEST_SEG = frozenset(
    '__tests__ __mocks__ __snapshots__ __fixtures__ test tests spec specs fixture fixtures e2e bench benchmark '
    'benchmarks example examples demo demos stories storybook mocks testdata testing smoke'.split()
)
FC_DOC_SEG = frozenset('doc docs documentation changelog changelogs release releases'.split())
FC_DATA_EXT = frozenset('json lock yaml yml toml csv tsv txt snap svg xml log'.split())
FC_DOC_EXT = frozenset('md mdx rst adoc'.split())
FC_TEST_TERMS = frozenset('test tests spec specs vitest jest fixture fixtures e2e bench benchmark'.split())
FC_DOC_TERMS = frozenset('doc docs readme documentation changelog markdown guide'.split())
FC_DATA_TERMS = frozenset('json yaml yml toml config configuration lock manifest package settings'.split())
FC_TEST_BASE = re.compile(r'(?:^|[._-])(?:test|tests|spec|specs|bench|stories|story)(?:[._-]|$)|^test_', re.I)

# Locked default (overridable via CLI for ablations): CLEAN_NF (77 domain-general orthogonal features).
DEFAULT_FEATURE_MODE = 'clean_nf'
DEFAULT_SYM_HINT_LEX = True
DEFAULT_DIR_PEN = 0.0
DEFAULT_L2 = 25.0
DEFAULT_LINE_L2 = 18.0
DEFAULT_SD_FLOOR = 0.25

RT_MAX_FILE_BYTES = 128 * 1024
RT_MAX_BODY_BYTES = 24 * 1024
RT_MAX_BODY_TOKENS = 2500
RT_MAX_BODY_READS = 24

RT_OBS_FEATURE_NAMES = (
    'is_cur_grep', 'is_pri_grep', 'is_glob_cur', 'is_glob_pri', 'is_exp_only', 'is_ext_only',
    'calls_ge2', 'cur_grep_unt_rr_max', 'cur_grep_rlogn_sum', 'cur_grep_inv_unt_max',
    'cur_glob_unt_rr_max', 'cur_glob_inv_unt_max', 'pri_glob_rr_max',
    'is_top1_cur_grep', 'is_narrow_grep', 'is_narrow_glob',
    'log_max_br_cnt', 'br_iff_max', 'log_surf_cnt_max',
    'has_exp_fn_p', 'has_exp_const_p', 'has_loc_fn_p', 'has_method_def', 'all_imp', 'all_ic',
    'log_ndist', 'hit_share_max', 'obs_q', 'exact_sym',
    'is_exp', 'is_base_task', 'is_stem_exact', 'pdir_in_task',
    'q_stem_idf', 'q_stem_pidf', 'q_stem_cov', 'apat_stem_idf', 'q_path_idf', 'max_task_stem',
    'is_test', 'test_and_intent', 'is_doc', 'doc_and_intent',
    'is_data', 'data_and_intent', 'is_gen', 'is_code',
    'depth', 'dir_arg_exact', 'same_dir_exp', 'log_dir_grep_cnt',
    'adj2_seen', 'call_has_seen', 'read_dir_exact', 'read_stem_ov', 'read_lcp',
    'is_read_peer', 'read_imp_direct', 'exact_owner', 'owner_jacc', 'sym_def_sc', 'name_ext',
    'rel_obs_q', 'rel_q_stem',
)
RT_BODY_FEATURE_NAMES = (
    'bma_rel', 'bma_rr', 'qcov', 'bma_nongrep', 'body_br_frac',
    'exp_q', 'decl_task_sym', 'head_q', 'head_q_nongrep', 'log_prefix_lines',
    'rel_exp_q', 'rel_head_q',
)
RT_LINE_FEATURE_NAMES = (
    'is_imp', 'is_cmt', 'exp_fn_p', 'exp_const_p', 'loc_fn_p', 'method', 'is_first_ni',
    'rel_pos', 'mid_pref', 'cov80_rel', 'cov140_rel', 'lbi_norm', 'calls_ge2',
    'is_cur', 'is_foc', 'inv_ln', 'q_idf_frac', 'p_idf_frac',
    'n_le_30', 'n_31_120', 'n_121_240', 'n_le_150', 'log_n',
)


def is_test_intent(text):
    low = text.lower()
    return bool(re.search(r'\b(?:tests?|specs?|vitest|jest|e2e|unit\s+test|test\s+file|test\s+case)\b', low)) or any(
        k in text for k in ('测试', '单测', '测试用例')
    )


def is_doc_intent(text):
    low = text.lower()
    return bool(re.search(r'\b(?:readme|docs?|markdown|changelog|documentation|guide)\b', low)) or ('文档' in text)


def is_data_intent(text):
    low = text.lower()
    return bool(re.search(r'\b(?:package\.json|tsconfig|json|yaml|yml|toml|manifest|css|scss|html|stylesheet)\b', low)) or any(
        k in text for k in ('样式', '配置文件')
    )


def query_tokens(text):
    return set(tokens(text)) | {v for k, v in ALIASES.items() if k in text}


def strong_symbols(text):
    out = set()
    for s in IDENT.findall(text):
        if '_' in s or any(ch.isupper() for ch in s[1:]) or (s[0].isupper() and any(ch.islower() for ch in s[1:])):
            out.add(s)
    for bt in BACKTICK.findall(text):
        out.update(IDENT.findall(bt))
    return out


def compile_pattern_and_branches(pat):
    if not pat or len(pat) > 220:
        return None, []
    try:
        rx = re.compile(pat, re.I)
    except re.error:
        rx = re.compile(re.escape(pat), re.I)
    branches = []
    if '|' in pat:
        stripped = pat.strip()
        for prefix in (r'\b(?:', '(?:', r'\b(', '('):
            if stripped.startswith(prefix) and stripped.endswith(')'):
                stripped = stripped[len(prefix):-1]
                break
        if stripped.endswith(r'\b'):
            stripped = stripped[:-2]
        parts = [b.strip().strip('^$') for b in stripped.split('|')]
        parts = [b for b in parts if 2 <= len(b) <= 80]
        if len(parts) >= 2:
            for b in parts[:12]:
                try:
                    branches.append((b.lower(), re.compile(b, re.I)))
                except re.error:
                    branches.append((b.lower(), re.compile(re.escape(b), re.I)))
    return rx, branches


def classify_line(line_text, rx):
    """Return compact syntactic role flags for one trimmed source line."""
    if IMP_RE.match(line_text):
        return 'imp'
    if CMT_RE.match(line_text):
        return 'cmt'
    exported = line_text.lstrip().startswith('export ')
    m = FN_ID.match(line_text) or CONST_FN_ID.match(line_text)
    if m:
        if rx is not None and rx.search(m.group(1)):
            return 'exp_fn_p' if exported else 'loc_fn_p'
        return 'exp_other' if exported else 'decl'
    m2 = CONST_VAL_ID.match(line_text)
    if m2 and exported:
        if rx is not None and rx.search(m2.group(1)):
            return 'exp_const_p'
        return 'exp_other'
    if METHOD_DEF.match(line_text):
        return 'method'
    return 'body'


def extract_explicit_files(task_text, raw_hints, known_files, seen):
    """Combine task-embedded file paths and structured file hints, excluding single-file grep path args."""
    cleaned = [h.strip().rstrip('/') for h in raw_hints if h and not h.startswith('/') and '..' not in h.split('/')]
    file_hints = {h for h in cleaned if h in known_files or '.' in h.rsplit('/', 1)[-1]}
    task_files = set(EXPLICIT_PATH.findall(task_text))
    explicit = (file_hints | task_files) - seen
    explicit_dirs = {p.rsplit('/', 1)[0] for p in (file_hints | task_files) if '/' in p}
    return explicit, explicit_dirs


def filter_discoveries(discoveries, step, owners, contract):
    out = []
    for d in discoveries:
        if contract == 'single':
            continue
        if contract == 'prior_sub' and not (d['step'] < step and owners <= d['owners']):
            continue
        if contract == 'sub' and not (d['step'] <= step and owners <= d['owners']):
            continue
        if contract == 'ov' and not (d['step'] <= step and bool(owners & d['owners'])):
            continue
        if contract == 'any' and not (d['step'] <= step):
            continue
        out.append(d)
    return out


def is_line_hit(path, line, text, targets, labels):
    if text is None:
        return any(t == path and lo <= line <= hi for t, lo, hi in targets)
    stripped = text.strip()
    return any(
        t == path and lo <= line <= hi and line - lo < len(content) and content[line - lo].strip() == stripped
        for t, lo, hi, content in labels
    )


def resolve_rel(base_path, spec, known):
    dest = posixpath.normpath(posixpath.join(posixpath.dirname(base_path), spec))
    if dest.startswith(('../', '/')) or dest in ('.', '..'):
        return None
    if dest in known:
        return dest
    stem, ext = posixpath.splitext(dest)
    if ext:
        variants = {'.js': ('.ts', '.tsx'), '.jsx': ('.tsx',), '.mjs': ('.mts',), '.cjs': ('.cts',)}.get(ext, ())
        return next((stem + e for e in variants if stem + e in known), None)
    exts = ('.ts', '.tsx', '.mts', '.cts', '.js', '.jsx', '.mjs', '.cjs')
    return next((b + e for b in (dest, dest + '/index') for e in exts if b + e in known), None)


def impl_test_peers(path):
    if '.test.' in path:
        return [path.replace('.test.', '.')]
    if '.spec.' in path:
        return [path.replace('.spec.', '.')]
    base = path.rsplit('/', 1)[-1]
    if '.' in base:
        stem, ext = path.rsplit('.', 1)
        return [f'{stem}.test.{ext}', f'{stem}.spec.{ext}']
    return []


def lcp_segments(a, b):
    k = 0
    for x, y in zip(a.split('/')[:-1], b.split('/')[:-1]):
        if x == y:
            k += 1
        else:
            break
    return k


def deconfound_snapshot_block(snap_rows, in_snap_flags):
    """Mean-impute snapshot features for files absent from the frozen pre-window tree."""
    if not snap_rows:
        return [], []
    width = len(snap_rows[0])
    in_idxs = [i for i, flag in enumerate(in_snap_flags) if flag]
    if in_idxs:
        means = [sum(snap_rows[i][j] for i in in_idxs) / len(in_idxs) for j in range(width)]
    else:
        means = [0.0] * width
    out = [list(row) if flag else list(means) for row, flag in zip(snap_rows, in_snap_flags)]
    nuisance = [0.0 if flag else 1.0 for flag in in_snap_flags]
    return out, nuisance


def fit_listnet(groups, l2=25.0, sd_floor=0.25, has_nuisance=True, lr=0.30, steps=85, force_python=False):
    """Fit convex L2-regularized ListNet (uniform mass over positives).

    When `has_nuisance` is True, the last column absorbs snapshot-absence bias
    with light regularization (0.5) during training and is strictly zeroed out
    in the returned weights.
    """
    valid = [(xs, ys) for xs, ys in groups if len(ys) > 1 and 0.0 < sum(ys) < len(ys)]
    if not valid:
        dim = len(groups[0][0][0]) if groups and groups[0][0] else 0
        return [0.0] * dim, [0.0] * dim, [1.0] * dim

    if np is not None and not force_python:
        lens = np.array([len(ys) for _, ys in valid], dtype=np.int64)
        starts = np.zeros(len(valid), dtype=np.int64)
        starts[1:] = np.cumsum(lens[:-1])
        gid = np.repeat(np.arange(len(valid), dtype=np.int64), lens)
        xr = np.vstack([np.asarray(xs, dtype=np.float64) for xs, _ in valid])
        y = np.concatenate([np.asarray(ys, dtype=np.float64) for _, ys in valid])
        mu = xr.mean(axis=0)
        sd = np.maximum(xr.std(axis=0), sd_floor)
        if has_nuisance:
            mu[-1] = 0.0
            sd[-1] = 1.0
        x = (xr - mu) / sd
        pp = y / np.add.reduceat(y, starts)[gid]
        reg = np.full(x.shape[1], l2, dtype=np.float64)
        if has_nuisance:
            reg[-1] = 0.5
        w = np.zeros(x.shape[1], dtype=np.float64)
        m = np.zeros_like(w)
        v = np.zeros_like(w)
        nit = float(len(valid))
        for t in range(1, steps + 1):
            s = x @ w
            ea = np.exp(np.clip(s - np.maximum.reduceat(s, starts)[gid], -40.0, 40.0))
            pa = ea / np.add.reduceat(ea, starts)[gid]
            g = (x.T @ (pa - pp) + reg * w) / nit
            m = 0.9 * m + 0.1 * g
            v = 0.999 * v + 0.001 * (g * g)
            mhat = m / (1.0 - 0.9 ** t)
            vhat = v / (1.0 - 0.999 ** t)
            w -= lr * mhat / (np.sqrt(vhat) + 1e-8)
        if has_nuisance:
            w[-1] = 0.0
        return w.tolist(), mu.tolist(), sd.tolist()

    # Exact float64 pure-Python fallback.
    dim = len(valid[0][0][0])
    total = sum(len(ys) for _, ys in valid)
    mu = [0.0] * dim
    for xs, _ in valid:
        for row in xs:
            for j, val in enumerate(row):
                mu[j] += val
    mu = [c / total for c in mu]
    var = [0.0] * dim
    for xs, _ in valid:
        for row in xs:
            for j, val in enumerate(row):
                d = val - mu[j]
                var[j] += d * d
    sd = [max(math.sqrt(v / total), sd_floor) for v in var]
    if has_nuisance:
        mu[-1] = 0.0
        sd[-1] = 1.0
    std_groups = []
    for xs, ys in valid:
        pos_sum = float(sum(ys))
        std_xs = [[(row[j] - mu[j]) / sd[j] for j in range(dim)] for row in xs]
        pp = [yv / pos_sum for yv in ys]
        std_groups.append((std_xs, pp))
    reg = [l2] * dim
    if has_nuisance:
        reg[-1] = 0.5
    w = [0.0] * dim
    m = [0.0] * dim
    v = [0.0] * dim
    nit = float(len(valid))
    for t in range(1, steps + 1):
        grad = [0.0] * dim
        for std_xs, pp in std_groups:
            scores = [sum(r[j] * w[j] for j in range(dim)) for r in std_xs]
            smax = max(scores)
            exps = [math.exp(max(-40.0, min(40.0, sc - smax))) for sc in scores]
            denom = sum(exps)
            for r, ev, pv in zip(std_xs, exps, pp):
                diff = (ev / denom) - pv
                for j in range(dim):
                    grad[j] += r[j] * diff
        b1 = 1.0 - 0.9 ** t
        b2 = 1.0 - 0.999 ** t
        for j in range(dim):
            gj = (grad[j] + reg[j] * w[j]) / nit
            m[j] = 0.9 * m[j] + 0.1 * gj
            v[j] = 0.999 * v[j] + 0.001 * gj * gj
            w[j] -= lr * (m[j] / b1) / (math.sqrt(v[j] / b2) + 1e-8)
    if has_nuisance:
        w[-1] = 0.0
    return w, mu, sd


def predict_linear(model, rows):
    w, mu, sd = model
    if np is not None:
        arr = np.asarray(rows, dtype=np.float64)
        return (((arr - np.asarray(mu)) / np.asarray(sd)) @ np.asarray(w)).tolist()
    dim = len(w)
    return [sum(((r[j] - mu[j]) / sd[j]) * w[j] for j in range(dim)) for r in rows]


def select_top_indices(scores, eligible, pdirs=None, dir_pen=0.0, k=5):
    order = sorted(eligible, key=lambda i: (-scores[i], i))
    if dir_pen <= 0.0 or pdirs is None:
        return order[:k]
    rem = order[:25]
    picked = []
    counts = collections.Counter()
    while rem and len(picked) < k:
        best_pos = 0
        best_val = -1e18
        for pos, idx in enumerate(rem):
            d = pdirs[idx]
            val = scores[idx] - (dir_pen * (counts[d] - 1) if (d and counts[d] >= 2) else 0.0)
            if val > best_val:
                best_val = val
                best_pos = pos
        chosen = rem.pop(best_pos)
        picked.append(chosen)
        if pdirs[chosen]:
            counts[pdirs[chosen]] += 1
    return picked


def fc_words(text):
    out = []
    for chunk in re.split(r'[^A-Za-z0-9]+', text):
        if not chunk:
            continue
        s = re.sub(r'([A-Z]+)([A-Z][a-z])', r'\1 \2', re.sub(r'([a-z0-9])([A-Z])', r'\1 \2', chunk))
        parts = [p for p in s.split(' ') if p]
        out.extend(p.lower() for p in parts)
        if len(parts) > 1:
            out.append(chunk.lower())
    return out


def fc_query_terms(text):
    out = []
    seen = set()
    for w in fc_words(text):
        if len(w) < 3 or w in FC_STOP or w.isdigit() or w in seen:
            continue
        seen.add(w)
        out.append(w)
        if len(out) >= 48:
            break
    return out


def fc_score_path(path, q_terms, p_terms, hinted=False):
    segs = path.split('/')
    base = segs[-1]
    words = set(fc_words(path))
    bwords = set(fc_words(base))
    sc = 0.0
    for t in p_terms:
        if t in bwords:
            sc += 4.0
        elif t in words:
            sc += 2.0
    qh = 0
    for t in q_terms:
        if qh >= 4:
            break
        if t in words:
            sc += 1.5 if t in bwords else 1.0
            qh += 1
    if hinted:
        sc += 4.0
    all_t = set(q_terms) | set(p_terms)
    if (any(s.lower() in FC_TEST_SEG for s in segs[:-1]) or FC_TEST_BASE.search(base)) and not (all_t & FC_TEST_TERMS):
        sc -= 4.0
    if any(s.lower() in FC_DOC_SEG for s in segs[:-1]) and not (all_t & FC_DOC_TERMS):
        sc -= 2.5
    ext = base.rsplit('.', 1)[1].lower() if '.' in base else ''
    if ext in FC_DOC_EXT and not (all_t & FC_DOC_TERMS):
        sc -= 1.5
    if ext in FC_DATA_EXT and not (all_t & FC_DATA_TERMS):
        sc -= 1.5
    if base.lower().endswith('.d.ts') or re.search(r'(?:^|/)(?:generated|gen|__generated__)/', path, re.I):
        sc -= 1.0
    return sc - 0.15 * max(0, len(segs) - 1)


def zero_ml_shortlist(case, tree, mode='single', path_anchor_mode='decl40'):
    """Offline mirror of kun/src/adapters/tool/fast-context-shortlist.ts."""
    owners = case['owners']
    seen = case['seen']
    task = case['task']
    pattern = case['pattern']
    q_list = fc_query_terms(task)
    q_set = set(q_list)
    p_list = fc_query_terms(re.sub(r'\\[a-zA-Z]', ' ', pattern))
    test_int = bool((q_set | set(p_list)) & FC_TEST_TERMS) or ('测试' in task or '单测' in task)

    focal_paths = list(dict.fromkeys(p for p, _, _ in case['rows']))
    calls = [dict(is_cur=True, kind='grep', paths=focal_paths, lines=case['rows'], pattern=pattern)]
    for d in filter_discoveries(case['discoveries'], case['step'], owners, mode):
        calls.append(dict(is_cur=(d['step'] == case['step']), kind=d['kind'], paths=d['paths'], lines=d['lines'], pattern=d['args'].get('pattern', '')))

    exp_files, _ = extract_explicit_files(task, case['hints'], tree.blobs, seen)
    bare_names = set(BARE_FILE.findall(task))

    files = {}
    def get_f(p):
        e = files.get(p)
        if e is None:
            e = dict(call_score=0.0, grep_calls=0, glob_calls=0, best_role=0.0, br_bonus=0.0,
                     all_imp=True, all_ic=True, has_line=False, u_q=set(), u_p=set(), hit_share=0.0, lines={})
            files[p] = e
        return e

    role_fw = {'exp_fn_p': 2.1, 'exp_const_p': 2.1, 'loc_fn_p': 1.1, 'method': 1.0, 'exp_other': 0.8, 'decl': 0.25, 'body': 0.0, 'cmt': -0.2, 'imp': -0.4}
    role_lw = {'exp_fn_p': 2.0, 'exp_const_p': 2.0, 'loc_fn_p': 1.2, 'method': 1.1, 'exp_other': 0.8, 'decl': 0.4, 'body': 0.0, 'cmt': -0.3, 'imp': -1.8}

    for call in calls:
        upaths = [p for p in dict.fromkeys(call['paths']) if p not in seen]
        if not upaths:
            continue
        unt = [p for p in upaths if (test_int or not TEST_RE.search(p))]
        nunt = max(1, len(unt))
        untr = {p: i + 1 for i, p in enumerate(unt)}
        inv_logn = 1.0 / math.log2(1.5 + nunt)
        inv_n = 1.0 / (0.8 + nunt)
        cpat = call['pattern'] if call['kind'] == 'grep' else ''
        cp_set = set(fc_query_terms(re.sub(r'\\[a-zA-Z]', ' ', cpat)))
        rx, brs = compile_pattern_and_branches(cpat) if cpat else (None, [])
        lcnt = collections.Counter(p for p, n, _ in call['lines'] if p not in seen and type(n) is int and n > 0)
        tot_l = max(1, sum(lcnt.values()))
        f_brs = collections.defaultdict(set)
        bdf = collections.Counter()
        if brs:
            for p, n, txt in call['lines']:
                if p in seen or type(n) is not int or n <= 0:
                    continue
                t300 = txt[:300]
                for bi, (_, brx) in enumerate(brs):
                    if brx.search(t300):
                        f_brs[p].add(bi)
            pool = unt if unt else upaths
            for p in pool:
                for bi in f_brs.get(p, ()):
                    bdf[bi] += 1
            npool = max(1, len(pool))
        for idx, p in enumerate(upaths, 1):
            e = get_f(p)
            rn = untr.get(p)
            rr = (1.0 / rn) if rn is not None else (0.25 / idx)
            nb = inv_n if rn is not None else 0.0
            if call['kind'] == 'grep':
                e['grep_calls'] += 1
                e['call_score'] += ((2.4 * rr + 1.8 * nb) * inv_logn + 1.4) if call['is_cur'] else ((1.1 * rr + 0.8 * nb) * inv_logn + 0.55)
                e['hit_share'] = max(e['hit_share'], lcnt[p] / tot_l)
                if brs and f_brs.get(p):
                    bs = f_brs[p]
                    iffs = [math.log1p(npool / max(1, bdf[bi])) for bi in bs]
                    e['br_bonus'] = max(e['br_bonus'], 0.85 * min(3, len(bs) - 1) + 0.45 * max(iffs))
            else:
                e['glob_calls'] += 1
                e['call_score'] += ((1.8 * rr + 2.2 * nb) * inv_logn + 0.35) if call['is_cur'] else ((0.6 * rr + 0.8 * nb) * inv_logn)
        if call['kind'] != 'grep':
            continue
        for p, n, txt in call['lines']:
            e = files.get(p)
            if e is None or type(n) is not int or n <= 0:
                continue
            t300 = txt.strip()[:300]
            if not t300:
                continue
            e['has_line'] = True
            role = classify_line(t300, rx)
            if role != 'imp':
                e['all_imp'] = False
            if role not in ('imp', 'cmt'):
                e['all_ic'] = False
            e['best_role'] = max(e['best_role'], role_fw[role])
            ws = set(fc_words(t300))
            qh = len(ws & q_set)
            ph = len(ws & cp_set)
            e['u_q'].update(ws & q_set)
            e['u_p'].update(ws & cp_set)
            lsc = role_lw[role] + min(qh, 5) * 0.45 + min(ph, 4) * 0.65 + (0.25 if n <= 150 else 0.0)
            if brs and f_brs.get(p):
                lsc += 0.35 * min(3, sum(1 for bi in f_brs[p] if brs[bi][1].search(t300)))
            cw = 0.15 if role == 'imp' else (1.5 if role in ('exp_fn_p', 'exp_const_p', 'loc_fn_p', 'method') else 1.0)
            prev = e['lines'].get(n)
            if prev is None:
                e['lines'][n] = [lsc, 1, cw]
            else:
                prev[0] = max(prev[0], lsc)
                prev[1] += 1
                prev[2] = max(prev[2], cw)

    if mode != 'single':
        for p in exp_files:
            get_f(p)['call_score'] += 2.2
        for nm in bare_names:
            for p in tree.by_base.get(nm, ()):
                if p not in seen:
                    get_f(p)['call_score'] += 1.2

    scored = []
    for p, e in files.items():
        base = p.rsplit('/', 1)[-1]
        ps = fc_score_path(p, q_list, p_list) * 0.38
        if p in exp_files:
            ps += 2.4
        elif base in bare_names:
            ps += 1.6
        sc = (
            e['call_score'] + ps
            + (0.9 if (e['grep_calls'] + e['glob_calls']) >= 2 else 0.0)
            + (0.7 if e['grep_calls'] >= 1 and e['glob_calls'] >= 1 else 0.0)
            + e['best_role'] + e['br_bonus']
            + min(8, len(e['u_q'])) * 0.48 + min(5, len(e['u_p'])) * 0.25
            + e['hit_share'] * 1.4 + math.log1p(len(e['lines'])) * 0.55
            - (1.4 if (e['has_line'] and e['all_ic']) else (0.9 if (e['has_line'] and e['all_imp']) else 0.0))
        )
        scored.append((sc, p, e))
    scored.sort(key=lambda item: (-item[0], item[1]))
    out = []
    for _, p, e in scored:
        if e['lines']:
            ns = sorted(e['lines'])[:60]
            cov = [sum(e['lines'][nk][1] * e['lines'][nk][2] * math.exp(-abs(nk - nj) / 80.0) for nk in ns) for nj in ns]
            mc = max(1e-6, max(cov))
            bi = max(range(len(ns)), key=lambda j: e['lines'][ns[j]][0] + 1.2 * (cov[j] / mc) + 0.5 * min(2, e['lines'][ns[j]][1] - 1))
            out.append((p, ns[bi], None))
        elif mode != 'single':
            anc = tree.first_ne.get(p) if path_anchor_mode == 'first_nonempty' else tree.top_decl_anchor(p)
            if anc:
                out.append((p, anc[0], anc[1]))
        if len(out) == 5:
            break
    return out


class TreeSnapshot:
    """In-memory read-only snapshot loaded directly from an immutable Git tree revision."""

    def __init__(self, workspace, rev, needed_paths=None, full_body_df=True, max_file_bytes=256 * 1024):
        self.workspace = workspace
        self.rev = rev
        self.full_body_df = full_body_df
        self.max_file_bytes = max_file_bytes
        self.blobs = {}
        self.blob_sizes = {}
        self.line_counts = {}
        self.first_ne = {}
        self.top_decl = {}
        self.sym_to_files = {}
        self.file_exp_toks = {}
        self.file_decl_syms = {}
        self.file_head_toks = {}
        self.ftf = {}
        self.rt_body_cache = {}
        self.df = collections.Counter()
        self.stem_df = collections.Counter()
        self.by_base = collections.defaultdict(list)
        self._stem_toks = {}
        self._path_toks = {}
        self._lines_cache = {}
        self._batch_proc = None
        self._pat_cache = {}
        self.chunks_count = 0
        self.files_count = 0
        self._load(needed_paths)

    def close(self):
        if self._batch_proc is not None:
            try:
                self._batch_proc.stdin.close()
                self._batch_proc.stdout.close()
                self._batch_proc.wait(timeout=5)
            except Exception:
                self._batch_proc.kill()
            self._batch_proc = None

    def _load(self, needed_paths):
        git = ['git', '--no-lazy-fetch', '-C', str(self.workspace)]
        entries = subprocess.check_output(git + ['ls-tree', '-rlz', self.rev]).split(b'\0')
        s2f = collections.defaultdict(list)
        to_read = []
        for entry in entries:
            if not entry:
                continue
            head, raw_path = entry.split(b'\t', 1)
            mode, kind, sha, size = head.split()
            path = raw_path.decode('utf-8', 'replace')
            byte_size = int(size)
            if mode not in (b'100644', b'100755') or kind != b'blob' or byte_size > self.max_file_bytes:
                continue
            if PurePosixPath(path).suffix[1:].lower() not in EXT or path.endswith(('.min.js', '.min.css', 'package-lock.json')):
                continue
            self.blobs[path] = sha.decode('ascii')
            self.blob_sizes[path] = byte_size
            to_read.append((sha, path))
        with subprocess.Popen(git + ['cat-file', '--batch'], stdin=subprocess.PIPE, stdout=subprocess.PIPE) as proc:
            def feed():
                try:
                    proc.stdin.write(b''.join(sha + b'\n' for sha, _ in to_read))
                finally:
                    proc.stdin.close()
            feeder = threading.Thread(target=feed, daemon=True)
            feeder.start()
            try:
                for sha, path in to_read:
                    header = proc.stdout.readline().split()
                    if header[:2] != [sha, b'blob']:
                        raise RuntimeError('unavailable Git blob')
                    raw = proc.stdout.read(int(header[2]))
                    if proc.stdout.read(1) != b'\n':
                        raise RuntimeError('invalid Git batch framing')
                    if b'\0' in raw:
                        del self.blobs[path]
                        continue
                    text = raw.decode('utf-8', 'replace')
                    lines = text.split('\n')
                    self.files_count += 1
                    self.line_counts[path] = len(lines)
                    base = path.rsplit('/', 1)[-1]
                    self.by_base[base].append(path)
                    stem = base.rsplit('.', 1)[0] if '.' in base else base
                    st = frozenset(tokens(stem))
                    self._stem_toks[path] = st
                    for t in st:
                        self.stem_df[t] += 1
                    first = None
                    decl_hit = None
                    for n, raw_line in enumerate(lines[:64], 1):
                        trimmed = raw_line.strip()[:300]
                        if not trimmed:
                            continue
                        if first is None:
                            first = (n, trimmed)
                        if decl_hit is None and n <= 40 and classify_line(trimmed, None) in ('exp_other', 'decl', 'method'):
                            decl_hit = (n, trimmed)
                        if first and (decl_hit or n > 40):
                            break
                    if first:
                        self.first_ne[path] = first
                    if decl_hit or first:
                        self.top_decl[path] = decl_hit or first
                    if not self.full_body_df:
                        exps = EXPORT_ML.findall(text)
                        decls = DECL_ML.findall(text)
                        for sym in (set(exps[:40]) or set(decls[:30])):
                            if len(s2f[sym]) < 16:
                                s2f[sym].append(path)
                        if needed_paths is None or path in needed_paths:
                            self.rt_body_cache[path] = summarize_runtime_prefix(raw[:RT_MAX_BODY_BYTES])
                        continue
                    exps = EXPORT_ML.findall(text)
                    decls = DECL_ML.findall(text)
                    for sym in (set(exps[:40]) or set(decls[:30])):
                        if len(s2f[sym]) < 16:
                            s2f[sym].append(path)
                    keep = needed_paths is None or path in needed_paths
                    if keep:
                        self.file_decl_syms[path] = frozenset(decls[:80])
                        et = set()
                        for sym in (exps[:60] if exps else decls[:60]):
                            et.update(tokens(sym))
                        self.file_exp_toks[path] = frozenset(et)
                        self.file_head_toks[path] = frozenset(tokens('\n'.join(lines[:80])[:12000]))
                    cnt = collections.Counter() if keep else None
                    dl = 0
                    for i in range(0, len(lines), 24):
                        btoks = tokens('\n'.join(line[:1000] for line in lines[i:i + 24]))
                        if not btoks:
                            continue
                        self.chunks_count += 1
                        for t in set(btoks):
                            self.df[t] += 1
                        if keep and dl < 6000:
                            dl += len(btoks)
                            cnt.update(btoks)
                    if keep:
                        self.ftf[path] = (dl, dict(cnt))
            finally:
                feeder.join(timeout=5)
        if proc.returncode:
            raise RuntimeError('git cat-file failed')
        self.sym_to_files = dict(s2f)

    def _ensure_loaded(self, path):
        if path in self.ftf or path not in self.blobs:
            return
        lines = self.lines(path)
        text = '\n'.join(lines)
        exps = EXPORT_ML.findall(text)
        decls = DECL_ML.findall(text)
        self.file_decl_syms[path] = frozenset(decls[:80])
        et = set()
        for sym in (exps[:60] if exps else decls[:60]):
            et.update(tokens(sym))
        self.file_exp_toks[path] = frozenset(et)
        self.file_head_toks[path] = frozenset(tokens('\n'.join(lines[:80])[:12000]))
        cnt = collections.Counter()
        dl = 0
        for i in range(0, len(lines), 24):
            btoks = tokens('\n'.join(line[:1000] for line in lines[i:i + 24]))
            if btoks and dl < 6000:
                dl += len(btoks)
                cnt.update(btoks)
        self.ftf[path] = (dl, dict(cnt))

    def lines(self, path):
        cached = self._lines_cache.get(path)
        if cached is not None:
            return cached
        sha = self.blobs.get(path)
        if not sha:
            return []
        if self._batch_proc is None:
            self._batch_proc = subprocess.Popen(
                ['git', '--no-lazy-fetch', '-C', str(self.workspace), 'cat-file', '--batch'],
                stdin=subprocess.PIPE,
                stdout=subprocess.PIPE,
            )
        bsha = sha.encode('ascii')
        self._batch_proc.stdin.write(bsha + b'\n')
        self._batch_proc.stdin.flush()
        header = self._batch_proc.stdout.readline().split()
        if header[:2] != [bsha, b'blob']:
            return []
        raw = self._batch_proc.stdout.read(int(header[2]))
        if self._batch_proc.stdout.read(1) != b'\n':
            return []
        out = raw.decode('utf-8', 'replace').split('\n')
        if len(self._lines_cache) > 4096:
            self._lines_cache.clear()
        self._lines_cache[path] = out
        return out

    def rt_body(self, path):
        if path in self.rt_body_cache:
            return self.rt_body_cache[path]
        if path not in self.blobs or self.blob_sizes.get(path, RT_MAX_FILE_BYTES + 1) > RT_MAX_FILE_BYTES:
            self.rt_body_cache[path] = None
            return None
        lines = self.lines(path)
        raw = '\n'.join(lines).encode('utf-8', 'replace')[:RT_MAX_BODY_BYTES]
        summary = summarize_runtime_prefix(raw)
        self.rt_body_cache[path] = summary
        return summary

    def top_decl_anchor(self, path):
        return self.top_decl.get(path)

    def stem_toks(self, path):
        v = self._stem_toks.get(path)
        if v is None:
            base = path.rsplit('/', 1)[-1]
            stem = base.rsplit('.', 1)[0] if '.' in base else base
            v = frozenset(tokens(stem))
            self._stem_toks[path] = v
        return v

    def path_toks(self, path):
        v = self._path_toks.get(path)
        if v is None:
            v = frozenset(tokens(path))
            self._path_toks[path] = v
        return v

    def term_idf(self, term):
        return math.log1p(self.chunks_count / (1.0 + self.df.get(term, 0)))

    def stem_idf(self, term):
        return math.log1p(self.files_count / (1.0 + self.stem_df.get(term, 0)))

    def bm25_scores(self, paths, all_weights, q_weights):
        avgdl = 450.0
        bma_out, qcov_out = [], []
        q_tot = max(1e-6, sum(q_weights.values()))
        for p in paths:
            self._ensure_loaded(p)
            rec = self.ftf.get(p)
            if not rec or not rec[0]:
                bma_out.append(0.0)
                qcov_out.append(0.0)
                continue
            dl, tf = rec
            denom_base = 1.2 * (0.25 + 0.75 * (dl / avgdl))
            sa = qc = 0.0
            for t, w in all_weights.items():
                f = tf.get(t)
                if f:
                    sa += w * (2.2 * f) / (f + denom_base)
            for t, w in q_weights.items():
                if t in tf:
                    qc += w
            bma_out.append(sa)
            qcov_out.append(qc / q_tot)
        return bma_out, qcov_out

    def search_pattern_in_tree(self, pattern, scope, limit=10):
        key = (pattern[:200], scope)
        cached = self._pat_cache.get(key)
        if cached is not None:
            return cached
        rx, _ = compile_pattern_and_branches(pattern)
        if rx is None or len(pattern) < 3:
            self._pat_cache[key] = []
            return []
        cmd = ['git', '--no-lazy-fetch', '-C', str(self.workspace), 'grep', '-n', '-I', '-i', '-E', '--max-count=3', '-e', pattern, self.rev]
        clean_scope = scope.strip().rstrip('/')
        if clean_scope and clean_scope != '.' and '..' not in clean_scope.split('/'):
            cmd.extend(['--', clean_scope])
        proc = subprocess.run(cmd, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL)
        if proc.returncode not in (0, 1):
            self._pat_cache[key] = []
            return []
        prefix = self.rev + ':'
        by_file = collections.OrderedDict()
        for raw_line in proc.stdout.decode('utf-8', 'replace').splitlines():
            if not raw_line.startswith(prefix):
                continue
            rest = raw_line[len(prefix):]
            parts = rest.split(':', 2)
            if len(parts) != 3 or not parts[1].isdigit():
                continue
            p, n, txt = parts[0], int(parts[1]), parts[2].strip()[:300]
            if p not in self.blobs or not txt:
                continue
            lst = by_file.get(p)
            if lst is None:
                if len(by_file) >= limit:
                    break
                by_file[p] = [(n, txt)]
            else:
                lst.append((n, txt))
        out = [(p, mlines, bool(clean_scope and clean_scope != '.')) for p, mlines in by_file.items()]
        self._pat_cache[key] = out
        return out

    def covers_labels(self, labels):
        for path, lo, hi, content in labels:
            if path not in self.blobs:
                continue
            lines = self.lines(path)
            hi_bound = min(hi, len(lines), lo + len(content) - 1)
            for n in range(lo, hi_bound + 1):
                if lines[n - 1].strip() == content[n - lo].strip():
                    return True
        return False


def build_pages(cases, tree, contract='sub', expand_flags=frozenset(('bare', 'symdef')), anchor_mode='first_nonempty',
                feature_mode=DEFAULT_FEATURE_MODE, sym_hint_lex=DEFAULT_SYM_HINT_LEX):
    pages = []
    pat_cache = {}
    def get_rx(pat):
        v = pat_cache.get(pat)
        if v is None:
            v = compile_pattern_and_branches(pat)
            pat_cache[pat] = v
        return v

    for c in cases:
        owners = c['owners']
        seen = c['seen']
        targets = c['targets']
        labels = c['labels']
        tpaths = {p for p, _, _ in targets}
        task_text = c['task']
        task_low = task_text.lower()
        pattern = c['pattern']
        q_toks = query_tokens(task_text)
        pat_toks = set(tokens(pattern))
        per_task_toks = [query_tokens(c['tasks'][i]) for i in sorted(owners)]
        test_int = is_test_intent(task_text)
        doc_int = is_doc_intent(task_text)
        data_int = is_data_intent(task_text)
        task_syms = strong_symbols(task_text)

        focal_paths = list(dict.fromkeys(p for p, _, _ in c['rows']))
        calls = [dict(is_focal=True, step=c['step'], kind='grep', owners=owners, paths=focal_paths, lines=c['rows'], args=c['args'], truncated=c['truncated'])]
        for d in filter_discoveries(c['discoveries'], c['step'], owners, contract):
            calls.append(dict(is_focal=False, **d))

        all_pat_toks = set(pat_toks)
        all_syms = set(task_syms) | strong_symbols(pattern)
        pat_strs = [pattern] if pattern else []
        for call in calls[1:]:
            if call['kind'] == 'grep':
                cp = call['args'].get('pattern', '')
                if cp:
                    pat_strs.append(cp)
                    all_pat_toks.update(tokens(cp))
                    all_syms.update(strong_symbols(cp))

        explicit_files, explicit_dirs = extract_explicit_files(task_text, c['hints'], tree.blobs, seen)
        bare_names = set(BARE_FILE.findall(task_text))
        bare_files = {p for name in bare_names for p in tree.by_base.get(name, ())} - seen

        rel_reads = []
        read_dirs = set()
        read_stem_toks = set()
        read_imp_direct = set()
        read_peers = {q for p in seen for q in impl_test_peers(p)} - seen
        if contract != 'single':
            for rs, ridx, rpath, _, _, rlines in c['prior_reads']:
                ok = (owners <= ridx) if contract in ('sub', 'prior_sub') else (bool(owners & ridx) if contract == 'ov' else True)
                if contract == 'prior_sub' and rs >= c['step']:
                    ok = False
                if not ok:
                    continue
                rel_reads.append(rpath)
                if '/' in rpath:
                    read_dirs.add(rpath.rsplit('/', 1)[0])
                read_stem_toks.update(t for t in tree.stem_toks(rpath) if len(t) >= 3)
                txt = '\n'.join(rlines[:200])
                for spec in REL_IMPORT.findall(txt):
                    res = resolve_rel(rpath, spec, tree.blobs)
                    if res and res not in seen:
                        read_imp_direct.add(res)
                for name in BARE_FILE.findall(txt):
                    for res in tree.by_base.get(name, ()):
                        if res not in seen:
                            read_imp_direct.add(res)

        entries = {}
        def get_e(p):
            e = entries.get(p)
            if e is None:
                e = dict(
                    in_focal=0.0, focal_unt_rr=0.0,
                    cur_grep_cnt=0, pri_grep_cnt=0, cur_glob_cnt=0, pri_glob_cnt=0,
                    cur_grep_unt_rr_max=0.0, cur_grep_rlogn_sum=0.0, cur_grep_inv_unt_max=0.0,
                    cur_glob_unt_rr_max=0.0, cur_glob_inv_unt_max=0.0, pri_glob_rr_max=0.0,
                    is_top1_cur_grep=0.0, is_narrow_grep=0.0, is_narrow_glob=0.0,
                    hit_share_max=0.0, call_ids=set(), exact_owner=0.0, owner_jacc=0.0,
                    adj2_seen=0.0, call_has_seen=0.0,
                    max_br_cnt=0, br_iff_max=0.0, surf_cnt_max=0,
                    obs_lines=[], snap_lines=[], source_obs=0.0,
                    pat_snap_sc=0.0, sym_def_sc=0.0, name_ext=0.0,
                )
                entries[p] = e
            return e

        cur_arg_dirs = set()
        obs_grep_files = set()
        all_branch_tokens = []
        seen_br_tok = set()

        for ci, call in enumerate(calls):
            is_cur = (call['step'] == c['step'])
            ap = (call['args'].get('path') or '').strip().rstrip('/')
            if is_cur and ap and ap != '.':
                cur_arg_dirs.add(ap)
            raw_paths = call['paths']
            upaths = [p for p in raw_paths if p not in seen]
            if not upaths:
                continue
            seen_pos = [i for i, p in enumerate(raw_paths) if p in seen]
            raw_pos = {p: i for i, p in enumerate(raw_paths)}
            has_seen = float(bool(seen_pos))
            unt = [p for p in upaths if (test_int or not TEST_RE.search(p))]
            nunt = max(1, len(unt))
            ur = {p: i + 1 for i, p in enumerate(upaths)}
            untr = {p: i + 1 for i, p in enumerate(unt)}
            inv_unt = 1.0 / (0.5 + nunt)
            inv_logn = 1.0 / math.log2(1.5 + nunt)
            jacc = len(owners & call['owners']) / len(owners | call['owners'])
            ex_own = float(owners == call['owners'])
            cpat = call['args'].get('pattern', '') if call['kind'] == 'grep' else ''
            lcnt = collections.Counter(p for p, _, _ in call['lines'] if p not in seen)
            tot_l = max(1, sum(lcnt.values()))
            rx, br_rxs = (None, [])
            f_brs = collections.defaultdict(set)
            b_df = collections.Counter()
            f_surfs = collections.defaultdict(set)
            s_df = collections.Counter()
            line_br = {}
            n_df_pool = max(1, len(unt) if unt else len(upaths))
            if call['kind'] == 'grep' and cpat:
                rx, br_rxs = get_rx(cpat)
                for btxt, _ in br_rxs:
                    bt = tuple(tokens(btxt))
                    if bt and bt not in seen_br_tok:
                        seen_br_tok.add(bt)
                        all_branch_tokens.append(bt)
                for p, n, txt in call['lines']:
                    if p in seen or type(n) is not int or n <= 0:
                        continue
                    t300 = txt[:300]
                    bs = set()
                    for bi, (_, brx) in enumerate(br_rxs):
                        if brx.search(t300):
                            bs.add(bi)
                            f_brs[p].add(bi)
                    ss = set()
                    if rx is not None:
                        for m in rx.finditer(t300):
                            g = m.group(0).strip().lower()
                            if 2 <= len(g) <= 60:
                                ss.add(g)
                                f_surfs[p].add(g)
                    line_br[(p, n)] = bs
                pool = unt if unt else upaths
                for p in pool:
                    for bi in f_brs.get(p, ()):
                        b_df[bi] += 1
                    for g in f_surfs.get(p, ()):
                        s_df[g] += 1

            for p in upaths:
                e = get_e(p)
                e['source_obs'] = 1.0
                e['call_ids'].add(ci)
                e['exact_owner'] = max(e['exact_owner'], ex_own)
                e['owner_jacc'] = max(e['owner_jacc'], jacc)
                e['call_has_seen'] = max(e['call_has_seen'], has_seen)
                if seen_pos and min(abs(raw_pos[p] - sp) for sp in seen_pos) <= 2:
                    e['adj2_seen'] = 1.0
                urr = 1.0 / ur[p]
                rn = untr.get(p)
                untrr = (1.0 / rn) if rn is not None else 0.0
                if call['kind'] == 'grep':
                    obs_grep_files.add(p)
                    if is_cur:
                        e['cur_grep_cnt'] += 1
                        e['cur_grep_unt_rr_max'] = max(e['cur_grep_unt_rr_max'], untrr)
                        e['cur_grep_rlogn_sum'] += (untrr if rn is not None else urr * 0.25) * inv_logn
                        if rn is not None:
                            e['cur_grep_inv_unt_max'] = max(e['cur_grep_inv_unt_max'], inv_unt)
                        if ur[p] == 1:
                            e['is_top1_cur_grep'] = 1.0
                    else:
                        e['pri_grep_cnt'] += 1
                    if rn is not None and nunt <= 3:
                        e['is_narrow_grep'] = 1.0
                    if call['is_focal']:
                        e['in_focal'] = 1.0
                        e['focal_unt_rr'] = untrr
                    e['hit_share_max'] = max(e['hit_share_max'], lcnt[p] / tot_l)
                    if br_rxs and f_brs.get(p):
                        bs = f_brs[p]
                        e['max_br_cnt'] = max(e['max_br_cnt'], len(bs))
                        e['br_iff_max'] = max(e['br_iff_max'], max(math.log1p(n_df_pool / max(1, b_df[bi])) for bi in bs))
                    if len(s_df) >= 2 and f_surfs.get(p):
                        e['surf_cnt_max'] = max(e['surf_cnt_max'], len(f_surfs[p]))
                else:
                    if is_cur:
                        e['cur_glob_cnt'] += 1
                        e['cur_glob_unt_rr_max'] = max(e['cur_glob_unt_rr_max'], untrr)
                        if rn is not None:
                            e['cur_glob_inv_unt_max'] = max(e['cur_glob_inv_unt_max'], inv_unt)
                    else:
                        e['pri_glob_cnt'] += 1
                        e['pri_glob_rr_max'] = max(e['pri_glob_rr_max'], urr)
                    if rn is not None and nunt <= 5:
                        e['is_narrow_glob'] = 1.0
            if call['kind'] == 'grep':
                for p, n, txt in call['lines']:
                    e = entries.get(p)
                    if e is not None and type(n) is int and n > 0:
                        t300 = txt[:300]
                        bs = line_br.get((p, n), set())
                        lbi = sum(math.log1p(n_df_pool / max(1, b_df[bi])) for bi in bs) if (br_rxs and bs) else 0.0
                        e['obs_lines'].append((n, t300, is_cur, call['is_focal'], ci, inv_logn, classify_line(t300, rx), lbi))

        for p in explicit_files:
            e = get_e(p)
            e['exact_owner'] = 1.0
            e['owner_jacc'] = 1.0
        if 'bare' in expand_flags:
            for p in bare_files:
                e = get_e(p)
                e['name_ext'] = max(e['name_ext'], 1.5)
        if 'symdef' in expand_flags:
            for sym in all_syms:
                fs = tree.sym_to_files.get(sym)
                if fs and len(fs) <= 4:
                    w = 1.0 / len(fs)
                    for p in fs:
                        if p not in seen:
                            e = get_e(p)
                            e['sym_def_sc'] = max(e['sym_def_sc'], w)
        if 'pat_snap_trunc' in expand_flags:
            n_obs_unt = sum(1 for p, e in entries.items() if e['source_obs'] > 0 and (test_int or not TEST_RE.search(p)))
            seen_ps = set()
            for call in calls:
                if call['kind'] != 'grep' or (not call.get('truncated') and n_obs_unt >= 5):
                    continue
                ps = call['args'].get('pattern', '')
                sp = call['args'].get('path', '') or ''
                if not ps or (ps, sp) in seen_ps:
                    continue
                seen_ps.add((ps, sp))
                for rank, (p, mlines, _) in enumerate(tree.search_pattern_in_tree(ps, sp, limit=10), 1):
                    if p in seen:
                        continue
                    e = get_e(p)
                    e['pat_snap_sc'] = max(e['pat_snap_sc'], 1.0 / (1.0 + 0.35 * (rank - 1)))
                    if not e['obs_lines']:
                        for n, txt in mlines[:5]:
                            e['snap_lines'].append((n, txt, ps))

        all_paths = list(entries)
        n_cands = len(all_paths)
        if n_cands == 0:
            continue

        q_cnt = collections.Counter(tokens(task_text) + [al for k, al in ALIASES.items() if k in task_text])
        q_w = {t: tree.term_idf(t) * (1.0 + min(3, cnt) / 4.0) for t, cnt in q_cnt.items() if tree.df.get(t, 0) < 0.35 * tree.chunks_count}
        a_cnt = collections.Counter(q_cnt)
        for ps in dict.fromkeys(pat_strs):
            for t in tokens(ps):
                a_cnt[t] += 2
        a_w = {t: tree.term_idf(t) * (1.0 + min(3, cnt) / 4.0) for t, cnt in a_cnt.items() if tree.df.get(t, 0) < 0.35 * tree.chunks_count}
        bma_vals, qcov_vals = tree.bm25_scores(all_paths, a_w, q_w)
        max_bma = max(bma_vals) if bma_vals else 0.0
        bma_order = sorted(range(n_cands), key=lambda i: (-bma_vals[i], i))
        bma_rank = [0] * n_cands
        for r, i in enumerate(bma_order, 1):
            bma_rank[i] = r

        n_all_br = len(all_branch_tokens)
        body_br = []
        for p in all_paths:
            rec = tree.ftf.get(p)
            if n_all_br >= 2 and rec and rec[0]:
                tf = rec[1]
                body_br.append(sum(1 for bt in all_branch_tokens if all(t in tf for t in bt)) / n_all_br)
            else:
                body_br.append(0.0)

        page_stem_df = collections.Counter(t for p in all_paths for t in tree.stem_toks(p))
        dir_grep_cnt = collections.Counter(p.rsplit('/', 1)[0] for p in obs_grep_files if '/' in p)
        q_idf_tot = max(1.0, sum(tree.term_idf(t) for t in q_toks))

        obs_rows, snap_rows, in_snap = [], [], []
        fy, pdirs, has_anchor, line_x, line_y = [], [], [], [], []
        raw_obs_q, raw_q_stem, raw_exp_q, raw_head_q = [], [], [], []

        for idx_p, p in enumerate(all_paths):
            e = entries[p]
            parts = p.split('/')
            base = parts[-1]
            stem = base.rsplit('.', 1)[0] if '.' in base else base
            stem_low = stem.lower()
            pdir = '/'.join(parts[:-1])
            pdirs.append(pdir)
            parent_seg = parts[-2].lower() if len(parts) >= 2 else ''
            stoks = tree.stem_toks(p)
            ptoks = tree.path_toks(p)
            is_test = float(bool(TEST_RE.search(p)))
            is_doc = float(bool(DOC_RE.search(p)))
            is_data = float(bool(DATA_RE.search(p)))
            is_gen = float(bool(GEN_RE.search(p)))
            is_code = float(p.endswith(CODE_EXTS))
            is_exp = float(p in explicit_files)
            is_base_task = float((base in bare_names or base in task_text) and is_exp == 0.0)
            is_stem_exact = float(len(stem) >= 4 and stem_low in task_low and is_exp == 0.0)
            pdir_in_task = float(len(parent_seg) >= 3 and parent_seg in task_low)
            q_stem_idf = min(1.5, sum(tree.stem_idf(t) for t in (stoks & q_toks)) / 12.0)
            q_stem_pidf = min(1.5, sum(math.log1p(n_cands / page_stem_df[t]) for t in (stoks & q_toks)) / 10.0)
            q_stem_cov = len(stoks & q_toks) / max(1, len(stoks))
            apat_stem_idf = min(1.5, sum(tree.stem_idf(t) for t in (stoks & all_pat_toks)) / 12.0)
            q_path_idf = min(1.5, sum(tree.stem_idf(t) for t in ((ptoks - stoks) & q_toks)) / 14.0)
            max_task_stem = min(1.5, max((sum(tree.stem_idf(t) for t in (stoks & tt)) for tt in per_task_toks), default=0.0) / 12.0)
            if sym_hint_lex and is_exp > 0.5:
                q_stem_cov = max(q_stem_cov, 0.85)
                q_stem_idf = max(q_stem_idf, 0.35)
                q_path_idf = max(q_path_idf, 0.40)
                is_base_task = 1.0

            ol = e['obs_lines']
            has_efp = has_ecp = has_lfp = has_md = all_imp = all_ic = exact_sym = 0.0
            ndist = 0
            u_q = set()
            if ol:
                imps = icmts = 0
                seen_n = set()
                for n, t300, _, _, _, _, role, _ in ol:
                    if role == 'exp_fn_p':
                        has_efp = 1.0
                    elif role == 'exp_const_p':
                        has_ecp = 1.0
                    elif role == 'loc_fn_p':
                        has_lfp = 1.0
                    elif role == 'method':
                        has_md = 1.0
                    if n in seen_n:
                        continue
                    seen_n.add(n)
                    if role == 'imp':
                        imps += 1
                        icmts += 1
                    elif role == 'cmt':
                        icmts += 1
                    u_q.update(set(tokens(t300)) & q_toks)
                    if not exact_sym and task_syms and (task_syms & set(IDENT.findall(t300))):
                        exact_sym = 1.0
                ndist = len(seen_n)
                all_imp = float(imps == ndist)
                all_ic = float(icmts == ndist)
            obs_q = sum(tree.term_idf(t) for t in u_q) / q_idf_tot
            raw_obs_q.append(obs_q)
            raw_q_stem.append(q_stem_idf)

            tot_grep = e['cur_grep_cnt'] + e['pri_grep_cnt']
            is_cur_grep = float(e['cur_grep_cnt'] > 0)
            is_pri_grep = float(e['cur_grep_cnt'] == 0 and e['pri_grep_cnt'] > 0)
            is_glob_cur = float(tot_grep == 0 and e['cur_glob_cnt'] > 0)
            is_glob_pri = float(tot_grep == 0 and e['cur_glob_cnt'] == 0 and e['pri_glob_cnt'] > 0)
            is_exp_only = float(e['source_obs'] == 0 and is_exp > 0)
            is_ext_only = float(e['source_obs'] == 0 and is_exp == 0)
            read_st_ov = min(1.5, len(stoks & read_stem_toks) / 2.0) if read_stem_toks else 0.0
            read_lcp = max((lcp_segments(p, rp) for rp in rel_reads), default=0) / 5.0 if rel_reads else 0.0

            obs_feat = [
                is_cur_grep, is_pri_grep, is_glob_cur, is_glob_pri, is_exp_only, is_ext_only,
                float(len(e['call_ids']) >= 2),
                e['cur_grep_unt_rr_max'], min(1.5, e['cur_grep_rlogn_sum']), e['cur_grep_inv_unt_max'],
                e['cur_glob_unt_rr_max'], e['cur_glob_inv_unt_max'], e['pri_glob_rr_max'],
                e['is_top1_cur_grep'], e['is_narrow_grep'], e['is_narrow_glob'],
                math.log1p(e['max_br_cnt']) / 2.0, min(2.0, e['br_iff_max'] / 2.5), math.log1p(e['surf_cnt_max']) / 2.0,
                has_efp, has_ecp, has_lfp, has_md, all_imp, all_ic,
                math.log1p(ndist) / 3.0, e['hit_share_max'], min(1.5, obs_q * 2.0), exact_sym,
                is_exp, is_base_task, is_stem_exact, pdir_in_task,
                q_stem_idf, q_stem_pidf, q_stem_cov, apat_stem_idf, q_path_idf, max_task_stem,
                is_test, float(is_test and test_int), is_doc, float(is_doc and doc_int),
                is_data, float(is_data and data_int), is_gen, is_code,
                len(parts) / 8.0, float(pdir in cur_arg_dirs), float(pdir in explicit_dirs),
                math.log1p(dir_grep_cnt.get(pdir, 0)) / 3.0,
                e['adj2_seen'], e['call_has_seen'], float(pdir in read_dirs), read_st_ov, read_lcp,
                float(p in read_peers), float(p in read_imp_direct),
                e['exact_owner'], e['owner_jacc'], e['pat_snap_sc'], e['sym_def_sc'], e['name_ext'],
            ]
            if feature_mode == 'clean':
                obs_feat.extend((e['in_focal'], e['focal_unt_rr']))
            obs_rows.append(obs_feat)

            present = p in tree.blobs
            in_snap.append(present)
            etoks = tree.file_exp_toks.get(p, frozenset())
            dsyms = tree.file_decl_syms.get(p, frozenset())
            htoks = tree.file_head_toks.get(p, frozenset())
            exp_q = sum(tree.term_idf(t) for t in (etoks & q_toks)) / q_idf_tot if etoks else 0.0
            head_q = sum(tree.term_idf(t) for t in (htoks & q_toks)) / q_idf_tot if htoks else 0.0
            raw_exp_q.append(exp_q)
            raw_head_q.append(head_q)
            bma_rel = bma_vals[idx_p] / max_bma if max_bma > 0 else 0.0
            bma_rr = (1.0 / (1.0 + bma_rank[idx_p])) if bma_vals[idx_p] > 0 else 0.0
            flc = tree.line_counts.get(p)
            snap_rows.append([
                bma_rel, bma_rr, qcov_vals[idx_p], bma_rel * (1.0 - is_cur_grep), body_br[idx_p],
                min(1.5, exp_q * 2.5), min(1.0, len(dsyms & task_syms) / 2.0) if dsyms else 0.0,
                min(1.5, head_q * 2.5), min(1.5, head_q * 2.5) * (1.0 - is_cur_grep),
                math.log1p(flc) / 7.5 if flc is not None else 0.0,
            ])
            fy.append(1.0 if p in tpaths else 0.0)

            lx, ly = [], []
            if ol:
                by_n = {}
                for n, t300, is_cur, is_foc, ci, inv_ln, role, lbi in ol:
                    rec = by_n.get(n)
                    if rec is None:
                        by_n[n] = dict(n=n, txt=t300, is_cur=float(is_cur), is_foc=float(is_foc), calls={ci}, inv_ln=inv_ln, roles={role}, lbi=lbi)
                    else:
                        rec['is_cur'] = max(rec['is_cur'], float(is_cur))
                        rec['is_foc'] = max(rec['is_foc'], float(is_foc))
                        rec['calls'].add(ci)
                        rec['inv_ln'] = max(rec['inv_ln'], inv_ln)
                        rec['roles'].add(role)
                        rec['lbi'] = max(rec['lbi'], lbi)
                srecs = [by_n[n] for n in sorted(by_n)[:80]]
                m = len(srecs)
                ns = [r['n'] for r in srecs]
                def lwt(roles, cnt):
                    if roles <= {'imp'}:
                        return cnt * 0.12
                    if 'exp_fn_p' in roles or 'exp_const_p' in roles:
                        return cnt * 1.8
                    if 'loc_fn_p' in roles or 'exp_other' in roles or 'method' in roles:
                        return cnt * 1.3
                    return float(cnt)
                wts = [lwt(r['roles'], len(r['calls'])) for r in srecs]
                cov80 = [sum(wts[k] * math.exp(-abs(ns[k] - ns[j]) / 80.0) for k in range(m)) for j in range(m)]
                cov140 = [sum(wts[k] * math.exp(-abs(ns[k] - ns[j]) / 140.0) for k in range(m)) for j in range(m)]
                mc80 = max(1e-6, max(cov80))
                mc140 = max(1e-6, max(cov140))
                first_ni = next((ns[k] for k in range(m) if not (srecs[k]['roles'] <= {'imp'})), ns[0])
                for j, r in enumerate(srecs):
                    n = ns[j]
                    rs = r['roles']
                    lt = set(tokens(r['txt']))
                    rp = j / max(1, m - 1) if m > 1 else 0.5
                    lx.append([
                        float(rs <= {'imp'}), float(rs <= {'cmt'}),
                        float('exp_fn_p' in rs), float('exp_const_p' in rs), float('loc_fn_p' in rs),
                        float('method' in rs), float(n == first_ni),
                        rp, 1.0 - abs(rp - 0.55) * 2.0,
                        cov80[j] / mc80, cov140[j] / mc140,
                        min(1.5, r['lbi'] / 3.0), float(len(r['calls']) >= 2),
                        r['is_cur'], r['is_foc'], r['inv_ln'],
                        min(1.5, sum(tree.term_idf(t) for t in (lt & q_toks)) / 18.0),
                        min(1.5, sum(tree.term_idf(t) for t in (lt & all_pat_toks)) / 18.0),
                        float(n <= 30), float(31 <= n <= 120), float(121 <= n <= 240),
                        float(n <= 150), math.log1p(n) / 7.5,
                    ])
                    ly.append(is_line_hit(p, n, None, targets, labels))
            elif e['snap_lines']:
                for j, (n, txt, ps) in enumerate(e['snap_lines'][:5]):
                    rx_p, _ = get_rx(ps)
                    role = classify_line(txt[:300], rx_p)
                    lx.append([
                        float(role == 'imp'), float(role == 'cmt'),
                        float(role == 'exp_fn_p'), float(role == 'exp_const_p'), float(role == 'loc_fn_p'),
                        float(role == 'method'), float(j == 0),
                        0.0, 0.5, 1.0, 1.0, 0.0, 0.0, 1.0, 0.0, 0.5, 0.0, 0.5,
                        float(n <= 30), float(31 <= n <= 120), float(121 <= n <= 240),
                        float(n <= 150), math.log1p(n) / 7.5,
                    ])
                    ly.append(is_line_hit(p, n, txt, targets, labels))
                if anchor_mode == 'first_nonempty':
                    anc = tree.first_ne.get(p)
                    if anc and all(anc[0] != x[0] for x in e['snap_lines'][:5]):
                        lx.append([0.0] * 23)
                        ly.append(is_line_hit(p, anc[0], anc[1], targets, labels))
            else:
                anc = tree.first_ne.get(p) if anchor_mode == 'first_nonempty' else tree.top_decl_anchor(p)
                if anc:
                    lx.append([0.0] * 23)
                    ly.append(is_line_hit(p, anc[0], anc[1], targets, labels))
            has_anchor.append(bool(ly))
            line_x.append(lx)
            line_y.append(ly)

        moq = max(raw_obs_q) if raw_obs_q else 0.0
        mqs = max(raw_q_stem) if raw_q_stem else 0.0
        meq = max(raw_exp_q) if raw_exp_q else 0.0
        mhq = max(raw_head_q) if raw_head_q else 0.0
        for i in range(n_cands):
            obs_rows[i].append(raw_obs_q[i] / moq if moq > 0 else 0.0)
            obs_rows[i].append(raw_q_stem[i] / mqs if mqs > 0 else 0.0)
            snap_rows[i].append(raw_exp_q[i] / meq if meq > 0 else 0.0)
            snap_rows[i].append(raw_head_q[i] / mhq if mhq > 0 else 0.0)
        imp_snap, nuis = deconfound_snapshot_block(snap_rows, in_snap)
        fx = [o + s + [nv] for o, s, nv in zip(obs_rows, imp_snap, nuis)]
        pages.append(dict(
            parent=c['parent'], fx=fx, fy=fy, base=baseline_hit(c, two_per_file=True),
            pdirs=pdirs, paths=all_paths, has_anchor=has_anchor, line_x=line_x, line_y=line_y,
        ))
    return pages


def summarize_runtime_prefix(raw_bytes):
    """Summarize the bounded <=24 KiB UTF-8 prefix identically to fast-context-shortlist.ts."""
    if not raw_bytes or b'\0' in raw_bytes:
        return None
    text = raw_bytes.decode('utf-8', 'replace')
    lines = text.split('\n')
    exps = EXPORT_ML.findall(text)
    decls = DECL_ML.findall(text)
    decl_syms = frozenset(decls[:80])
    et = set()
    for sym in (exps[:60] if exps else decls[:60]):
        et.update(tokens(sym))
    head_toks = frozenset(tokens('\n'.join(lines[:80])[:12000]))
    cnt = collections.Counter()
    dl = 0
    for line in lines:
        btoks = tokens(line[:1000])
        if not btoks:
            continue
        rem = RT_MAX_BODY_TOKENS - dl
        if rem <= 0:
            break
        if len(btoks) > rem:
            btoks = btoks[:rem]
        dl += len(btoks)
        cnt.update(btoks)
    return dict(
        prefix_lines=len(lines),
        exp_toks=frozenset(et),
        decl_syms=decl_syms,
        head_toks=head_toks,
        dl=dl,
        tf=dict(cnt),
    )


def build_runtime_raw_pages(cases, tree, contract='sub', expand_flags=frozenset(('bare', 'symdef')),
                            anchor_mode='first_nonempty', sym_hint_lex=DEFAULT_SYM_HINT_LEX):
    """Build observation-only (64f) pages matching fast-context-shortlist.ts without whole-repo body DF."""
    pages = []
    pat_cache = {}
    def get_rx(pat):
        v = pat_cache.get(pat)
        if v is None:
            v = compile_pattern_and_branches(pat)
            pat_cache[pat] = v
        return v

    for c in cases:
        owners = c['owners']
        seen = c['seen']
        targets = c['targets']
        labels = c['labels']
        tpaths = {p for p, _, _ in targets}
        task_text = c['task']
        task_low = task_text.lower()
        pattern = c['pattern']
        q_toks = query_tokens(task_text)
        pat_toks = set(tokens(pattern))
        per_task_toks = [query_tokens(c['tasks'][i]) for i in sorted(owners)]
        test_int = is_test_intent(task_text)
        doc_int = is_doc_intent(task_text)
        data_int = is_data_intent(task_text)
        task_syms = strong_symbols(task_text)

        focal_paths = list(dict.fromkeys(p for p, _, _ in c['rows']))
        calls = [dict(is_focal=True, step=c['step'], kind='grep', owners=owners, paths=focal_paths, lines=c['rows'], args=c['args'])]
        for d in filter_discoveries(c['discoveries'], c['step'], owners, contract):
            calls.append(dict(is_focal=False, **d))

        all_pat_toks = set(pat_toks)
        all_syms = set(task_syms) | strong_symbols(pattern)
        pat_strs = [pattern] if pattern else []
        for call in calls[1:]:
            if call['kind'] == 'grep':
                cp = call['args'].get('pattern', '')
                if cp:
                    pat_strs.append(cp)
                    all_pat_toks.update(tokens(cp))
                    all_syms.update(strong_symbols(cp))

        explicit_files, explicit_dirs = extract_explicit_files(task_text, c['hints'], tree.blobs, seen)
        bare_names = set(BARE_FILE.findall(task_text))
        bare_files = {p for name in bare_names for p in tree.by_base.get(name, ())} - seen

        rel_reads = []
        read_dirs = set()
        read_stem_toks = set()
        read_imp_direct = set()
        read_peers = {q for p in seen for q in impl_test_peers(p)} - seen
        if contract != 'single':
            for rs, ridx, rpath, _, _, rlines in c['prior_reads']:
                ok = (owners <= ridx) if contract in ('sub', 'prior_sub') else (bool(owners & ridx) if contract == 'ov' else True)
                if contract == 'prior_sub' and rs >= c['step']:
                    ok = False
                if not ok:
                    continue
                rel_reads.append(rpath)
                if '/' in rpath:
                    read_dirs.add(rpath.rsplit('/', 1)[0])
                read_stem_toks.update(t for t in tree.stem_toks(rpath) if len(t) >= 3)
                txt = '\n'.join(rlines[:200])
                for spec in REL_IMPORT.findall(txt)[:24]:
                    res = resolve_rel(rpath, spec, tree.blobs)
                    if res and res not in seen:
                        read_imp_direct.add(res)
                for name in BARE_FILE.findall(txt)[:24]:
                    for res in tree.by_base.get(name, ()):
                        if res not in seen:
                            read_imp_direct.add(res)

        entries = {}
        def get_e(p):
            e = entries.get(p)
            if e is None:
                e = dict(
                    cur_grep_cnt=0, pri_grep_cnt=0, cur_glob_cnt=0, pri_glob_cnt=0,
                    cur_grep_unt_rr_max=0.0, cur_grep_rlogn_sum=0.0, cur_grep_inv_unt_max=0.0,
                    cur_glob_unt_rr_max=0.0, cur_glob_inv_unt_max=0.0, pri_glob_rr_max=0.0,
                    is_top1_cur_grep=0.0, is_narrow_grep=0.0, is_narrow_glob=0.0,
                    hit_share_max=0.0, call_ids=set(), exact_owner=0.0, owner_jacc=0.0,
                    adj2_seen=0.0, call_has_seen=0.0,
                    max_br_cnt=0, br_iff_max=0.0, surf_cnt_max=0,
                    obs_lines=[], source_obs=0.0, sym_def_sc=0.0, name_ext=0.0,
                )
                entries[p] = e
            return e

        cur_arg_dirs = set()
        obs_grep_files = set()
        all_branch_tokens = []
        seen_br_tok = set()

        for ci, call in enumerate(calls):
            is_cur = (call['step'] == c['step'])
            ap = (call['args'].get('path') or '').strip().rstrip('/')
            if is_cur and ap and ap != '.':
                cur_arg_dirs.add(ap)
            raw_paths = call['paths']
            upaths = [p for p in raw_paths if p not in seen]
            if not upaths:
                continue
            seen_pos = [i for i, p in enumerate(raw_paths) if p in seen]
            raw_pos = {p: i for i, p in enumerate(raw_paths)}
            has_seen = float(bool(seen_pos))
            unt = [p for p in upaths if (test_int or not TEST_RE.search(p))]
            nunt = max(1, len(unt))
            ur = {p: i + 1 for i, p in enumerate(upaths)}
            untr = {p: i + 1 for i, p in enumerate(unt)}
            inv_unt = 1.0 / (0.5 + nunt)
            inv_logn = 1.0 / math.log2(1.5 + nunt)
            jacc = len(owners & call['owners']) / len(owners | call['owners'])
            ex_own = float(owners == call['owners'])
            cpat = call['args'].get('pattern', '') if call['kind'] == 'grep' else ''
            lcnt = collections.Counter(p for p, _, _ in call['lines'] if p not in seen)
            tot_l = max(1, sum(lcnt.values()))
            rx, br_rxs = (None, [])
            f_brs = collections.defaultdict(set)
            b_df = collections.Counter()
            f_surfs = collections.defaultdict(set)
            s_df = collections.Counter()
            line_br = {}
            pool = unt if unt else upaths
            n_df_pool = max(1, len(pool))
            if call['kind'] == 'grep' and cpat:
                rx, br_rxs = get_rx(cpat)
                for btxt, _ in br_rxs:
                    bt = tuple(tokens(btxt))
                    if bt and bt not in seen_br_tok:
                        seen_br_tok.add(bt)
                        all_branch_tokens.append(bt)
                for p, n, txt in call['lines']:
                    if p in seen or type(n) is not int or n <= 0:
                        continue
                    t300 = txt[:300]
                    bs = set()
                    for bi, (_, brx) in enumerate(br_rxs):
                        if brx.search(t300):
                            bs.add(bi)
                            f_brs[p].add(bi)
                    if rx is not None:
                        for m in rx.finditer(t300):
                            g = m.group(0).strip().lower()
                            if 2 <= len(g) <= 60:
                                f_surfs[p].add(g)
                    line_br[(p, n)] = bs
                for p in pool:
                    for bi in f_brs.get(p, ()):
                        b_df[bi] += 1
                    for g in f_surfs.get(p, ()):
                        s_df[g] += 1

            for p in upaths:
                e = get_e(p)
                e['source_obs'] = 1.0
                e['call_ids'].add(ci)
                e['exact_owner'] = max(e['exact_owner'], ex_own)
                e['owner_jacc'] = max(e['owner_jacc'], jacc)
                e['call_has_seen'] = max(e['call_has_seen'], has_seen)
                if seen_pos and min(abs(raw_pos[p] - sp) for sp in seen_pos) <= 2:
                    e['adj2_seen'] = 1.0
                urr = 1.0 / ur[p]
                rn = untr.get(p)
                untrr = (1.0 / rn) if rn is not None else 0.0
                if call['kind'] == 'grep':
                    obs_grep_files.add(p)
                    if is_cur:
                        e['cur_grep_cnt'] += 1
                        e['cur_grep_unt_rr_max'] = max(e['cur_grep_unt_rr_max'], untrr)
                        e['cur_grep_rlogn_sum'] += (untrr if rn is not None else urr * 0.25) * inv_logn
                        if rn is not None:
                            e['cur_grep_inv_unt_max'] = max(e['cur_grep_inv_unt_max'], inv_unt)
                        if ur[p] == 1:
                            e['is_top1_cur_grep'] = 1.0
                    else:
                        e['pri_grep_cnt'] += 1
                    if rn is not None and nunt <= 3:
                        e['is_narrow_grep'] = 1.0
                    e['hit_share_max'] = max(e['hit_share_max'], lcnt[p] / tot_l)
                    if br_rxs and f_brs.get(p):
                        bs = f_brs[p]
                        e['max_br_cnt'] = max(e['max_br_cnt'], len(bs))
                        e['br_iff_max'] = max(e['br_iff_max'], max(math.log1p(n_df_pool / max(1, b_df[bi])) for bi in bs))
                    if len(s_df) >= 2 and f_surfs.get(p):
                        e['surf_cnt_max'] = max(e['surf_cnt_max'], len(f_surfs[p]))
                else:
                    if is_cur:
                        e['cur_glob_cnt'] += 1
                        e['cur_glob_unt_rr_max'] = max(e['cur_glob_unt_rr_max'], untrr)
                        if rn is not None:
                            e['cur_glob_inv_unt_max'] = max(e['cur_glob_inv_unt_max'], inv_unt)
                    else:
                        e['pri_glob_cnt'] += 1
                        e['pri_glob_rr_max'] = max(e['pri_glob_rr_max'], urr)
                    if rn is not None and nunt <= 5:
                        e['is_narrow_glob'] = 1.0
            if call['kind'] == 'grep':
                for p, n, txt in call['lines']:
                    e = entries.get(p)
                    if e is not None and type(n) is int and n > 0:
                        t300 = txt[:300]
                        bs = line_br.get((p, n), set())
                        lbi = sum(math.log1p(n_df_pool / max(1, b_df[bi])) for bi in bs) if (br_rxs and bs) else 0.0
                        e['obs_lines'].append((n, t300, is_cur, call['is_focal'], ci, inv_logn, classify_line(t300, rx), lbi))

        for p in explicit_files:
            e = get_e(p)
            e['exact_owner'] = 1.0
            e['owner_jacc'] = 1.0
        if 'bare' in expand_flags:
            for p in bare_files:
                e = get_e(p)
                e['name_ext'] = max(e['name_ext'], 1.5)
        if 'symdef' in expand_flags:
            for sym in all_syms:
                fs = tree.sym_to_files.get(sym)
                if fs and len(fs) <= 4:
                    w = 1.0 / len(fs)
                    for p in fs:
                        if p not in seen:
                            e = get_e(p)
                            e['sym_def_sc'] = max(e['sym_def_sc'], w)

        all_paths = list(entries)
        n_cands = len(all_paths)
        if n_cands == 0:
            continue

        # Smooth candidate-pool IDF derived solely from observed grep snippets (zero disk I/O).
        obs_df = collections.Counter()
        obs_doc_count = 0
        for p in all_paths:
            ol = entries[p]['obs_lines']
            if not ol:
                continue
            obs_doc_count += 1
            ftoks = set()
            for _, t300, _, _, _, _, _, _ in ol:
                ftoks.update(tokens(t300))
            for t in ftoks:
                obs_df[t] += 1
        def obs_idf(term):
            return math.log1p((obs_doc_count + 1.0) / (1.0 + obs_df.get(term, 0)))
        obs_q_idf_tot = max(1e-6, sum(obs_idf(t) for t in q_toks))
        obs_p_idf_tot = max(1e-6, sum(obs_idf(t) for t in all_pat_toks))

        page_stem_df = collections.Counter(t for p in all_paths for t in tree.stem_toks(p))
        dir_grep_cnt = collections.Counter(p.rsplit('/', 1)[0] for p in obs_grep_files if '/' in p)

        obs_rows, fy, has_anchor, line_x, line_y, is_cur_grep_flags = [], [], [], [], [], []
        raw_obs_q, raw_q_stem = [], []
        for p in all_paths:
            e = entries[p]
            parts = p.split('/')
            base = parts[-1]
            stem = base.rsplit('.', 1)[0] if '.' in base else base
            stem_low = stem.lower()
            pdir = '/'.join(parts[:-1])
            parent_seg = parts[-2].lower() if len(parts) >= 2 else ''
            stoks = tree.stem_toks(p)
            ptoks = tree.path_toks(p)
            is_test = float(bool(TEST_RE.search(p)))
            is_doc = float(bool(DOC_RE.search(p)))
            is_data = float(bool(DATA_RE.search(p)))
            is_gen = float(bool(GEN_RE.search(p)))
            is_code = float(p.endswith(CODE_EXTS))
            is_exp = float(p in explicit_files)
            is_base_task = float((base in bare_names or base in task_text) and is_exp == 0.0)
            is_stem_exact = float(len(stem) >= 4 and stem_low in task_low and is_exp == 0.0)
            pdir_in_task = float(len(parent_seg) >= 3 and parent_seg in task_low)
            q_stem_idf = min(1.5, sum(tree.stem_idf(t) for t in (stoks & q_toks)) / 12.0)
            q_stem_pidf = min(1.5, sum(math.log1p(n_cands / page_stem_df[t]) for t in (stoks & q_toks)) / 10.0)
            q_stem_cov = len(stoks & q_toks) / max(1, len(stoks))
            apat_stem_idf = min(1.5, sum(tree.stem_idf(t) for t in (stoks & all_pat_toks)) / 12.0)
            q_path_idf = min(1.5, sum(tree.stem_idf(t) for t in ((ptoks - stoks) & q_toks)) / 14.0)
            max_task_stem = min(1.5, max((sum(tree.stem_idf(t) for t in (stoks & tt)) for tt in per_task_toks), default=0.0) / 12.0)
            if sym_hint_lex and is_exp > 0.5:
                q_stem_cov = max(q_stem_cov, 0.85)
                q_stem_idf = max(q_stem_idf, 0.35)
                q_path_idf = max(q_path_idf, 0.40)
                is_base_task = 1.0

            ol = e['obs_lines']
            has_efp = has_ecp = has_lfp = has_md = all_imp = all_ic = exact_sym = 0.0
            ndist = 0
            u_q = set()
            if ol:
                imps = icmts = 0
                seen_n = set()
                for n, t300, _, _, _, _, role, _ in ol:
                    if role == 'exp_fn_p':
                        has_efp = 1.0
                    elif role == 'exp_const_p':
                        has_ecp = 1.0
                    elif role == 'loc_fn_p':
                        has_lfp = 1.0
                    elif role == 'method':
                        has_md = 1.0
                    if n in seen_n:
                        continue
                    seen_n.add(n)
                    if role == 'imp':
                        imps += 1
                        icmts += 1
                    elif role == 'cmt':
                        icmts += 1
                    u_q.update(set(tokens(t300)) & q_toks)
                    if not exact_sym and task_syms and (task_syms & set(IDENT.findall(t300))):
                        exact_sym = 1.0
                ndist = len(seen_n)
                all_imp = float(imps == ndist)
                all_ic = float(icmts == ndist)
            obs_q = (sum(obs_idf(t) for t in u_q) / obs_q_idf_tot) if u_q else 0.0
            raw_obs_q.append(obs_q)
            raw_q_stem.append(q_stem_idf)

            tot_grep = e['cur_grep_cnt'] + e['pri_grep_cnt']
            is_cur_grep = float(e['cur_grep_cnt'] > 0)
            is_cur_grep_flags.append(is_cur_grep)
            is_pri_grep = float(e['cur_grep_cnt'] == 0 and e['pri_grep_cnt'] > 0)
            is_glob_cur = float(tot_grep == 0 and e['cur_glob_cnt'] > 0)
            is_glob_pri = float(tot_grep == 0 and e['cur_glob_cnt'] == 0 and e['pri_glob_cnt'] > 0)
            is_exp_only = float(e['source_obs'] == 0 and is_exp > 0)
            is_ext_only = float(e['source_obs'] == 0 and is_exp == 0)
            read_st_ov = min(1.5, len(stoks & read_stem_toks) / 2.0) if read_stem_toks else 0.0
            read_lcp = max((lcp_segments(p, rp) for rp in rel_reads), default=0) / 5.0 if rel_reads else 0.0

            obs_rows.append([
                is_cur_grep, is_pri_grep, is_glob_cur, is_glob_pri, is_exp_only, is_ext_only,
                float(len(e['call_ids']) >= 2),
                e['cur_grep_unt_rr_max'], min(1.5, e['cur_grep_rlogn_sum']), e['cur_grep_inv_unt_max'],
                e['cur_glob_unt_rr_max'], e['cur_glob_inv_unt_max'], e['pri_glob_rr_max'],
                e['is_top1_cur_grep'], e['is_narrow_grep'], e['is_narrow_glob'],
                math.log1p(e['max_br_cnt']) / 2.0, min(2.0, e['br_iff_max'] / 2.5), math.log1p(e['surf_cnt_max']) / 2.0,
                has_efp, has_ecp, has_lfp, has_md, all_imp, all_ic,
                math.log1p(ndist) / 3.0, e['hit_share_max'], min(1.5, obs_q * 2.0), exact_sym,
                is_exp, is_base_task, is_stem_exact, pdir_in_task,
                q_stem_idf, q_stem_pidf, q_stem_cov, apat_stem_idf, q_path_idf, max_task_stem,
                is_test, float(is_test and test_int), is_doc, float(is_doc and doc_int),
                is_data, float(is_data and data_int), is_gen, is_code,
                len(parts) / 8.0, float(pdir in cur_arg_dirs), float(pdir in explicit_dirs),
                math.log1p(dir_grep_cnt.get(pdir, 0)) / 3.0,
                e['adj2_seen'], e['call_has_seen'], float(pdir in read_dirs), read_st_ov, read_lcp,
                float(p in read_peers), float(p in read_imp_direct),
                e['exact_owner'], e['owner_jacc'], e['sym_def_sc'], e['name_ext'],
            ])
            fy.append(1.0 if p in tpaths else 0.0)

            lx, ly = [], []
            if ol:
                by_n = {}
                for n, t300, is_cur, is_foc, ci, inv_ln, role, lbi in ol:
                    rec = by_n.get(n)
                    if rec is None:
                        by_n[n] = dict(n=n, txt=t300, is_cur=float(is_cur), is_foc=float(is_foc), calls={ci}, inv_ln=inv_ln, roles={role}, lbi=lbi)
                    else:
                        rec['is_cur'] = max(rec['is_cur'], float(is_cur))
                        rec['is_foc'] = max(rec['is_foc'], float(is_foc))
                        rec['calls'].add(ci)
                        rec['inv_ln'] = max(rec['inv_ln'], inv_ln)
                        rec['roles'].add(role)
                        rec['lbi'] = max(rec['lbi'], lbi)
                srecs = [by_n[n] for n in sorted(by_n)[:80]]
                m = len(srecs)
                ns = [r['n'] for r in srecs]
                def lwt(roles, cnt):
                    if roles <= {'imp'}:
                        return cnt * 0.12
                    if 'exp_fn_p' in roles or 'exp_const_p' in roles:
                        return cnt * 1.8
                    if 'loc_fn_p' in roles or 'exp_other' in roles or 'method' in roles:
                        return cnt * 1.3
                    return float(cnt)
                wts = [lwt(r['roles'], len(r['calls'])) for r in srecs]
                cov80 = [sum(wts[k] * math.exp(-abs(ns[k] - ns[j]) / 80.0) for k in range(m)) for j in range(m)]
                cov140 = [sum(wts[k] * math.exp(-abs(ns[k] - ns[j]) / 140.0) for k in range(m)) for j in range(m)]
                mc80 = max(1e-6, max(cov80))
                mc140 = max(1e-6, max(cov140))
                first_ni = next((ns[k] for k in range(m) if not (srecs[k]['roles'] <= {'imp'})), ns[0])
                for j, r in enumerate(srecs):
                    n = ns[j]
                    rs = r['roles']
                    lt = set(tokens(r['txt']))
                    rp = j / max(1, m - 1) if m > 1 else 0.5
                    qf = (sum(obs_idf(t) for t in (lt & q_toks)) / obs_q_idf_tot) if (lt & q_toks) else 0.0
                    pf = (sum(obs_idf(t) for t in (lt & all_pat_toks)) / obs_p_idf_tot) if (lt & all_pat_toks) else 0.0
                    lx.append([
                        float(rs <= {'imp'}), float(rs <= {'cmt'}),
                        float('exp_fn_p' in rs), float('exp_const_p' in rs), float('loc_fn_p' in rs),
                        float('method' in rs), float(n == first_ni),
                        rp, 1.0 - abs(rp - 0.55) * 2.0,
                        cov80[j] / mc80, cov140[j] / mc140,
                        min(1.5, r['lbi'] / 3.0), float(len(r['calls']) >= 2),
                        r['is_cur'], r['is_foc'], r['inv_ln'],
                        min(1.5, qf * 2.0), min(1.5, pf * 2.0),
                        float(n <= 30), float(31 <= n <= 120), float(121 <= n <= 240),
                        float(n <= 150), math.log1p(n) / 7.5,
                    ])
                    ly.append(is_line_hit(p, n, None, targets, labels))
            else:
                anc = tree.first_ne.get(p) if anchor_mode == 'first_nonempty' else tree.top_decl_anchor(p)
                if anc:
                    lx.append([0.0] * len(RT_LINE_FEATURE_NAMES))
                    ly.append(is_line_hit(p, anc[0], anc[1], targets, labels))
            has_anchor.append(bool(ly))
            line_x.append(lx)
            line_y.append(ly)

        moq = max(raw_obs_q) if raw_obs_q else 0.0
        mqs = max(raw_q_stem) if raw_q_stem else 0.0
        for i in range(n_cands):
            obs_rows[i].append(raw_obs_q[i] / moq if moq > 0 else 0.0)
            obs_rows[i].append(raw_q_stem[i] / mqs if mqs > 0 else 0.0)

        q_cnt = collections.Counter(tokens(task_text) + [al for k, al in ALIASES.items() if k in task_text])
        a_cnt = collections.Counter(q_cnt)
        for ps in dict.fromkeys(pat_strs):
            for t in tokens(ps):
                a_cnt[t] += 2
        pages.append(dict(
            parent=c['parent'], obs=obs_rows, fy=fy, base=baseline_hit(c, True),
            pdirs=[p.rsplit('/', 1)[0] if '/' in p else '' for p in all_paths],
            paths=all_paths, has_anchor=has_anchor, line_x=line_x, line_y=line_y,
            is_cur_grep=is_cur_grep_flags, q_toks=q_toks, task_syms=task_syms,
            q_cnt=q_cnt, a_cnt=a_cnt, branch_toks=all_branch_tokens,
        ))
    return pages


def attach_runtime_bodies(raw_pages, tree, obs_models):
    """Pre-rank by obs-only model, summarize <=24 top files (<=24 KiB each), and deconfound missing bodies."""
    out = []
    for idx_pg, p in enumerate(raw_pages):
        om = obs_models[idx_pg] if isinstance(obs_models, list) else obs_models
        paths = p['paths']
        n_cands = len(paths)
        scores = predict_linear(om, p['obs'])
        top_body = set(sorted(range(n_cands), key=lambda i: (-scores[i], paths[i]))[:RT_MAX_BODY_READS])
        summaries = [tree.rt_body(paths[i]) if i in top_body else None for i in range(n_cands)]
        body_df = collections.Counter()
        n_bodies = 0
        for s in summaries:
            if s is not None:
                n_bodies += 1
                for t in s['tf']:
                    body_df[t] += 1
        def b_idf(term):
            return math.log1p((n_bodies + 1.0) / (1.0 + body_df.get(term, 0)))
        max_df = 0.85 * n_bodies if n_bodies >= 8 else (n_bodies + 1)
        q_w = {t: b_idf(t) * (1.0 + min(3, cnt) / 4.0) for t, cnt in p['q_cnt'].items() if body_df.get(t, 0) < max_df}
        a_w = {t: b_idf(t) * (1.0 + min(3, cnt) / 4.0) for t, cnt in p['a_cnt'].items() if body_df.get(t, 0) < max_df}
        q_tot = max(1e-6, sum(q_w.values()))
        q_idf_tot = max(1e-6, sum(b_idf(t) for t in p['q_toks']))
        avgdl = 450.0
        bma_vals = [0.0] * n_cands
        qcov_vals = [0.0] * n_cands
        for i, s in enumerate(summaries):
            if s is None or not s['dl']:
                continue
            tf = s['tf']
            denom = 1.2 * (0.25 + 0.75 * (s['dl'] / avgdl))
            sa = qc = 0.0
            for t, w in a_w.items():
                f = tf.get(t)
                if f:
                    sa += w * (2.2 * f) / (f + denom)
            for t, w in q_w.items():
                if t in tf:
                    qc += w
            bma_vals[i] = sa
            qcov_vals[i] = qc / q_tot
        max_bma = max(bma_vals) if bma_vals else 0.0
        order = sorted(range(n_cands), key=lambda i: (-bma_vals[i], i))
        bma_rank = [0] * n_cands
        for r, i in enumerate(order, 1):
            bma_rank[i] = r
        br_toks = p['branch_toks']
        n_br = len(br_toks)
        snap_rows, has_body, raw_eq, raw_hq = [], [], [], []
        for i, s in enumerate(summaries):
            if s is None:
                has_body.append(False)
                raw_eq.append(0.0)
                raw_hq.append(0.0)
                snap_rows.append([0.0] * 10)
                continue
            has_body.append(True)
            tf = s['tf']
            bbr = (sum(1 for bt in br_toks if all(t in tf for t in bt)) / n_br) if (n_br >= 2 and s['dl']) else 0.0
            eq = (sum(b_idf(t) for t in (s['exp_toks'] & p['q_toks'])) / q_idf_tot) if s['exp_toks'] else 0.0
            hq = (sum(b_idf(t) for t in (s['head_toks'] & p['q_toks'])) / q_idf_tot) if s['head_toks'] else 0.0
            raw_eq.append(eq)
            raw_hq.append(hq)
            bma_rel = bma_vals[i] / max_bma if max_bma > 0 else 0.0
            bma_rr = (1.0 / (1.0 + bma_rank[i])) if bma_vals[i] > 0 else 0.0
            icg = p['is_cur_grep'][i]
            snap_rows.append([
                bma_rel, bma_rr, qcov_vals[i], bma_rel * (1.0 - icg), bbr,
                min(1.5, eq * 2.5), min(1.0, len(s['decl_syms'] & p['task_syms']) / 2.0) if s['decl_syms'] else 0.0,
                min(1.5, hq * 2.5), min(1.5, hq * 2.5) * (1.0 - icg),
                math.log1p(s['prefix_lines']) / 7.5,
            ])
        meq = max(raw_eq) if raw_eq else 0.0
        mhq = max(raw_hq) if raw_hq else 0.0
        for i in range(n_cands):
            snap_rows[i].append(raw_eq[i] / meq if meq > 0 else 0.0)
            snap_rows[i].append(raw_hq[i] / mhq if mhq > 0 else 0.0)
        imp_snap, nuis = deconfound_snapshot_block(snap_rows, has_body)
        fx = [o + s + [nv] for o, s, nv in zip(p['obs'], imp_snap, nuis)]
        out.append(dict(
            parent=p['parent'], fx=fx, fy=p['fy'], base=p['base'],
            pdirs=p['pdirs'], paths=paths, has_anchor=p['has_anchor'],
            line_x=p['line_x'], line_y=p['line_y'],
        ))
    return out


def round_model(model, strip_last=False, digits=6):
    w, mu, sd = model
    if strip_last:
        w, mu, sd = w[:-1], mu[:-1], sd[:-1]
    return (
        [round(float(x), digits) for x in w],
        [round(float(x), digits) for x in mu],
        [round(float(x), digits) for x in sd],
    )


def export_runtime_weights_ts(dest_path, obs_model, full_model, line_model, l2, line_l2, train_pages, train_parents):
    om = round_model(obs_model, strip_last=False)
    fm = round_model(full_model, strip_last=True)
    lm = round_model(line_model, strip_last=False)
    def synth(n):
        return [round(((i * 7 + 3) % 11) / 10.0, 2) for i in range(n)]
    obs_vec = synth(len(RT_OBS_FEATURE_NAMES))
    full_vec = synth(len(RT_OBS_FEATURE_NAMES) + len(RT_BODY_FEATURE_NAMES))
    line_vec = synth(len(RT_LINE_FEATURE_NAMES))
    def dot_std(m, vec):
        w, mu, sd = m
        return round(sum(((v - m_) / s_) * w_ for v, w_, m_, s_ in zip(vec, w, mu, sd)), 9)
    payload = dict(
        obsModel=dict(w=om[0], mu=om[1], sd=om[2]),
        fileModel=dict(w=fm[0], mu=fm[1], sd=fm[2]),
        lineModel=dict(w=lm[0], mu=lm[1], sd=lm[2]),
        parityCheck=dict(
            obsScore=dot_std(om, obs_vec),
            fileScore=dot_std(fm, full_vec),
            lineScore=dot_std(lm, line_vec),
        ),
    )
    header = (
        '/**\n'
        ' * Offline-fitted two-stage convex ListNet parameters for fast-context-shortlist.ts.\n'
        f' * Trained strictly on the parent-disjoint `train` cohort ({train_pages} pages, {train_parents} parents,\n'
        f' * prior to 2026-09-01, pinned Git rev {REVS["train"][:12]}) with l2={l2}, line_l2={line_l2}.\n'
        ' * Contains numeric feature standardization (mu, sd) and linear weights (w) only:\n'
        ' * no file paths, task IDs, parent IDs, or log content. The `absent_from_body`\n'
        ' * deconfounding nuisance column was absorbed at fit time and dropped here.\n'
        ' *\n'
        ' * Regenerate via:\n'
        ' *   python3 -B kun/scripts/fast-context-two-stage-replay.py --runtime-aligned --locked-late \\\n'
        ' *     --export-ts kun/src/adapters/tool/fast-context-shortlist-weights.ts\n'
        ' */\n'
        'export interface FastContextLinearModel {\n'
        '  readonly w: readonly number[]\n'
        '  readonly mu: readonly number[]\n'
        '  readonly sd: readonly number[]\n'
        '}\n\n'
        f'export const FAST_CONTEXT_RT_OBS_DIM = {len(RT_OBS_FEATURE_NAMES)}\n'
        f'export const FAST_CONTEXT_RT_BODY_DIM = {len(RT_BODY_FEATURE_NAMES)}\n'
        f'export const FAST_CONTEXT_RT_LINE_DIM = {len(RT_LINE_FEATURE_NAMES)}\n'
        f'export const FAST_CONTEXT_RT_MAX_BODY_READS = {RT_MAX_BODY_READS}\n'
        f'export const FAST_CONTEXT_RT_MAX_BODY_BYTES = {RT_MAX_BODY_BYTES}\n'
        f'export const FAST_CONTEXT_RT_MAX_BODY_TOKENS = {RT_MAX_BODY_TOKENS}\n\n'
        'export const FAST_CONTEXT_SHORTLIST_WEIGHTS: {\n'
        '  readonly obsModel: FastContextLinearModel\n'
        '  readonly fileModel: FastContextLinearModel\n'
        '  readonly lineModel: FastContextLinearModel\n'
        '  readonly parityCheck: { readonly obsScore: number; readonly fileScore: number; readonly lineScore: number }\n'
        '} = '
    )
    dest_path.write_text(header + json.dumps(payload, separators=(',', ':')) + '\n', encoding='utf-8')


def run_runtime_aligned(args, cases_by_fold, folds, t0):
    tree_cache = {}
    trees = {}
    for f in folds:
        rev = REVS[f]
        if rev not in tree_cache:
            needed = set()
            for ff in folds:
                if REVS[ff] != rev:
                    continue
                for c in cases_by_fold[ff]:
                    for p, _, _ in c['rows']:
                        needed.add(p)
                    for d in c['discoveries']:
                        needed.update(d['paths'])
                    needed.update(h.strip().rstrip('/') for h in c['hints'])
                    needed.update(EXPLICIT_PATH.findall(c['task']))
            tree_cache[rev] = TreeSnapshot(
                args.workspace.resolve(), rev, needed, full_body_df=False, max_file_bytes=RT_MAX_FILE_BYTES
            )
            print(f'[rt-tree] {f} ({rev[:12]}): {tree_cache[rev].files_count} files ({time.monotonic() - t0:.1f}s)', file=sys.stderr, flush=True)
        trees[f] = tree_cache[rev]

    sym_hint_lex = not args.no_sym_hint_lex
    eval_folds = [f for f in folds if f != 'train']
    raw_tr = build_runtime_raw_pages(cases_by_fold['train'], trees['train'], 'sub', frozenset(('bare', 'symdef')), 'first_nonempty', sym_hint_lex)
    parents = sorted({p['parent'] for p in raw_tr})
    pmap = {pr: int(hashlib.md5(pr.encode()).hexdigest(), 16) % 5 for pr in parents}
    fold_obs = {}
    for k in range(5):
        tk = [p for p in raw_tr if pmap[p['parent']] != k]
        fold_obs[k] = fit_listnet([(p['obs'], p['fy']) for p in tk], l2=args.l2, sd_floor=DEFAULT_SD_FLOOR, has_nuisance=False)
    oof_obs_models = [fold_obs[pmap[p['parent']]] for p in raw_tr]
    obs_full = fit_listnet([(p['obs'], p['fy']) for p in raw_tr], l2=args.l2, sd_floor=DEFAULT_SD_FLOOR, has_nuisance=False)
    tr_full = attach_runtime_bodies(raw_tr, trees['train'], oof_obs_models)

    cv_hits = cv_fhits = 0
    for k in range(5):
        tk = [p for p in tr_full if pmap[p['parent']] != k]
        vk = [p for p in tr_full if pmap[p['parent']] == k]
        r_cv = eval_pages(vk, fit_two_stage(tk, l2=args.l2), dir_pen=args.dir_pen)
        cv_hits += r_cv['hits']
        cv_fhits += r_cv['file_hits']
    full_model, line_model = fit_two_stage(tr_full, l2=args.l2)
    om_r = round_model(obs_full, strip_last=False)
    fm_r_raw = round_model(full_model, strip_last=True)
    fm_eval = (fm_r_raw[0] + [0.0], fm_r_raw[1] + [0.0], fm_r_raw[2] + [1.0])
    lm_eval = round_model(line_model, strip_last=False)

    results = {}
    for label, contract, amode in [
        ('rt_p3_single_decl40', 'single', 'top_code'),
        ('rt_p3_prior_sub_decl40', 'prior_sub', 'top_code'),
        ('rt_p3_step_sub_decl40', 'sub', 'top_code'),
        ('rt_p3_step_sub_top1', 'sub', 'first_nonempty'),
    ]:
        row = {}
        for f in eval_folds:
            raw_f = build_runtime_raw_pages(cases_by_fold[f], trees[f], contract, frozenset(('bare', 'symdef')), amode, sym_hint_lex)
            built_f = attach_runtime_bodies(raw_f, trees[f], om_r)
            row[f] = eval_pages(built_f, (fm_eval, lm_eval), dir_pen=args.dir_pen, with_ci=(f in ('archive', 'holdout')))
        # Also evaluate obs-only pre-ranker on step_sub_top1 for diagnostic comparison.
        if label == 'rt_p3_step_sub_top1':
            obs_row = {}
            for f in eval_folds:
                raw_f = build_runtime_raw_pages(cases_by_fold[f], trees[f], contract, frozenset(('bare', 'symdef')), amode, sym_hint_lex)
                obs_pages = [dict(p, fx=p['obs']) for p in raw_f]
                obs_row[f] = eval_pages(obs_pages, (om_r, lm_eval), dir_pen=args.dir_pen, with_ci=(f in ('archive', 'holdout')))
            results['rt_p3_obs_only_step_sub_top1'] = obs_row
        results[label] = row

    if args.export_ts is not None:
        export_runtime_weights_ts(args.export_ts, obs_full, full_model, line_model, args.l2, DEFAULT_LINE_L2, len(raw_tr), len(parents))
        print(f'[export] wrote {args.export_ts}', file=sys.stderr, flush=True)
    for snap in tree_cache.values():
        snap.close()
    print(json.dumps(dict(
        mode='runtime_aligned',
        dims=dict(obs=len(RT_OBS_FEATURE_NAMES), body=len(RT_BODY_FEATURE_NAMES), line=len(RT_LINE_FEATURE_NAMES)),
        bounds=dict(max_file_bytes=RT_MAX_FILE_BYTES, max_body_bytes=RT_MAX_BODY_BYTES, max_body_tokens=RT_MAX_BODY_TOKENS, max_body_reads=RT_MAX_BODY_READS),
        train_cv5=dict(hits=cv_hits, file_hits=cv_fhits, pages=len(raw_tr), parents=len(parents)),
        results=results,
        elapsed_seconds=round(time.monotonic() - t0, 2),
    ), indent=2))


def previous_runtime_shortlist_hits(cases, tree):
    """Mirror the turn-10 shortlist heuristic that allowed 4,000-line body scans to override grep matches."""
    grep_only = rel_exact = rel_coord = 0
    for c in cases:
        targets, labels, rows = c['targets'], c['labels'], c['rows']
        q_list = fc_query_terms(c['task'])
        p_list = fc_query_terms(re.sub(r'\\[a-zA-Z]', ' ', c['pattern']))
        q_set, p_set = set(q_list), set(p_list)
        hints = [h.rstrip('/') for h in c['hints']]
        first_rank = {}
        for p, _, _ in rows:
            if p not in first_rank:
                first_rank[p] = len(first_rank)
        def run(include_related):
            best = {}
            def offer(p, n, raw, src):
                txt = raw.strip()[:300]
                if not txt:
                    return
                ws = set(fc_words(txt))
                qh = len(ws & q_set)
                ph = len(ws & p_set)
                if src != 'grep' and qh + ph == 0:
                    return
                r = first_rank.get(p)
                hinted = any(h == '.' or p == h or p.startswith(h + '/') for h in hints)
                sc = fc_score_path(p, q_list, p_list, hinted) / 3.0 + min(qh, 5) * 1.8 + min(ph, 4) + (0.0 if r is None else 4.0 / (2.0 + r)) + (1.0 if src == 'grep' else 0.0)
                ex = best.get(p)
                if ex is None or sc > ex[0]:
                    best[p] = (sc, p, n, None if src == 'grep' else txt)
            for p, n, txt in rows:
                if type(n) is int and n > 0:
                    offer(p, n, txt, 'grep')
            if include_related:
                for p in list(first_rank)[:12]:
                    for i, raw in enumerate(tree.lines(p)[:4000]):
                        if len(raw) <= 1000:
                            offer(p, i + 1, raw, 'related_line')
            return sorted(best.values(), key=lambda item: -item[0])[:5]
        grep_only += int(any(is_line_hit(p, n, t, targets, labels) for _, p, n, t in run(False)))
        top_r = run(True)
        rel_exact += int(any(is_line_hit(p, n, t, targets, labels) for _, p, n, t in top_r))
        rel_coord += int(any(is_line_hit(p, n, None, targets, labels) for _, p, n, _ in top_r))
    return dict(grep_only=grep_only, related_line_exact=rel_exact, related_line_coord_upper=rel_coord)


def baseline_hit(case, two_per_file=True):
    cap = 2 if two_per_file else 1
    seen = collections.Counter()
    front, rest = [], []
    for p, n, _ in case['rows']:
        (front if seen[p] < cap else rest).append((p, n, None))
        seen[p] += 1
    return int(any(is_line_hit(p, n, t, case['targets'], case['labels']) for p, n, t in (front + rest)[:5]))


def fit_two_stage(train_pages, l2=DEFAULT_L2, line_l2=DEFAULT_LINE_L2, sd_floor=DEFAULT_SD_FLOOR):
    f_model = fit_listnet([(p['fx'], p['fy']) for p in train_pages], l2=l2, sd_floor=sd_floor, has_nuisance=True)
    l_groups = []
    for p in train_pages:
        for fi, yv in enumerate(p['fy']):
            if yv > 0.5 and len(p['line_y'][fi]) >= 2:
                ys = [1.0 if h else 0.0 for h in p['line_y'][fi]]
                if 0.0 < sum(ys) < len(ys):
                    l_groups.append((p['line_x'][fi], ys))
    l_model = fit_listnet(l_groups, l2=line_l2, sd_floor=0.25, has_nuisance=False, lr=0.25, steps=90)
    return f_model, l_model


def eval_pages(pages, models, dir_pen=DEFAULT_DIR_PEN, with_ci=False):
    f_model, l_model = models
    hits = fhits = fceil = lceil = gained = lost = 0
    by_parent = collections.defaultdict(list)
    for p in pages:
        elig = [i for i, ok in enumerate(p['has_anchor']) if ok]
        fceil += int(any(yv > 0.5 for yv in p['fy']))
        lceil += int(any(yv > 0.5 and any(p['line_y'][i]) for i, yv in enumerate(p['fy'])))
        hit = 0
        if elig:
            fs = predict_linear(f_model, p['fx'])
            top = select_top_indices(fs, elig, p['pdirs'], dir_pen=dir_pen, k=5)
            fhits += int(any(p['fy'][i] > 0.5 for i in top))
            for i in top:
                ly = p['line_y'][i]
                if len(ly) == 1:
                    chosen = 0
                else:
                    ls = predict_linear(l_model, p['line_x'][i])
                    chosen = max(range(len(ls)), key=lambda j: ls[j])
                if ly[chosen]:
                    hit = 1
                    break
        hits += hit
        if hit and not p['base']:
            gained += 1
        elif p['base'] and not hit:
            lost += 1
        by_parent[p['parent']].append(hit - p['base'])
    n = len(pages)
    res = dict(hits=hits, pages=n, misses=n - hits, file_hits=fhits, file_ceiling=fceil, line_ceiling=lceil, gained=gained, lost=lost)
    if with_ci and len(by_parent) >= 2:
        groups = [(sum(v), len(v)) for v in by_parent.values()]
        rng = random.Random(931)
        deltas = sorted(
            sum(v for v, _ in sample) / sum(cnt for _, cnt in sample)
            for sample in (rng.choices(groups, k=len(groups)) for _ in range(2000))
        )
        res['delta_hit_rate_pp_ci95'] = [round(deltas[49] * 100, 2), round(deltas[1949] * 100, 2)]
    return res


def residual_taxonomy(cases, pages, tree, models, dir_pen=DEFAULT_DIR_PEN):
    f_model, l_model = models
    counts = collections.Counter()
    for c, p in zip(cases, pages):
        tpaths = {tp for tp, _, _ in c['targets']}
        elig = [i for i, ok in enumerate(p['has_anchor']) if ok]
        fs = predict_linear(f_model, p['fx']) if elig else []
        order = sorted(elig, key=lambda i: (-fs[i], i))
        top = select_top_indices(fs, elig, p['pdirs'], dir_pen=dir_pen, k=5) if elig else []
        pos_top = [i for i in top if p['fy'][i] > 0.5]
        if pos_top:
            hit = False
            any_cand = False
            for i in pos_top:
                ly = p['line_y'][i]
                if any(ly):
                    any_cand = True
                chosen = 0 if len(ly) == 1 else max(range(len(ly)), key=lambda j: predict_linear(l_model, p['line_x'][i])[j])
                if ly[chosen]:
                    hit = True
            if hit:
                counts['hit'] += 1
            elif any_cand:
                counts['miss_right_file_line_rank'] += 1
            else:
                counts['miss_right_file_no_matching_line_or_drift'] += 1
            continue
        if any(yv > 0.5 for yv in p['fy']):
            ranks = [r for r, i in enumerate(order, 1) if p['fy'][i] > 0.5]
            if not ranks:
                counts['miss_in_pool_no_snapshot_anchor'] += 1
            elif ranks[0] <= 7:
                counts['miss_file_rank_6_7'] += 1
            elif ranks[0] <= 10:
                counts['miss_file_rank_8_10'] += 1
            elif ranks[0] <= 20:
                counts['miss_file_rank_11_20'] += 1
            else:
                counts['miss_file_rank_21_plus'] += 1
            continue
        ov_paths = {fp for d in filter_discoveries(c['discoveries'], c['step'], c['owners'], 'ov') for fp in d['paths']}
        any_paths = {fp for d in filter_discoveries(c['discoveries'], c['step'], c['owners'], 'any') for fp in d['paths']}
        if tpaths & ov_paths:
            counts['miss_absent_but_in_ov_peers'] += 1
        elif tpaths & any_paths:
            counts['miss_absent_but_in_child_any'] += 1
        elif tree.covers_labels(c['labels']):
            counts['miss_absent_but_in_pinned_snapshot'] += 1
        else:
            counts['miss_absent_unrecoverable_in_pinned_snapshot'] += 1
    return dict(sorted(counts.items()))


def oracle_ceiling(cases, tree, contract):
    hit = 0
    for c in cases:
        obs_ok = any(is_line_hit(p, n, None, c['targets'], c['labels']) for p, n, _ in c['rows'] if type(n) is int and n > 0)
        if not obs_ok:
            for d in filter_discoveries(c['discoveries'], c['step'], c['owners'], contract):
                if any(is_line_hit(p, n, None, c['targets'], c['labels']) for p, n, _ in d['lines']):
                    obs_ok = True
                    break
        if obs_ok or tree.covers_labels(c['labels']):
            hit += 1
    return hit


def extract_cases_from_logs(workspace, data_dir, fold, loaders):
    C, P, D, R = loaders
    db_uri = f'file:{data_dir / "index.sqlite3"}?mode=ro'
    with sqlite3.connect(db_uri, uri=True) as db:
        if fold == 'train':
            rows = db.execute(
                "SELECT id,parent_thread_id,created_at FROM threads WHERE workspace=? "
                "AND title='Child agent: Fast Context retrieval' AND parent_thread_id IS NOT NULL "
                "AND created_at<? ORDER BY created_at,id",
                (str(workspace), D['FRESH_END']),
            ).fetchall()
            excluded = {p for _, p, d in rows if d >= P['ARCHIVE_START']}
            children = [(cid, p) for cid, p, d in rows if d < P['ARCHIVE_START'] and p not in excluded]
        elif fold == 'later':
            rows = db.execute(
                "SELECT id,parent_thread_id,created_at FROM threads WHERE workspace=? "
                "AND title='Child agent: Fast Context retrieval' AND parent_thread_id IS NOT NULL "
                "AND created_at<? ORDER BY created_at,id",
                (str(workspace), C['LATER_END']),
            ).fetchall()
            old = {p for _, p, d in rows if d < D['FRESH_END']}
            children = [
                (cid, p) for cid, p, d in rows
                if d >= D['FRESH_END'] and p not in old and hashlib.sha256(p.encode()).hexdigest() != D['STUDY_PARENT_HASH']
            ]
        else:
            children = P['cohort'](db, workspace, fold)

    cases = []
    for child, parent in children:
        tdir = data_dir / 'threads' / child
        if not (tdir / 'events.jsonl').is_file() or not (tdir / 'messages.jsonl').is_file():
            continue
        items = list({i['id']: i for i in R['logs'](tdir / 'messages.jsonl')}.values())
        events = list(R['logs'](tdir / 'events.jsonl'))
        if fold in ('train', 'archive'):
            events = P['archived_step_events'](items, events)
            if events is None:
                continue
            for it in items:
                if it['kind'] == 'tool_result' and it.get('toolName') == 'grep' and isinstance(it.get('output'), dict):
                    out = it['output']
                    out['ranking'] = 'relevance' if 'ranking' not in out else 'skip'
        prompts = [i for i in items if i['kind'] == 'user_message']
        if len(prompts) != 1:
            continue
        prompt_text = prompts[0]['text']
        turn = prompts[0]['turnId']
        tasks = R['task_texts'](prompt_text)
        if not tasks:
            continue
        steps, step = {}, None
        for ev in events:
            if ev.get('turnId') != turn:
                continue
            if ev['kind'] == 'context_snapshot':
                step = ev.get('stepIndex')
            elif ev['kind'] == 'tool_call_ready' and isinstance(step, int):
                steps[ev['callId']] = step
        results = {
            i['callId']: i for i in items
            if i['kind'] == 'tool_result' and i['turnId'] == turn and i.get('status') == 'completed' and not i.get('isError')
        }
        reads, greps, discoveries = [], [], []
        read_content = {}
        for item in items:
            if item['kind'] != 'tool_call' or item['turnId'] != turn or item['callId'] not in steps or item['callId'] not in results:
                continue
            s = steps[item['callId']]
            args = item.get('arguments', {})
            owners = args.get('task_indexes', [1] if len(tasks) == 1 else [])
            if not isinstance(owners, list) or not owners or any(type(k) != int or k not in tasks for k in owners):
                continue
            output = results[item['callId']].get('output')
            if not isinstance(output, dict):
                continue
            if item['toolName'] in ('glob', 'grep'):
                matches = [m for m in output.get('matches', []) if isinstance(m, dict) and m.get('relative_path')]
                paths = list(dict.fromkeys(m['relative_path'] for m in matches))
                lines = [
                    (m['relative_path'], m.get('line', m.get('line_number')), str(m.get('text', '')))
                    for m in matches
                ] if item['toolName'] == 'grep' else []
                lines = [(p, n, t) for p, n, t in lines if type(n) is int and n > 0]
                discoveries.append(dict(
                    step=s, kind=item['toolName'], owners=set(owners), paths=paths, lines=lines,
                    call_id=item['callId'], args=args,
                    truncated=bool(output.get('truncated') or output.get('has_more')),
                ))
            if item['toolName'] == 'read' and output.get('start_line') and output.get('relative_path'):
                lo = output['start_line']
                hi = output.get('end_line') or lo
                clines = output.get('content', '').split('\n')
                reads.append((s, set(owners), output['relative_path'], lo, hi, clines))
                read_content.setdefault((s, output['relative_path']), []).append((set(owners), lo, clines))
            elif item['toolName'] == 'grep' and output.get('ranking') == 'relevance' and not args.get('cursor'):
                files_seen = set()
                rows = []
                for m in output.get('matches', []):
                    if isinstance(m, dict) and m.get('relative_path'):
                        files_seen.add(m['relative_path'])
                        rows.append((m['relative_path'], m.get('line', m.get('line_number', 0)), str(m.get('text', ''))))
                if len(files_seen) >= 2:
                    greps.append(dict(step=s, owners=set(owners), rows=rows, call_id=item['callId'], args=args, output=output))
        priority = re.search(r'^Priority scope[^\n]*:\n((?:- [^\n]+(?:\n|$))+)', prompt_text, re.M)
        hints = [line[2:].strip() for line in priority[1].splitlines()] if priority else []
        for g in greps:
            s = g['step']
            owners = g['owners']
            seen = {path for rs, _, path, _, _, _ in reads if rs <= s}
            ranges = [(path, lo, hi) for rs, idx, path, lo, hi, _ in reads if rs == s + 1 and owners & idx and path not in seen]
            if not ranges:
                continue
            labels = [
                (p, lo, hi, content) for p, lo, hi in ranges
                for idx, start, content in read_content.get((s + 1, p), [])
                if start == lo and idx & owners
            ]
            cases.append(dict(
                parent=parent, step=s, owners=owners, tasks=tasks,
                task='\n'.join(tasks[i] for i in sorted(owners)),
                pattern=g['args'].get('pattern', ''), args=g['args'],
                truncated=bool(g['output'].get('truncated') or g['output'].get('has_more')),
                rows=g['rows'],
                discoveries=[d for d in discoveries if d['step'] <= s and d['call_id'] != g['call_id']],
                prior_reads=[r for r in reads if r[0] <= s],
                hints=hints, seen=seen, targets=ranges, labels=labels,
            ))
    return cases


def main():
    parser = argparse.ArgumentParser(description='Reproduce two-stage ListNet and zero-ML runtime shortlist replays (aggregates only).')
    parser.add_argument('--workspace', type=Path, default=DEFAULT_WORKSPACE)
    parser.add_argument('--data', type=Path, default=DEFAULT_DATA)
    parser.add_argument('--feature-mode', choices=('clean_nf', 'clean'), default=DEFAULT_FEATURE_MODE)
    parser.add_argument('--no-sym-hint-lex', action='store_true')
    parser.add_argument('--dir-pen', type=float, default=DEFAULT_DIR_PEN)
    parser.add_argument('--l2', type=float, default=DEFAULT_L2)
    parser.add_argument('--train-plus-archive', action='store_true')
    parser.add_argument('--locked-late', action='store_true', help='Also score the unmerged 1-parent fresh (7p) and later (3p) windows.')
    parser.add_argument('--with-pattern-regrep', action='store_true', help='Also run B3 packed-tree git grep expansion on truncated/sparse calls.')
    parser.add_argument('--runtime-aligned', action='store_true', help='Train and evaluate the runtime-aligned bounded 64+12f two-stage model (candidate-pool IDF, <=24 KiB top-24 body prefix).')
    parser.add_argument('--export-ts', type=Path, default=None, help='With --runtime-aligned, write numeric weights module to this TypeScript path.')
    args = parser.parse_args()

    t0 = time.monotonic()
    C = runpy.run_path(str(SCRIPTS_DIR / 'fast-context-chronological-ranker.py'))
    loaders = (C, C['P'], C['D'], C['R'])
    folds = ['train', 'dev', 'archive', 'holdout'] + (['fresh', 'later'] if args.locked_late else [])
    cases_by_fold = {}
    for f in folds:
        cases_by_fold[f] = extract_cases_from_logs(args.workspace.resolve(), args.data.resolve(), f, loaders)
        print(f'[cases] {f}: {len(cases_by_fold[f])} pages ({time.monotonic() - t0:.1f}s)', file=sys.stderr, flush=True)
    if args.runtime_aligned:
        run_runtime_aligned(args, cases_by_fold, folds, t0)
        return
    tree_cache = {}
    trees = {}
    for f in folds:
        rev = REVS[f]
        if rev not in tree_cache:
            needed = set()
            for ff in folds:
                if REVS[ff] != rev:
                    continue
                for c in cases_by_fold[ff]:
                    for p, _, _ in c['rows']:
                        needed.add(p)
                    for d in c['discoveries']:
                        needed.update(d['paths'])
                    needed.update(h.strip().rstrip('/') for h in c['hints'])
                    needed.update(EXPLICIT_PATH.findall(c['task']))
            tree_cache[rev] = TreeSnapshot(args.workspace.resolve(), rev, needed)
            print(f'[tree] {f} ({rev[:12]}): {tree_cache[rev].files_count} files ({time.monotonic() - t0:.1f}s)', file=sys.stderr, flush=True)
        trees[f] = tree_cache[rev]

    eval_folds = [f for f in folds if f != 'train']
    baselines = {}
    for f in eval_folds:
        cs = cases_by_fold[f]
        tr_snap = trees[f]
        entry = dict(
            pages=len(cs),
            parents=len({c['parent'] for c in cs}),
            two_per_file=sum(baseline_hit(c, True) for c in cs),
            one_per_file_front=sum(baseline_hit(c, False) for c in cs),
            oracle_obs_sub_plus_snap=oracle_ceiling(cs, tr_snap, 'sub'),
            oracle_obs_any_plus_snap=oracle_ceiling(cs, tr_snap, 'any'),
            previous_runtime_shortlist=previous_runtime_shortlist_hits(cs, tr_snap),
        )
        for nm, mode, pam in [
            ('runtime_v1_single', 'single', 'decl40'),
            ('runtime_v2_prior_sub_decl40', 'prior_sub', 'decl40'),
            ('runtime_v2_prior_sub_top1', 'prior_sub', 'first_nonempty'),
            ('runtime_v3_step_sub_decl40', 'sub', 'decl40'),
            ('runtime_v3_step_sub_top1', 'sub', 'first_nonempty'),
            ('runtime_v4_step_ov_top1', 'ov', 'first_nonempty'),
        ]:
            lh = fh = 0
            for c in cs:
                tpaths = {p for p, _, _ in c['targets']}
                preds = zero_ml_shortlist(c, tr_snap, mode, pam)
                fh += int(any(p in tpaths for p, _, _ in preds))
                lh += int(any(is_line_hit(p, ln, tx, c['targets'], c['labels']) for p, ln, tx in preds))
            entry[nm] = dict(hits=lh, file_hits=fh)
        baselines[f] = entry

    track_specs = [
        ('A0_single_obs', 'single', frozenset(), 'first_nonempty'),
        ('A1_single_bare_symdef', 'single', frozenset(('bare', 'symdef')), 'first_nonempty'),
        ('B0_prior_sub_obs', 'prior_sub', frozenset(), 'first_nonempty'),
        ('B1_sub_obs', 'sub', frozenset(), 'first_nonempty'),
        ('B2_sub_bare_symdef', 'sub', frozenset(('bare', 'symdef')), 'first_nonempty'),
        ('B2_sub_bare_symdef_topcode', 'sub', frozenset(('bare', 'symdef')), 'top_code'),
        *(([('B3_sub_bare_symdef_pat_trunc', 'sub', frozenset(('bare', 'symdef', 'pat_snap_trunc')), 'first_nonempty')]) if args.with_pattern_regrep else []),
        ('C0_ov_bare_symdef', 'ov', frozenset(('bare', 'symdef')), 'first_nonempty'),
        ('C1_any_bare_symdef', 'any', frozenset(('bare', 'symdef')), 'first_nonempty'),
    ]
    print(f'[baselines] done ({time.monotonic() - t0:.1f}s)', file=sys.stderr, flush=True)
    sym_hint_lex = not args.no_sym_hint_lex
    tracks = {}
    taxonomy = {}
    for name, contract, eflags, amode in track_specs:
        built = {
            f: build_pages(cases_by_fold[f], trees[f], contract, eflags, amode, args.feature_mode, sym_hint_lex)
            for f in folds
        }
        tr = built['train']
        parents = sorted({p['parent'] for p in tr})
        pmap = {pr: int(hashlib.md5(pr.encode()).hexdigest(), 16) % 5 for pr in parents}
        cv_hits = cv_fhits = 0
        for k in range(5):
            tk = [p for p in tr if pmap[p['parent']] != k]
            vk = [p for p in tr if pmap[p['parent']] == k]
            r_cv = eval_pages(vk, fit_two_stage(tk, l2=args.l2), dir_pen=args.dir_pen)
            cv_hits += r_cv['hits']
            cv_fhits += r_cv['file_hits']
        models = fit_two_stage(tr, l2=args.l2)
        row = dict(train_cv5=dict(hits=cv_hits, file_hits=cv_fhits, pages=len(tr)))
        for f in eval_folds:
            row[f] = eval_pages(built[f], models, dir_pen=args.dir_pen, with_ci=(f in ('archive', 'holdout')))
        if args.train_plus_archive:
            models_ta = fit_two_stage(tr + built['archive'], l2=args.l2 + 10.0)
            row['train_plus_archive'] = {
                f: eval_pages(built[f], models_ta, dir_pen=args.dir_pen, with_ci=(f == 'holdout'))
                for f in eval_folds if f != 'archive'
            }
        tracks[name] = row
        print(f'[track] {name} done ({time.monotonic() - t0:.1f}s)', file=sys.stderr, flush=True)
        if name == 'B2_sub_bare_symdef':
            for f in ('dev', 'archive', 'holdout'):
                taxonomy[f] = residual_taxonomy(cases_by_fold[f], built[f], trees[f], models, dir_pen=args.dir_pen)

    for snap in tree_cache.values():
        snap.close()

    report = dict(
        config=dict(
            feature_mode=args.feature_mode,
            sym_hint_lex=sym_hint_lex,
            dir_pen=args.dir_pen,
            l2=args.l2,
            numpy_used=np is not None,
        ),
        cohorts={f: dict(pages=len(cases_by_fold[f]), parents=len({c['parent'] for c in cases_by_fold[f]}), rev=REVS[f]) for f in folds},
        baselines=baselines,
        tracks=tracks,
        residual_taxonomy_B2=taxonomy,
        elapsed_seconds=round(time.monotonic() - t0, 2),
    )
    print(json.dumps(report, indent=2))


if __name__ == '__main__':
    main()
