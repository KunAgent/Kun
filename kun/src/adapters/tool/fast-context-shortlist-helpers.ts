import { constants } from 'node:fs'
import { contentDigest, retrievalScope } from './local-retrieval-cache.js'
import { open, realpath } from 'node:fs/promises'
import { basename, posix, relative, resolve } from 'node:path'
import type {
  FastContextFileBodySummary,
  FastContextShortlistAnchor,
  ToolHostContext
} from '../../ports/tool-host.js'
import { isBinaryBuffer, normalizeToolPath, resolveWorkspacePath } from './builtin-tool-utils.js'
import { isFastContextDiscoveryExcluded, isFastContextExcludedPath, type EffectiveFastContextSearchBounds } from './fast-context-search-bounds.js'
import {
  FAST_CONTEXT_RT_MAX_BODY_BYTES,
  FAST_CONTEXT_RT_MAX_BODY_TOKENS,
  FAST_CONTEXT_SHORTLIST_WEIGHTS,
  type FastContextLinearModel
} from './fast-context-shortlist-weights.js'
import { isPathInsideOrEqual } from './workspace-path.js'

export const MAX_SHORTLIST = 5
export const MAX_RELATED_FILE_READS = 8
export const MAX_NAME_FILES = 4
export const MAX_SYMDEF_FILES = 4
const MAX_FILE_BYTES = 128 * 1024
export const MAX_INDEX_FILES = 50_000
const MAX_BODY_CACHE_ENTRIES = 256
export const MAX_BODY_CONCURRENCY = 6
const MAX_LINES_PER_FILE = 80
const MAX_PATTERN_LENGTH = 220
const MAX_BRANCHES = 12
export const AVG_BODY_TOKENS = 450

const MODEL_WORD = /[A-Za-z][A-Za-z0-9_$]{1,100}|[\u4e00-\u9fff]+/g
const MODEL_PART = /[A-Z]+(?=[A-Z][a-z]|\b)|[A-Z]?[a-z]+|[A-Z]+|[0-9]+/g
const MODEL_STOP = new Set([
  'the', 'and', 'to', 'or', 'for', 'of', 'in', 'is', 'at', 'this', 'an', 'as', 'by', 'with', 'from',
  'else', 'export', 'function', 'const', 'import', 'return', 'type', 'string', 'null', 'true', 'false',
  'let', 'void', 'number', 'async', 'await', 'default', 'task', 'file', 'files', 'implementation',
  'src', 'kun', 'where', 'how', 'find', 'code', 'line', 'lines', 'test'
])

export const MODEL_ALIASES: ReadonlyArray<readonly [string, string]> = [
  ['缓存', 'cache'], ['权限', 'permission'], ['会话', 'session'], ['线程', 'thread'],
  ['任务', 'task'], ['事件', 'event'], ['模型', 'model'], ['搜索', 'search'],
  ['检索', 'retrieval'], ['工具', 'tool'], ['配置', 'config'], ['请求', 'request'],
  ['存储', 'store'], ['记忆', 'memory'], ['调度', 'schedule'], ['重试', 'retry'],
  ['超时', 'timeout'], ['渲染', 'render'], ['测试', 'test'], ['单测', 'test'],
  ['回归', 'regression'], ['组件', 'component'], ['预算', 'budget'], ['索引', 'index'],
  ['取消', 'cancel'], ['审批', 'approval'], ['沙箱', 'sandbox'], ['路径', 'path'],
  ['文件', 'file'], ['日志', 'log'], ['错误', 'error'], ['异常', 'error'],
  ['状态', 'state'], ['上下文', 'context'], ['压缩', 'compact'], ['摘要', 'summary'],
  ['子代理', 'subagent'], ['委派', 'delegation'], ['代理', 'agent'], ['路由', 'route'],
  ['流式', 'stream'], ['解码', 'decoder'], ['编码', 'codec'], ['消息', 'message'],
  ['快照', 'snapshot'], ['恢复', 'resume'], ['重启', 'restart'], ['窗口', 'window'],
  ['菜单', 'menu'], ['面板', 'panel'], ['按钮', 'button'], ['主题', 'theme'],
  ['样式', 'style'], ['图标', 'icon'], ['附件', 'attachment'], ['图片', 'image'],
  ['队列', 'queue'], ['并发', 'concurrent'], ['限流', 'limit'], ['钩子', 'hook'],
  ['插件', 'plugin'], ['扩展', 'extension'], ['技能', 'skill'], ['协议', 'protocol'],
  ['端口', 'port'], ['网络', 'network'], ['连接', 'connect'], ['同步', 'sync'],
  ['写入', 'write'], ['读取', 'read'], ['删除', 'delete'], ['更新', 'update'],
  ['创建', 'create'], ['初始化', 'init'], ['启动', 'start'], ['停止', 'stop'],
  ['构建', 'build'], ['打包', 'bundle'], ['发布', 'release'], ['安装', 'install'],
  ['文档', 'doc'], ['基准', 'benchmark'], ['性能', 'performance'], ['优化', 'optimize'],
  ['排序', 'rank'], ['截断', 'truncate'], ['分页', 'page'], ['符号', 'symbol'],
  ['证据', 'evidence'], ['提示词', 'prompt'], ['模板', 'template'], ['设置', 'settings'],
  ['账号', 'account'], ['登录', 'login'], ['认证', 'auth'], ['密钥', 'secret'],
  ['工作区', 'workspace'], ['目录', 'directory'], ['分支', 'branch'], ['提交', 'commit'],
  ['侧边栏', 'sidebar'], ['对话框', 'dialog'], ['弹窗', 'modal'], ['通知', 'notification'],
  ['剪贴板', 'clipboard'], ['快捷键', 'shortcut'], ['终端', 'terminal'], ['编辑器', 'editor'],
  ['滚动', 'scroll'], ['焦点', 'focus'], ['拖拽', 'drag'], ['上传', 'upload'],
  ['下载', 'download'], ['升级', 'update'], ['校验', 'validate'], ['解析', 'parse'],
  ['过滤', 'filter'], ['合并', 'merge'], ['拆分', 'split'], ['映射', 'map'],
  ['注册', 'register'], ['广播', 'broadcast'], ['订阅', 'subscribe'], ['监听', 'listen'],
  ['队列化', 'queue'], ['锁定', 'lock'], ['释放', 'release'], ['清理', 'cleanup'],
  ['生命周期', 'lifecycle'], ['入口', 'entry'], ['出口', 'exit'], ['边界', 'boundary'],
  ['回退', 'fallback'], ['降级', 'fallback'], ['鉴权', 'auth'], ['隔离', 'isolation']
]

export const EXPLICIT_PATH = /(?<![\w/.-])((?:[\w.-]+\/)+[\w.-]+\.[A-Za-z0-9]{1,8})(?![\w/.-])/g
const BACKTICK = /`([^`\n]{2,120})`/g
export const IDENT = /\b[A-Za-z_$][A-Za-z0-9_$]{3,}\b/g
const DECL_ML = /^(?:export\s+(?:default\s+)?)?(?:declare\s+)?(?:abstract\s+)?(?:async\s+)?(?:function\*?|class|interface|type|const|let|var|enum|namespace|def|fn|func|struct|trait|pub\s+(?:async\s+)?(?:fn|struct|enum|trait))\s+([A-Za-z_$][A-Za-z0-9_$]{2,})/gm
const EXPORT_ML = /^export\s+(?:default\s+)?(?:declare\s+)?(?:abstract\s+)?(?:async\s+)?(?:function\*?|class|interface|type|const|let|var|enum|namespace)\s+([A-Za-z_$][A-Za-z0-9_$]{2,})/gm
const FN_OR_TYPE_DECL = /^\s*(?:export\s+(?:default\s+)?)?(?:declare\s+)?(?:abstract\s+)?(?:async\s+)?(?:function\*?|class|interface|type|enum|namespace|def|fn|func|struct|trait|mod|impl|pub\s+(?:async\s+)?(?:fn|struct|enum|trait))\s+([A-Za-z_$][A-Za-z0-9_$]*)/
const CONST_FN_DECL = /^\s*(?:export\s+)?(?:const|let|var)\s+([A-Za-z_$][A-Za-z0-9_$]*)\s*(?::[^=]+)?=\s*(?:async\s+)?(?:\(|function\b)/
const CONST_VAL_DECL = /^\s*(?:export\s+)?(?:const|let|var)\s+([A-Za-z_$][A-Za-z0-9_$]*)/
const METHOD_DECL = /^\s*(?:public\s+|private\s+|protected\s+|static\s+|override\s+|readonly\s+|async\s+)+[A-Za-z_$][A-Za-z0-9_$]*\s*(?:<[^>]*>)?\s*\(/
const IMPORT_LINE = /^\s*(?:import\b|from\b|export\s+(?:type\s+)?\{|\}\s+from\b|require\(|export\s+\*\s+from\b)/
const COMMENT_LINE = /^\s*(?:\/\/|\/\*|\*|#)/
export const TEST_PATH = /(?:^|\/)(?:__tests__|__mocks__|__snapshots__|__fixtures__|test|tests|spec|specs|e2e|fixtures?|mocks?|bench|benchmarks?)\/|(?:^|[._/-])(?:test|tests|spec|specs|bench|stories|story)(?:[._-]|$)|(?:^|\/)test_/i
export const DOC_PATH = /(?:^|\/)(?:docs?|documentation|changelogs?)\/|\.(?:md|mdx|rst|adoc)$/i
export const DATA_PATH = /\.(?:json|lock|ya?ml|toml|csv|tsv|txt|snap|svg|xml|log|css|scss|html)$/i
export const GEN_PATH = /\.d\.ts$|(?:^|\/)(?:generated|gen|__generated__|dist|build)\//i
export const TEST_INTENT_RE = /\b(?:tests?|specs?|vitest|jest|e2e|unit\s+test|test\s+file|test\s+case)\b/i
export const DOC_INTENT_RE = /\b(?:readme|docs?|markdown|changelog|documentation|guide)\b/i
export const DATA_INTENT_RE = /\b(?:package\.json|tsconfig|json|yaml|yml|toml|manifest|css|scss|html|stylesheet)\b/i
const NESTED_QUANTIFIER = /[+*?}\]]\s*\)\s*[+*?{]/

export const CODE_EXTS = ['.ts', '.tsx', '.js', '.jsx', '.mjs', '.cjs', '.py', '.rs', '.go', '.java', '.kt', '.swift']
const EXT_VARIANTS: Record<string, readonly string[]> = {
  '.js': ['.ts', '.tsx'],
  '.jsx': ['.tsx'],
  '.mjs': ['.mts'],
  '.cjs': ['.cts']
}
const IMPLICIT_EXTS = ['.ts', '.tsx', '.mts', '.cts', '.js', '.jsx', '.mjs', '.cjs']

export type LineRole = 'exp_fn_p' | 'exp_const_p' | 'loc_fn_p' | 'exp_other' | 'decl' | 'method' | 'cmt' | 'imp' | 'body'

export type FastContextAnchor = FastContextShortlistAnchor

export type ObservedLine = {
  readonly line: number
  readonly t300: string
  readonly isCur: boolean
  readonly isFoc: boolean
  readonly callIndex: number
  readonly invLogN: number
  readonly role: LineRole
  readonly lineBranchIff: number
}

export type FileEntry = {
  curGrepCnt: number
  priGrepCnt: number
  curGlobCnt: number
  priGlobCnt: number
  curGrepUntRrMax: number
  curGrepRlognSum: number
  curGrepInvUntMax: number
  curGlobUntRrMax: number
  curGlobInvUntMax: number
  priGlobRrMax: number
  isTop1CurGrep: number
  isNarrowGrep: number
  isNarrowGlob: number
  hitShareMax: number
  callIds: Set<number>
  exactOwner: number
  ownerJacc: number
  adj2Seen: number
  callHasSeen: number
  maxBrCnt: number
  brIffMax: number
  surfCntMax: number
  obsLines: ObservedLine[]
  sourceObs: number
  symDefSc: number
  nameExt: number
  checkScope: string
}

export type WorkspaceIndexStats = {
  readonly filesCount: number
  readonly stemDf: ReadonlyMap<string, number>
  readonly byBase: ReadonlyMap<string, readonly string[]>
  readonly knownFiles: ReadonlySet<string>
}

const workspaceIndexStatsCache = new WeakMap<readonly string[], WorkspaceIndexStats>()

export function compareAscii(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0
}

function modelForms(word: string): string[] {
  const first = word.charCodeAt(0)
  if (first >= 0x4e00 && first <= 0x9fff) {
    const out: string[] = []
    for (let i = 0; i + 1 < word.length; i += 1) {
      out.push(word.slice(i, i + 2))
    }
    return out
  }
  const out: string[] = []
  const seen = new Set<string>()
  const add = (value: string) => {
    if (!seen.has(value)) {
      seen.add(value)
      out.push(value)
    }
  }
  add(word.toLowerCase().replace(/[_$]/g, ''))
  for (const match of word.matchAll(MODEL_PART)) {
    add(match[0].toLowerCase())
  }
  return out
}

export function modelTokens(text: string): string[] {
  const out: string[] = []
  for (const match of text.matchAll(MODEL_WORD)) {
    for (const form of modelForms(match[0])) {
      if (form.length > 1 && !MODEL_STOP.has(form)) out.push(form)
    }
  }
  return out
}

export function modelQueryTokens(text: string): Set<string> {
  const out = new Set(modelTokens(text))
  for (const [term, alias] of MODEL_ALIASES) {
    if (text.includes(term)) out.add(alias)
  }
  return out
}

export function addStrongSymbols(text: string, out: Set<string>): void {
  for (const match of text.matchAll(IDENT)) {
    const sym = match[0]
    const first = sym[0]!
    const rest = sym.slice(1)
    if (sym.includes('_') || /[A-Z]/.test(rest) || (first >= 'A' && first <= 'Z' && /[a-z]/.test(rest))) {
      out.add(sym)
    }
  }
  for (const match of text.matchAll(BACKTICK)) {
    const span = match[1]
    if (!span) continue
    for (const inner of span.matchAll(IDENT)) {
      out.add(inner[0])
    }
  }
}

export function stemTokensOf(path: string, cache?: Map<string, Set<string>>): Set<string> {
  const cached = cache?.get(path)
  if (cached) return cached
  const slash = path.lastIndexOf('/')
  const base = slash === -1 ? path : path.slice(slash + 1)
  const dot = base.lastIndexOf('.')
  const stem = dot > 0 ? base.slice(0, dot) : base
  const result = new Set(modelTokens(stem))
  cache?.set(path, result)
  return result
}

export function buildIndexStats(files: readonly string[]): WorkspaceIndexStats {
  const stemDf = new Map<string, number>()
  const byBase = new Map<string, string[]>()
  const knownFiles = new Set<string>()
  for (const rawPath of files) {
    const path = normalizeToolPath(rawPath)
    if (!path || knownFiles.has(path)) continue
    knownFiles.add(path)
    const slash = path.lastIndexOf('/')
    const base = slash === -1 ? path : path.slice(slash + 1)
    let bucket = byBase.get(base)
    if (!bucket) {
      bucket = []
      byBase.set(base, bucket)
    }
    bucket.push(path)
    for (const tok of stemTokensOf(path)) {
      stemDf.set(tok, (stemDf.get(tok) ?? 0) + 1)
    }
  }
  return { filesCount: knownFiles.size, stemDf, byBase, knownFiles }
}

export function getWorkspaceIndexStats(files: readonly string[]): WorkspaceIndexStats {
  let stats = workspaceIndexStatsCache.get(files)
  if (!stats) {
    stats = buildIndexStats(files)
    workspaceIndexStatsCache.set(files, stats)
  }
  return stats
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

function safeRegExp(source: string, flags: string): RegExp | null {
  if (!source || source.length > MAX_PATTERN_LENGTH || NESTED_QUANTIFIER.test(source)) return null
  try {
    return new RegExp(source, flags)
  } catch {
    return new RegExp(escapeRegExp(source), flags)
  }
}

export function compilePatternAndBranches(
  pattern: string,
  literal: boolean
): { full: RegExp | null; fullGlobal: RegExp | null; branches: Array<{ text: string; rx: RegExp }> } {
  if (!pattern || pattern.length > MAX_PATTERN_LENGTH) {
    return { full: null, fullGlobal: null, branches: [] }
  }
  if (literal) {
    const escaped = escapeRegExp(pattern)
    return {
      full: new RegExp(escaped, 'i'),
      fullGlobal: new RegExp(escaped, 'gi'),
      branches: []
    }
  }
  const full = safeRegExp(pattern, 'i')
  const fullGlobal = safeRegExp(pattern, 'gi')
  const branches: Array<{ text: string; rx: RegExp }> = []
  if (pattern.includes('|') && !NESTED_QUANTIFIER.test(pattern)) {
    let stripped = pattern.trim()
    for (const prefix of ['\\b(?:', '(?:', '\\b(', '(']) {
      if (stripped.startsWith(prefix) && stripped.endsWith(')')) {
        stripped = stripped.slice(prefix.length, -1)
        break
      }
    }
    if (stripped.endsWith('\\b')) stripped = stripped.slice(0, -2)
    const parts = stripped
      .split('|')
      .map((part) => part.trim().replace(/^\^+|\$+$/g, ''))
      .filter((part) => part.length >= 2 && part.length <= 80)
    if (parts.length >= 2) {
      for (const part of parts.slice(0, MAX_BRANCHES)) {
        const compiled = safeRegExp(part, 'i')
        if (compiled) branches.push({ text: part.toLowerCase(), rx: compiled })
      }
    }
  }
  return { full, fullGlobal, branches }
}

export function classifyLine(text: string, patternRx: RegExp | null): LineRole {
  if (IMPORT_LINE.test(text)) return 'imp'
  if (COMMENT_LINE.test(text)) return 'cmt'
  const exported = text.trimStart().startsWith('export ')
  const fnMatch = FN_OR_TYPE_DECL.exec(text) ?? CONST_FN_DECL.exec(text)
  if (fnMatch) {
    const name = fnMatch[1] ?? ''
    if (patternRx && name && patternRx.test(name)) return exported ? 'exp_fn_p' : 'loc_fn_p'
    return exported ? 'exp_other' : 'decl'
  }
  const constMatch = CONST_VAL_DECL.exec(text)
  if (constMatch && exported) {
    const name = constMatch[1] ?? ''
    return patternRx && name && patternRx.test(name) ? 'exp_const_p' : 'exp_other'
  }
  if (METHOD_DECL.test(text)) return 'method'
  return 'body'
}

function summarizeRuntimePrefix(text: string, maxAnchorChars: number): FastContextFileBodySummary {
  const lines = text.split('\n')
  const exps: string[] = []
  for (const match of text.matchAll(EXPORT_ML)) {
    if (match[1]) exps.push(match[1])
    if (exps.length >= 60) break
  }
  const decls: string[] = []
  for (const match of text.matchAll(DECL_ML)) {
    if (match[1]) decls.push(match[1])
    if (decls.length >= 80) break
  }
  const declSyms = new Set(decls)
  const expToks = new Set<string>()
  for (const sym of exps.length > 0 ? exps : decls.slice(0, 60)) {
    for (const tok of modelTokens(sym)) expToks.add(tok)
  }
  const headToks = new Set(modelTokens(lines.slice(0, 80).join('\n').slice(0, 12_000)))
  const tf = new Map<string, number>()
  let dl = 0
  let firstNonEmpty: { line: number; text: string } | null = null
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i] ?? ''
    if (!firstNonEmpty) {
      const trimmed = line.trim()
      if (trimmed.length > 0) {
        firstNonEmpty = { line: i + 1, text: trimmed.slice(0, maxAnchorChars) }
      }
    }
    if (dl >= FAST_CONTEXT_RT_MAX_BODY_TOKENS) continue
    const btoks = modelTokens(line.slice(0, 1000))
    if (btoks.length === 0) continue
    const take = Math.min(btoks.length, FAST_CONTEXT_RT_MAX_BODY_TOKENS - dl)
    for (let k = 0; k < take; k += 1) {
      const tok = btoks[k]!
      tf.set(tok, (tf.get(tok) ?? 0) + 1)
    }
    dl += take
  }
  return { prefixLines: lines.length, expToks, declSyms, headToks, dl, tf, firstNonEmpty }
}

async function loadFileBodyPrefix(
  root: string,
  path: string,
  context: ToolHostContext,
  bounds: EffectiveFastContextSearchBounds
): Promise<Buffer | null> {
  try {
    if (context.abortSignal.aborted) return null
    const target = await resolveWorkspacePath(resolve(root, path), context)
    const [physicalRoot, physicalPath] = await Promise.all([realpath(root), realpath(target.absolutePath)])
    const normalizedPhysical = normalizeToolPath(relative(physicalRoot, physicalPath))
    if (!isPathInsideOrEqual(physicalRoot, physicalPath) || isFastContextExcludedPath(normalizedPhysical, bounds)) return null
    // Reject symlink aliases for supplemental reads; they are not required for recall.
    if (physicalPath !== resolve(physicalRoot, path)) return null
    const handle = await open(physicalPath, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0))
    try {
      const file = await handle.stat()
      if (!file.isFile() || file.size === 0 || file.size > MAX_FILE_BYTES || context.abortSignal.aborted) return null
      if (await realpath(target.absolutePath) !== physicalPath) return null
      const length = Math.min(file.size, FAST_CONTEXT_RT_MAX_BODY_BYTES)
      const bytes = Buffer.alloc(length)
      const { bytesRead } = await handle.read(bytes, 0, length, 0)
      if (bytesRead !== length || isBinaryBuffer(bytes)) return null
      return bytes
    } finally {
      await handle.close()
    }
  } catch {
    // Stale index entries, unreadable files, and permission mismatches contribute no evidence.
    return null
  }
}

export async function readFileBodySummary(
  root: string,
  path: string,
  checkScope: string,
  context: ToolHostContext,
  bounds: EffectiveFastContextSearchBounds,
  cache: Map<string, Promise<FastContextFileBodySummary | null>> | undefined,
  readScopeKey: string
): Promise<FastContextFileBodySummary | null> {
  if (!path || path.includes('\0') || path.startsWith('/') || path.split('/').includes('..')) return null
  if (!isPathInsideOrEqual(resolve(root, checkScope), resolve(root, path))) return null
  if (isFastContextDiscoveryExcluded(path, checkScope, bounds)) return null
  // A run may span edits and permission changes. Only reuse tokenization,
  // never the decision to allow a path, a failed read, or an older prefix.
  const bytes = await loadFileBodyPrefix(root, path, context, bounds)
  if (!bytes || context.abortSignal.aborted) return null
  const maxChars = Math.max(300, bounds.maxTextCharacters)
  if (!cache) return summarizeRuntimePrefix(bytes.toString('utf8'), maxChars)
  const key = contentDigest(JSON.stringify([
    retrievalScope(context, root), readScopeKey, path, maxChars, contentDigest(bytes)
  ]))
  const cached = cache.get(key)
  if (cached) {
    cache.delete(key)
    cache.set(key, cached)
    return cached
  }
  const summary = summarizeRuntimePrefix(bytes.toString('utf8'), maxChars)
  if (cache.size >= MAX_BODY_CACHE_ENTRIES) cache.delete(cache.keys().next().value!)
  cache.set(key, Promise.resolve(summary))
  return summary
}

export async function mapWithConcurrency<T, R>(
  items: readonly T[],
  limit: number,
  signal: AbortSignal,
  worker: (item: T) => Promise<R>,
  fallback: R
): Promise<R[]> {
  const results = new Array<R>(items.length).fill(fallback)
  let next = 0
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (!signal.aborted) {
      const current = next
      next += 1
      if (current >= items.length) break
      results[current] = await worker(items[current]!)
    }
  })
  await Promise.all(workers)
  return results
}

export function isExplicitFileHint(hint: string): boolean {
  if (!hint || hint.includes('\0') || hint.startsWith('/') || hint.split('/').includes('..')) return false
  const base = basename(hint)
  const dot = base.lastIndexOf('.')
  return dot > 0 && dot < base.length - 1
}

export function resolveRel(basePath: string, spec: string, knownFiles: ReadonlySet<string>): string | null {
  const dir = posix.dirname(basePath)
  const dest = posix.normalize(dir === '.' ? spec : `${dir}/${spec}`)
  if (dest.startsWith('../') || dest.startsWith('/') || dest === '.' || dest === '..') return null
  if (knownFiles.has(dest)) return dest
  const ext = posix.extname(dest)
  if (ext) {
    const stem = dest.slice(0, -ext.length)
    const variants = EXT_VARIANTS[ext]
    if (!variants) return null
    for (const variant of variants) {
      if (knownFiles.has(stem + variant)) return stem + variant
    }
    return null
  }
  for (const base of [dest, `${dest}/index`]) {
    for (const candidateExt of IMPLICIT_EXTS) {
      if (knownFiles.has(base + candidateExt)) return base + candidateExt
    }
  }
  return null
}

export function implTestPeers(path: string): string[] {
  if (path.includes('.test.')) return [path.replace('.test.', '.')]
  if (path.includes('.spec.')) return [path.replace('.spec.', '.')]
  const slash = path.lastIndexOf('/')
  const base = slash === -1 ? path : path.slice(slash + 1)
  const dot = path.lastIndexOf('.')
  if (base.includes('.') && dot > slash) {
    const stem = path.slice(0, dot)
    const ext = path.slice(dot + 1)
    return [`${stem}.test.${ext}`, `${stem}.spec.${ext}`]
  }
  return []
}

export function lcpSegments(left: string, right: string): number {
  const a = left.split('/')
  const b = right.split('/')
  const limit = Math.min(a.length - 1, b.length - 1)
  let shared = 0
  while (shared < limit && a[shared] === b[shared]) shared += 1
  return shared
}

export function ownerOverlap(active: readonly number[], candidate: readonly number[]): { exact: number; jacc: number } {
  const aSet = new Set(active)
  const bSet = new Set(candidate)
  if (aSet.size === 0 || bSet.size === 0) return { exact: 1, jacc: 1 }
  let inter = 0
  for (const value of aSet) {
    if (bSet.has(value)) inter += 1
  }
  const union = aSet.size + bSet.size - inter
  return {
    exact: inter === aSet.size && inter === bSet.size ? 1 : 0,
    jacc: union > 0 ? inter / union : 0
  }
}

/** Evaluate a standardized linear ranking head exported by fast-context-two-stage-replay.py. */
export function scoreLinearModel(model: FastContextLinearModel, features: readonly number[]): number {
  const { w, mu, sd } = model
  let sum = 0
  for (let i = 0; i < w.length; i += 1) {
    sum += (((features[i] ?? 0) - mu[i]!) / sd[i]!) * w[i]!
  }
  return sum
}

function lineClusterWeight(roles: ReadonlySet<LineRole>, callCount: number): number {
  if (roles.size === 1 && roles.has('imp')) return callCount * 0.12
  if (roles.has('exp_fn_p') || roles.has('exp_const_p')) return callCount * 1.8
  if (roles.has('loc_fn_p') || roles.has('exp_other') || roles.has('method')) return callCount * 1.3
  return callCount
}

export function selectBestGrepAnchor(
  path: string,
  obsLines: readonly ObservedLine[],
  qToks: ReadonlySet<string>,
  allPatToks: ReadonlySet<string>,
  obsIdf: (term: string) => number,
  obsQIdfTot: number,
  obsPIdfTot: number,
  maxTextCharacters: number
): FastContextAnchor | null {
  type GroupedLine = {
    readonly line: number
    readonly txt: string
    isCur: number
    isFoc: number
    calls: Set<number>
    invLogN: number
    roles: Set<LineRole>
    lbi: number
  }
  const byLine = new Map<number, GroupedLine>()
  for (const item of obsLines) {
    const existing = byLine.get(item.line)
    if (!existing) {
      byLine.set(item.line, {
        line: item.line,
        txt: item.t300,
        isCur: item.isCur ? 1 : 0,
        isFoc: item.isFoc ? 1 : 0,
        calls: new Set([item.callIndex]),
        invLogN: item.invLogN,
        roles: new Set([item.role]),
        lbi: item.lineBranchIff
      })
    } else {
      if (item.isCur) existing.isCur = 1
      if (item.isFoc) existing.isFoc = 1
      existing.calls.add(item.callIndex)
      if (item.invLogN > existing.invLogN) existing.invLogN = item.invLogN
      existing.roles.add(item.role)
      if (item.lineBranchIff > existing.lbi) existing.lbi = item.lineBranchIff
    }
  }
  const sorted = [...byLine.values()]
    .sort((left, right) => left.line - right.line)
    .slice(0, MAX_LINES_PER_FILE)
  if (sorted.length === 0) return null
  let chosen = sorted[0]!
  if (sorted.length >= 2) {
    const m = sorted.length
    const weights = sorted.map((rec) => lineClusterWeight(rec.roles, rec.calls.size))
    const cov80 = new Array<number>(m).fill(0)
    const cov140 = new Array<number>(m).fill(0)
    let maxCov80 = 1e-6
    let maxCov140 = 1e-6
    for (let j = 0; j < m; j += 1) {
      let s80 = 0
      let s140 = 0
      const lineJ = sorted[j]!.line
      for (let k = 0; k < m; k += 1) {
        const dist = Math.abs(sorted[k]!.line - lineJ)
        const wt = weights[k]!
        s80 += wt * Math.exp(-dist / 80)
        s140 += wt * Math.exp(-dist / 140)
      }
      cov80[j] = s80
      cov140[j] = s140
      if (s80 > maxCov80) maxCov80 = s80
      if (s140 > maxCov140) maxCov140 = s140
    }
    const firstNonImport = sorted.find((rec) => !(rec.roles.size === 1 && rec.roles.has('imp')))?.line ?? sorted[0]!.line
    let bestScore = -Infinity
    for (let j = 0; j < m; j += 1) {
      const rec = sorted[j]!
      const n = rec.line
      const roles = rec.roles
      const lineToks = new Set(modelTokens(rec.txt))
      let qSum = 0
      let pSum = 0
      for (const tok of lineToks) {
        if (qToks.has(tok)) qSum += obsIdf(tok)
        if (allPatToks.has(tok)) pSum += obsIdf(tok)
      }
      const qf = qSum / obsQIdfTot
      const pf = pSum / obsPIdfTot
      const rp = j / Math.max(1, m - 1)
      const score = scoreLinearModel(FAST_CONTEXT_SHORTLIST_WEIGHTS.lineModel, [
        roles.size === 1 && roles.has('imp') ? 1 : 0,
        roles.size === 1 && roles.has('cmt') ? 1 : 0,
        roles.has('exp_fn_p') ? 1 : 0,
        roles.has('exp_const_p') ? 1 : 0,
        roles.has('loc_fn_p') ? 1 : 0,
        roles.has('method') ? 1 : 0,
        n === firstNonImport ? 1 : 0,
        rp,
        1 - Math.abs(rp - 0.55) * 2,
        cov80[j]! / maxCov80,
        cov140[j]! / maxCov140,
        Math.min(1.5, rec.lbi / 3),
        rec.calls.size >= 2 ? 1 : 0,
        rec.isCur,
        rec.isFoc,
        rec.invLogN,
        Math.min(1.5, qf * 2),
        Math.min(1.5, pf * 2),
        n <= 30 ? 1 : 0,
        n >= 31 && n <= 120 ? 1 : 0,
        n >= 121 && n <= 240 ? 1 : 0,
        n <= 150 ? 1 : 0,
        Math.log1p(n) / 7.5
      ])
      if (score > bestScore) {
        bestScore = score
        chosen = rec
      }
    }
  }
  const text = chosen.txt.trim().slice(0, maxTextCharacters)
  if (!text) return null
  return {
    relative_path: path,
    line: chosen.line,
    text,
    source: chosen.isFoc > 0.5 ? 'grep' : 'related_line'
  }
}

