import type { Dirent, Stats } from 'node:fs'
import { readFile, readdir, realpath, stat } from 'node:fs/promises'
import { basename, extname, join, relative } from 'node:path'
import { contentDigest, retrievalScope } from './local-retrieval-cache.js'
import { isPathInsideOrEqual, sameFilesystemPath } from './workspace-path.js'
import type { LocalTool } from './local-tool-host.js'
import {
  isBinaryBuffer,
  normalizeBoolean,
  normalizePositiveInteger,
  normalizeToolPath,
  resolveWorkspacePath,
  spawnCapture,
  withToolBoundary
} from './builtin-tool-utils.js'
import {
  IMPORTANT_FILE_NAMES,
  clamp,
  countBy,
  firstDirectory,
  languageForPath,
  repoMapSuggestions,
  tokenize,
  topEntries
} from './builtin-repo-map-utils.js'

const DEFAULT_REPO_MAP_MAX_FILES = 20
const DEFAULT_REPO_MAP_MAX_SYMBOLS = 12
const DEFAULT_REPO_MAP_SCAN_LIMIT = 2500
const REPO_MAP_CACHE_TTL_MS = 30_000
const REPO_MAP_CACHE_MAX_ENTRIES = 8
const MAX_INDEX_WEIGHT = 32 * 1024 * 1024
const MAX_SYMBOL_BYTES = 512 * 1024
const MAX_GIT_RECENT_FILES = 250
const INDEX_CONCURRENCY = 12

const SKIP_DIRS = new Set([
  '.git',
  '.hg',
  '.svn',
  'node_modules',
  '.next',
  '.nuxt',
  '.turbo',
  '.cache',
  '.codex',
  'dist',
  'out',
  'build',
  'coverage',
  'target',
  '.venv',
  'venv',
  '__pycache__',
  '.pytest_cache'
])

const SOURCE_EXTENSIONS = new Set([
  '.ts', '.tsx', '.js', '.jsx', '.mjs', '.cjs',
  '.py', '.rs', '.go', '.java', '.kt', '.kts',
  '.cs', '.cpp', '.cc', '.cxx', '.c', '.h', '.hpp',
  '.swift', '.rb', '.php', '.vue', '.svelte',
  '.json', '.toml', '.yaml', '.yml', '.md', '.mdx'
])


type RepoMapSymbol = {
  name: string
  kind: string
  line: number
}

type RepoMapFile = {
  path: string
  relativePath: string
  language: string
  size: number
  symbols: RepoMapSymbol[]
  imports: string[]
  digest: string
  frequencies: Map<string, number>
  tokenCount: number
  weight: number
}

type RepoMapIndex = {
  reusedFiles: number
  scanBackend: 'git' | 'filesystem'
  scannedAt: number
  files: RepoMapFile[]
  scannedFiles: number
  skippedDirectories: string[]
  truncated: boolean
  recentFiles: Map<string, number>
}

type RepoMapCacheEntry = {
  files: Map<string, RepoMapFile>
  weight: number
  expiresAt: number
  scannedFiles: number
  truncated: boolean
  gitHead?: string
}

const repoMapCache = new Map<string, RepoMapCacheEntry>()

function pruneRepoMapCache(now: number): void {
  for (const [key, entry] of repoMapCache) {
    if (entry.expiresAt <= now) repoMapCache.delete(key)
  }
  let weight = 0
  for (const entry of repoMapCache.values()) weight += entry.weight
  for (const [key, entry] of repoMapCache) {
    if (repoMapCache.size <= REPO_MAP_CACHE_MAX_ENTRIES && weight <= MAX_INDEX_WEIGHT) break
    repoMapCache.delete(key)
    weight -= entry.weight
  }
}

export function createRepoMapLocalTool(): LocalTool {
  return {
    name: 'repo_map',
    description:
      'Build a compact, ranked map of the local codebase before reading files. ' +
      'Uses path/symbol/import extraction, git recency, and BM25-like scoring with a scan budget. ' +
      'Prefer this before broad grep/read passes when you need to understand an unfamiliar repository.',
    inputSchema: {
      type: 'object',
      properties: {
        query: {
          type: 'string',
          description: 'Optional task/search intent used to rank files and symbols.'
        },
        path: {
          type: 'string',
          description: 'Workspace-relative directory or file to map. Defaults to the workspace root.'
        },
        maxFiles: {
          type: 'number',
          description: 'Maximum ranked files to return. Defaults to 20.'
        },
        maxSymbolsPerFile: {
          type: 'number',
          description: 'Maximum symbols returned per file. Defaults to 12.'
        },
        maxScanFiles: {
          type: 'number',
          description: 'Maximum source/config files scanned before truncating. Defaults to 2500.'
        },
        refresh: {
          type: 'boolean',
          description: 'Bypass the short-lived in-process cache.'
        }
      },
      additionalProperties: false
    },
    policy: 'auto',
    toolKind: 'tool_call',
    sideEffect: 'read-only',
    execute: async (args, context) => withToolBoundary(async () => {
      const rawPath = typeof args.path === 'string' && args.path.trim() ? args.path.trim() : '.'
      const query = typeof args.query === 'string' ? args.query.trim() : ''
      const maxFiles = clamp(normalizePositiveInteger(args.maxFiles, DEFAULT_REPO_MAP_MAX_FILES), 1, 80)
      const maxSymbolsPerFile = clamp(normalizePositiveInteger(args.maxSymbolsPerFile, DEFAULT_REPO_MAP_MAX_SYMBOLS), 0, 50)
      const maxScanFiles = clamp(normalizePositiveInteger(args.maxScanFiles, DEFAULT_REPO_MAP_SCAN_LIMIT), 100, 20_000)
      const refresh = normalizeBoolean(args.refresh)
      const { workspaceRoot, absolutePath, relativePath } = await resolveWorkspacePath(rawPath, context)
      const cacheKey = `${retrievalScope(context, workspaceRoot)}\0${absolutePath}`
      pruneRepoMapCache(Date.now())
      const cached = refresh ? undefined : repoMapCache.get(cacheKey)
      // HEAD cannot see dirty edits, untracked files or changes to ignore rules.
      // Discover and authorize the current candidates even on a warm query.
      const [gitHead, index] = await Promise.all([
        gitHeadForWorkspace(workspaceRoot),
        buildRepoMapIndex({ workspaceRoot, target: absolutePath, maxScanFiles, signal: context.abortSignal }, cached?.files)
      ])
      if (context.abortSignal.aborted) throw new Error('repo_map aborted')
      const cacheHit = Boolean(cached && cached.gitHead === gitHead && cached.truncated === index.truncated &&
        cached.scannedFiles === index.scannedFiles && cached.files.size === index.files.length &&
        index.reusedFiles === index.files.length)
      const files = new Map<string, RepoMapFile>()
      let weight = 0
      for (const file of index.files) {
        if (weight + file.weight > MAX_INDEX_WEIGHT) continue
        files.set(file.path, file)
        weight += file.weight
      }
      repoMapCache.delete(cacheKey)
      repoMapCache.set(cacheKey, {
        files, weight, gitHead, scannedFiles: index.scannedFiles, truncated: index.truncated,
        expiresAt: Date.now() + REPO_MAP_CACHE_TTL_MS
      })
      pruneRepoMapCache(Date.now())

      const ranked = rankRepoMapFiles(index.files, query, index.recentFiles)
        .slice(0, maxFiles)
        .map((entry) => formatRepoMapFile(entry.file, entry.score, entry.reasons, maxSymbolsPerFile, query))

      return {
        output: {
          workspaceRoot,
          path: absolutePath,
          relative_path: relativePath,
          query,
          cache: {
            hit: cacheHit,
            reusedFiles: index.reusedFiles,
            ttlMs: REPO_MAP_CACHE_TTL_MS,
            scannedAt: new Date(index.scannedAt).toISOString(),
            gitHead: gitHead ?? null
          },
          totals: {
            scanBackend: index.scanBackend,
            scannedFiles: index.scannedFiles,
            indexedFiles: index.files.length,
            truncated: index.truncated
          },
          languages: topEntries(countBy(index.files, (file) => file.language), 12),
          importantDirectories: topEntries(countBy(index.files, (file) => firstDirectory(file.relativePath)), 12),
          entrypoints: entrypoints(index.files).slice(0, 20),
          files: ranked,
          skippedDirectories: index.skippedDirectories.slice(0, 30),
          suggestions: repoMapSuggestions(query, ranked.length, index.truncated)
        }
      }
    })
  }
}

type BuildRepoMapIndexInput = {
  workspaceRoot: string
  target: string
  maxScanFiles: number
  signal?: AbortSignal
}

async function buildRepoMapIndex(
  input: BuildRepoMapIndexInput,
  cached?: Map<string, RepoMapFile>
): Promise<RepoMapIndex> {
  const startedAt = Date.now()
  const targetStat = await stat(input.target)
  const gitDiscovery = targetStat.isDirectory()
    ? await discoverGitFiles(input)
    : null
  const discovery = gitDiscovery ?? await discoverFilesystemFiles(input, targetStat)
  const filePaths = discovery.filePaths
  const skippedDirectories = discovery.skippedDirectories
  const truncated = discovery.truncated
  const scanBackend = gitDiscovery ? 'git' : 'filesystem'
  const [{ files, reusedFiles }, recentFiles] = await Promise.all([
    indexRepoFiles(input, filePaths, cached),
    gitRecentFiles(input.workspaceRoot, input.signal)
  ])
  return {
    reusedFiles,
    scanBackend,
    scannedAt: startedAt,
    files,
    scannedFiles: filePaths.length,
    skippedDirectories,
    truncated,
    recentFiles
  }
}

type RepoFileDiscovery = {
  filePaths: string[]
  skippedDirectories: string[]
  truncated: boolean
}

async function discoverGitFiles(input: BuildRepoMapIndexInput): Promise<RepoFileDiscovery | null> {
  const targetRelative = normalizeToolPath(relative(input.workspaceRoot, input.target) || '.')
  try {
    const result = await spawnCapture(
      'git',
      ['--literal-pathspecs', 'ls-files', '--cached', '--others', '--exclude-standard', '-z', '--', targetRelative],
      { cwd: input.workspaceRoot, signal: input.signal }
    )
    if (result.exitCode !== 0) return null
    const filePaths: string[] = []
    let truncated = result.outputTruncated === true
    const paths = result.stdout.split('\0')
    if (truncated) paths.pop() // Last record may be partial.
    for (const rawPath of paths) {
      const relativePath = normalizeToolPath(rawPath)
      if (!relativePath || shouldSkipRelativePath(relativePath)) continue
      const absolutePath = join(input.workspaceRoot, relativePath)
      if (!isPathInsideOrEqual(input.target, absolutePath) || !shouldIndexFile(absolutePath)) continue
      if (filePaths.length >= input.maxScanFiles) {
        truncated = true
        break
      }
      filePaths.push(absolutePath)
    }
    return {
      filePaths,
      skippedDirectories: ['gitignored and nested repositories'],
      truncated
    }
  } catch {
    return null
  }
}

async function discoverFilesystemFiles(
  input: BuildRepoMapIndexInput,
  targetStat: Stats
): Promise<RepoFileDiscovery> {
  const filePaths: string[] = []
  const skippedDirectories: string[] = []
  const queue = targetStat.isDirectory() ? [input.target] : []
  let queueIndex = 0
  let truncated = false
  if (targetStat.isFile() && shouldIndexFile(input.target)) {
    filePaths.push(input.target)
  }
  while (queueIndex < queue.length) {
    if (input.signal?.aborted) throw new Error('repo_map aborted')
    const current = queue[queueIndex]
    queueIndex += 1
    if (!current) break
    let entries: Dirent<string>[]
    try {
      entries = await readdir(current, { withFileTypes: true })
    } catch {
      continue
    }
    if (current !== input.target && entries.some((entry) => entry.isDirectory() && entry.name === '.git')) {
      skippedDirectories.push(normalizeToolPath(relative(input.workspaceRoot, current)))
      continue
    }
    entries.sort((a, b) => a.name.localeCompare(b.name))
    for (const entry of entries) {
      if (input.signal?.aborted) throw new Error('repo_map aborted')
      const next = join(current, entry.name)
      if (entry.isDirectory()) {
        if (SKIP_DIRS.has(entry.name)) {
          skippedDirectories.push(normalizeToolPath(relative(input.workspaceRoot, next) || entry.name))
          continue
        }
        queue.push(next)
        continue
      }
      if (!entry.isFile() || !shouldIndexFile(next)) continue
      if (filePaths.length >= input.maxScanFiles) {
        truncated = true
        queueIndex = queue.length
        break
      }
      filePaths.push(next)
    }
  }
  return {
    filePaths,
    skippedDirectories,
    truncated
  }
}

function shouldSkipRelativePath(relativePath: string): boolean {
  return normalizeToolPath(relativePath)
    .split('/')
    .some((segment) => SKIP_DIRS.has(segment))
}

async function indexRepoFiles(
  input: BuildRepoMapIndexInput,
  filePaths: string[],
  cached?: Map<string, RepoMapFile>
): Promise<{ files: RepoMapFile[]; reusedFiles: number }> {
  const files: RepoMapFile[] = []
  let reusedFiles = 0
  const physicalTarget = await realpath(input.target)
  for (let start = 0; start < filePaths.length; start += INDEX_CONCURRENCY) {
    if (input.signal?.aborted) throw new Error('repo_map aborted')
    const indexed = await Promise.all(
      filePaths.slice(start, start + INDEX_CONCURRENCY).map((filePath) => {
        const expected = join(physicalTarget, relative(input.target, filePath))
        return indexFile(input.workspaceRoot, filePath, expected, cached?.get(filePath))
      })
    )
    for (const file of indexed) {
      if (!file) continue
      if (cached?.get(file.path) === file) reusedFiles++
      files.push(file)
    }
  }
  return { files, reusedFiles }
}

async function indexFile(
  workspaceRoot: string, filePath: string, expected: string, cached?: RepoMapFile
): Promise<RepoMapFile | null> {
  let size: number
  let text = ''
  let digest = ''
  try {
    // git ls-files also lists deleted files and symlinks (including tracked
    // children of a directory that was replaced by a symlink).
    const physical = await realpath(filePath)
    if (!sameFilesystemPath(physical, expected)) return null
    const fileStat = await stat(physical)
    if (!fileStat.isFile() || fileStat.size > 5 * 1024 * 1024) return null
    size = fileStat.size
    if (size <= MAX_SYMBOL_BYTES) {
      const buffer = await readFile(physical)
      if (buffer.length !== size || isBinaryBuffer(buffer)) return null
      digest = contentDigest(buffer)
      if (cached?.digest === digest) return cached
      text = buffer.toString('utf8')
    } else if (cached?.size === size) {
      // Above the parsing limit only path, language and size are indexed.
      return cached
    }
  } catch {
    return null
  }
  const relativePath = normalizeToolPath(relative(workspaceRoot, filePath) || basename(filePath))
  const symbols = text ? extractSymbols(relativePath, text) : []
  const imports = text ? extractImports(text) : []
  const language = languageForPath(filePath)
  const tokens = tokenize(`${relativePath} ${language} ${symbols.map((symbol) => symbol.name).join(' ')} ${imports.join(' ')}`)
  const frequencies = countBy(tokens, (token) => token)
  // Budget for object overhead, token strings and any source backing store
  // retained by substring matches. Oversize files are still ranked live.
  const weight = 512 + 4 * filePath.length + 96 * symbols.length + 64 * imports.length +
    80 * frequencies.size + (digest ? 2 * size : 0) + tokens.reduce((n, token) => n + 2 * token.length, 0)
  return {
    path: filePath, relativePath, language, size, symbols, imports, digest,
    frequencies, tokenCount: tokens.length, weight
  }
}

function shouldIndexFile(filePath: string): boolean {
  const name = basename(filePath)
  return IMPORTANT_FILE_NAMES.has(name) || SOURCE_EXTENSIONS.has(extname(filePath).toLowerCase())
}

function extractSymbols(relativePath: string, text: string): RepoMapSymbol[] {
  const ext = extname(relativePath).toLowerCase()
  const out: RepoMapSymbol[] = []
  const lines = text.replace(/\r\n/g, '\n').split('\n')
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index] ?? ''
    const symbol = symbolFromLine(ext, line)
    if (!symbol) continue
    out.push({ ...symbol, line: index + 1 })
    if (out.length >= 120) break
  }
  return out
}

function symbolFromLine(ext: string, line: string): Omit<RepoMapSymbol, 'line'> | null {
  const trimmed = line.trim()
  if (!trimmed || trimmed.startsWith('//') || trimmed.startsWith('*') || trimmed.startsWith('#')) return null
  const patterns: Array<[RegExp, string]> = [
    [/^(?:export\s+)?(?:default\s+)?(?:async\s+)?function\s+([A-Za-z_$][\w$]*)/, 'function'],
    [/^(?:export\s+)?(?:abstract\s+)?class\s+([A-Za-z_$][\w$]*)/, 'class'],
    [/^(?:export\s+)?interface\s+([A-Za-z_$][\w$]*)/, 'interface'],
    [/^(?:export\s+)?type\s+([A-Za-z_$][\w$]*)/, 'type'],
    [/^(?:export\s+)?enum\s+([A-Za-z_$][\w$]*)/, 'enum'],
    [/^(?:export\s+)?const\s+([A-Za-z_$][\w$]*)\s*=\s*(?:async\s*)?(?:\([^)]*\)|[A-Za-z_$][\w$]*)\s*=>/, 'function'],
    [/^(?:async\s+)?def\s+([A-Za-z_]\w*)\s*\(/, 'function'],
    [/^class\s+([A-Za-z_]\w*)/, 'class'],
    [/^(?:pub\s+)?(?:async\s+)?fn\s+([A-Za-z_]\w*)/, 'function'],
    [/^(?:pub\s+)?(?:struct|enum|trait)\s+([A-Za-z_]\w*)/, 'type'],
    [/^func\s+(?:\([^)]+\)\s*)?([A-Za-z_]\w*)\s*\(/, 'function'],
    [/^type\s+([A-Za-z_]\w*)\s+/, 'type'],
    [/^(?:public\s+|private\s+|protected\s+|static\s+|final\s+|abstract\s+)*class\s+([A-Za-z_]\w*)/, 'class'],
    [/^(?:public\s+|private\s+|protected\s+|static\s+|final\s+|abstract\s+)*(?:interface|enum)\s+([A-Za-z_]\w*)/, 'type']
  ]
  for (const [pattern, kind] of patterns) {
    const match = trimmed.match(pattern)
    if (match?.[1]) return { name: match[1], kind }
  }
  if (ext === '.rs') {
    const impl = trimmed.match(/^impl(?:<[^>]+>)?\s+([A-Za-z_]\w*)/)
    if (impl?.[1]) return { name: impl[1], kind: 'impl' }
  }
  return null
}

function extractImports(text: string): string[] {
  const out: string[] = []
  const seen = new Set<string>()
  for (const line of text.replace(/\r\n/g, '\n').split('\n')) {
    const trimmed = line.trim()
    const match =
      trimmed.match(/^import\s+.*?\s+from\s+['"]([^'"]+)['"]/) ??
      trimmed.match(/^import\s+['"]([^'"]+)['"]/) ??
      trimmed.match(/^export\s+.*?\s+from\s+['"]([^'"]+)['"]/) ??
      trimmed.match(/^const\s+\w+\s*=\s*require\(['"]([^'"]+)['"]\)/) ??
      trimmed.match(/^from\s+([A-Za-z0-9_.]+)\s+import\s+/) ??
      trimmed.match(/^use\s+([A-Za-z0-9_:]+)/) ??
      trimmed.match(/^package\s+([A-Za-z0-9_.]+)/)
    const value = match?.[1]?.trim()
    if (!value || seen.has(value)) continue
    seen.add(value)
    out.push(value)
    if (out.length >= 30) break
  }
  return out
}

function rankRepoMapFiles(
  files: RepoMapFile[],
  query: string,
  recentFiles: Map<string, number>
): Array<{ file: RepoMapFile; score: number; reasons: string[] }> {
  const identifier = /^[A-Za-z_$][\w$]*$/.test(query) ? query : null
  const queryTokens = [...new Set(tokenize(query))]
  const documentFrequency = documentFrequencyFor(files, queryTokens)
  const averageLength = files.length > 0
    ? Math.max(1, files.reduce((total, file) => total + file.tokenCount, 0) / files.length)
    : 1
  return files
    .map((file) => {
      const reasons: string[] = []
      const exact = identifier !== null && file.symbols.some((symbol) => symbol.name === identifier)
      if (exact) reasons.push('exact_symbol')
      const queryScore = queryTokens.length > 0
        ? bm25(file, queryTokens, documentFrequency, files.length, averageLength)
        : 0
      const rawPathBoost = importantPathBoost(file.relativePath)
      const pathBoost = queryTokens.length > 0 ? rawPathBoost * 0.25 : rawPathBoost
      const recency = recentFiles.get(file.relativePath) ?? 0
      if (queryScore > 0) reasons.push('query_match')
      if (pathBoost > 0) reasons.push('entrypoint_or_core_path')
      if (recency > 0) reasons.push('git_recent')
      if (file.symbols.length > 0) reasons.push('symbols')
      return {
        file,
        exact,
        score: Number((queryScore + pathBoost + recency).toFixed(3)),
        reasons
      }
    })
    .sort((a, b) => Number(b.exact) - Number(a.exact) || b.score - a.score || a.file.relativePath.localeCompare(b.file.relativePath))
}

function bm25(
  file: RepoMapFile,
  queryTokens: string[],
  documentFrequency: Map<string, number>,
  documentCount: number,
  averageLength: number
): number {
  let score = 0
  const k1 = 1.2
  const b = 0.75
  const docLength = Math.max(file.tokenCount, 1)
  for (const token of queryTokens) {
    const frequency = file.frequencies.get(token) ?? 0
    if (frequency === 0) continue
    const df = documentFrequency.get(token) ?? 0
    const idf = Math.log(1 + (documentCount - df + 0.5) / (df + 0.5))
    const normalized = (frequency * (k1 + 1)) / (frequency + k1 * (1 - b + b * (docLength / averageLength)))
    score += idf * normalized
  }
  return score
}

function documentFrequencyFor(files: RepoMapFile[], queryTokens: string[]): Map<string, number> {
  const out = new Map<string, number>()
  for (const file of files) {
    for (const token of queryTokens) {
      if (file.frequencies.has(token)) out.set(token, (out.get(token) ?? 0) + 1)
    }
  }
  return out
}

function formatRepoMapFile(
  file: RepoMapFile,
  score: number,
  reasons: string[],
  maxSymbolsPerFile: number,
  query: string
): Record<string, unknown> {
  const symbols = reasons.includes('exact_symbol')
    ? [...file.symbols.filter((s) => s.name === query), ...file.symbols.filter((s) => s.name !== query)]
    : file.symbols
  return {
    path: file.path,
    relative_path: file.relativePath,
    language: file.language,
    size: file.size,
    score,
    reasons,
    symbols: symbols.slice(0, maxSymbolsPerFile).map((symbol) => ({ ...symbol })),
    symbolCount: file.symbols.length,
    imports: file.imports.slice(0, 12)
  }
}

function entrypoints(files: RepoMapFile[]): string[] {
  return files
    .filter((file) => importantPathBoost(file.relativePath) > 0)
    .sort((a, b) => importantPathBoost(b.relativePath) - importantPathBoost(a.relativePath))
    .map((file) => file.relativePath)
}

function importantPathBoost(relativePath: string): number {
  const name = basename(relativePath)
  if (IMPORTANT_FILE_NAMES.has(name)) return 2.5
  if (/^(src|app|packages|kun)\//.test(relativePath)) return 0.8
  if (/(^|\/)(index|main|runtime|server|router|store|config)\.[^.]+$/.test(relativePath)) return 1.4
  return 0
}

async function gitHeadForWorkspace(workspaceRoot: string): Promise<string | undefined> {
  try {
    const result = await spawnCapture('git', ['rev-parse', 'HEAD'], { cwd: workspaceRoot })
    const value = result.stdout.trim()
    return result.exitCode === 0 && value ? value : undefined
  } catch {
    return undefined
  }
}

async function gitRecentFiles(workspaceRoot: string, signal?: AbortSignal): Promise<Map<string, number>> {
  const out = new Map<string, number>()
  await addGitStatusRecency(workspaceRoot, out, signal)
  await addGitLogRecency(workspaceRoot, out, signal)
  return out
}

async function addGitStatusRecency(
  workspaceRoot: string,
  out: Map<string, number>,
  signal?: AbortSignal
): Promise<void> {
  try {
    const result = await spawnCapture('git', ['status', '--short'], { cwd: workspaceRoot, signal })
    if (result.exitCode !== 0) return
    for (const line of result.stdout.split(/\r?\n/)) {
      const rawPath = line.slice(3).trim().replace(/^"|"$/g, '')
      if (!rawPath) continue
      const normalized = normalizeToolPath(rawPath.includes(' -> ') ? rawPath.split(' -> ').pop() ?? rawPath : rawPath)
      out.set(normalized, Math.max(out.get(normalized) ?? 0, 3))
      if (out.size >= MAX_GIT_RECENT_FILES) return
    }
  } catch {
    // Git metadata is a boost, not a requirement.
  }
}

async function addGitLogRecency(
  workspaceRoot: string,
  out: Map<string, number>,
  signal?: AbortSignal
): Promise<void> {
  try {
    const result = await spawnCapture(
      'git',
      ['log', '--name-only', '--pretty=format:', '-n', '30'],
      { cwd: workspaceRoot, signal }
    )
    if (result.exitCode !== 0) return
    let rank = 0
    for (const line of result.stdout.split(/\r?\n/)) {
      const file = normalizeToolPath(line.trim())
      if (!file || out.has(file)) continue
      const score = Math.max(0.2, 1.5 - rank * 0.02)
      out.set(file, score)
      rank += 1
      if (out.size >= MAX_GIT_RECENT_FILES) return
    }
  } catch {
    // Git metadata is a boost, not a requirement.
  }
}
