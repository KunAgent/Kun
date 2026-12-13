"""Core helpers, ListNet solver, and Git tree snapshot reader for Fast Context two-stage replay."""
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


