import { createHash } from 'node:crypto'
import { mkdirSync, readdirSync, readFileSync, renameSync, statSync, writeFileSync } from 'node:fs'
import { dirname, extname, join, posix } from 'node:path'

export const GRAPH_SCHEMA_VERSION = 2

const CODE_EXTENSIONS = new Set(['.ts', '.tsx', '.mts', '.cts', '.js', '.jsx', '.mjs', '.cjs'])
const ASSET_EXTENSIONS = new Set(['.json', '.css', '.yml', '.yaml', '.sql', '.md', '.html', '.txt'])
const INDEXED_EXTENSIONS = new Set([...CODE_EXTENSIONS, ...ASSET_EXTENSIONS])
const SKIP_DIRS = new Set(['node_modules', 'dist', 'out', 'build', '.cache', 'coverage', '.git'])
const SCAN_ROOTS = ['src', 'kun/src', 'kun/tests', 'kun/scripts', 'packages', 'scripts', '.github/workflows']

const RESOLVE_SUFFIXES = ['.ts', '.tsx', '.mts', '.cts', '.js', '.jsx', '.mjs', '.cjs', '.json']
const INDEX_SUFFIXES = ['/index.ts', '/index.tsx', '/index.mts', '/index.js', '/index.mjs', '/index.cjs']

const PACKAGE_WORKSPACES = new Map([
  ['provider-catalog', '@kun/provider-catalog'],
  ['extension-api', '@kun/extension-api'],
  ['extension-react', '@kun/extension-react'],
  ['extension-test', '@kun/extension-test'],
  ['create-kun-extension', 'create-kun-extension']
])

export function toPosix(filePath) {
  return filePath.replace(/\\/g, '/')
}

export function sha1Hex(content) {
  return createHash('sha1').update(content).digest('hex')
}

export function stripComments(source) {
  let out = ''
  let i = 0
  const len = source.length
  while (i < len) {
    const ch = source[i]
    const next = source[i + 1]
    if (ch === "'" || ch === '"' || ch === '`') {
      const quote = ch
      out += ch
      i += 1
      while (i < len) {
        const c = source[i]
        out += c
        i += 1
        if (c === '\\' && i < len) {
          out += source[i]
          i += 1
          continue
        }
        if (c === quote) break
      }
      continue
    }
    if (ch === '/' && next === '/' && source[i - 1] !== '\\') {
      while (i < len && source[i] !== '\n') i += 1
      continue
    }
    if (ch === '/' && next === '*' && source[i - 1] !== '\\') {
      i += 2
      while (i < len && !(source[i] === '*' && source[i + 1] === '/')) {
        if (source[i] === '\n') out += '\n'
        i += 1
      }
      i += 2
      continue
    }
    out += ch
    i += 1
  }
  return out
}

function isAllTypeSpecifiers(bracedClause) {
  const inner = bracedClause.slice(1, -1).trim()
  if (!inner) return true
  const parts = inner
    .split(',')
    .map((part) => part.trim())
    .filter(Boolean)
  return parts.length > 0 && parts.every((part) => /^type\s+/.test(part))
}

export function extractSpecifiers(source) {
  const clean = stripComments(source)
  const specifiers = new Set()
  const globs = new Set()
  const dirRefs = new Set()

  // Match runtime ES/TS imports and re-exports; skip `import type` / `export type`
  // and `{ type A, type B }` clauses that Vite/esbuild erase completely at runtime.
  const fromRe =
    /(?:^|[\s;{}()])(?:import|export)\s+(type\s+)?(\*(?:\s+as\s+[$\w]+)?|\{[^}]*\}|[$\w]+(?:\s*,\s*(?:\*\s+as\s+[$\w]+|\{[^}]*\}))?)\s+from\s*('[^'\n]+'|"[^"\n]+")/gm
  for (const match of clean.matchAll(fromRe)) {
    const isTopLevelType = Boolean(match[1])
    if (isTopLevelType) continue
    const clause = match[2].trim()
    if (clause.startsWith('{') && clause.endsWith('}') && isAllTypeSpecifiers(clause)) continue
    specifiers.add(match[3].slice(1, -1))
  }

  const sideEffectRe = /(?:^|[\s;{}()])import\s*('[^'\n]+'|"[^"\n]+")/gm
  for (const match of clean.matchAll(sideEffectRe)) {
    specifiers.add(match[1].slice(1, -1))
  }

  const callRe = /\b(?:import|require|vi\.(?:mock|doMock|unmock|importActual|importMock))\s*\(\s*('[^'\n]+'|"[^"\n]+")/g
  for (const match of clean.matchAll(callRe)) {
    specifiers.add(match[1].slice(1, -1))
  }

  const urlRe = /\bnew\s+URL\s*\(\s*('[^'\n]+'|"[^"\n]+")\s*,\s*import\.meta\.url\s*\)/g
  for (const match of clean.matchAll(urlRe)) {
    specifiers.add(match[1].slice(1, -1))
  }

  const globSingleRe = /\bimport\.meta\.glob(?:<[^>]*>)?\s*\(\s*('[^'\n]+'|"[^"\n]+")/g
  for (const match of clean.matchAll(globSingleRe)) {
    globs.add(match[1].slice(1, -1))
  }
  const globArrayRe = /\bimport\.meta\.glob(?:<[^>]*>)?\s*\(\s*\[([^\]]+)\]/g
  for (const match of clean.matchAll(globArrayRe)) {
    for (const item of match[1].matchAll(/('[^'\n]+'|"[^"\n]+")/g)) {
      globs.add(item[1].slice(1, -1))
    }
  }

  // Track relative fixture/workflow file & directory references in tests/scripts.
  const relLiteralRe = /('(\.\.?\/[^'\n]+)'|"(\.\.?\/[^"\n]+)")/g
  for (const match of clean.matchAll(relLiteralRe)) {
    const value = match[2] ?? match[3]
    if (!value) continue
    if (value.includes('*')) {
      globs.add(value)
    } else if (value.includes('.github/workflows')) {
      dirRefs.add(value)
    } else {
      const ext = extname(value)
      if (INDEXED_EXTENSIONS.has(ext)) specifiers.add(value)
    }
  }

  return {
    specifiers: [...specifiers],
    globs: [...globs],
    dirRefs: [...dirRefs]
  }
}

function tryResolveCandidate(basePosix, knownFiles) {
  if (knownFiles.has(basePosix)) return basePosix

  // TypeScript ESM imports (especially in kun/) frequently end in .js/.mjs/.cjs
  // while the actual source file on disk is .ts/.tsx/.mts/.cts.
  const ext = posix.extname(basePosix)
  if (ext === '.js' || ext === '.jsx' || ext === '.mjs' || ext === '.cjs') {
    const stem = basePosix.slice(0, -ext.length)
    for (const tsExt of ['.ts', '.tsx', '.mts', '.cts']) {
      if (knownFiles.has(stem + tsExt)) return stem + tsExt
    }
  }

  for (const suffix of RESOLVE_SUFFIXES) {
    if (knownFiles.has(basePosix + suffix)) return basePosix + suffix
  }
  for (const idx of INDEX_SUFFIXES) {
    if (knownFiles.has(basePosix + idx)) return basePosix + idx
  }
  return null
}

export function resolveSpecifier(importerPosix, rawSpecifier, knownFiles) {
  const specifier = rawSpecifier.split('?')[0].split('#')[0]
  if (!specifier) return null

  let targetBase = null
  if (specifier.startsWith('./') || specifier.startsWith('../')) {
    targetBase = posix.normalize(posix.join(posix.dirname(importerPosix), specifier))
  } else if (specifier.startsWith('@renderer/')) {
    targetBase = posix.normalize(`src/renderer/src/${specifier.slice('@renderer/'.length)}`)
  } else if (specifier.startsWith('@shared/')) {
    targetBase = posix.normalize(`src/shared/${specifier.slice('@shared/'.length)}`)
  } else if (specifier === '@kun' && importerPosix.startsWith('kun/')) {
    targetBase = 'kun/src/index.ts'
  } else if (specifier.startsWith('@kun/')) {
    const rest = specifier.slice('@kun/'.length)
    const slash = rest.indexOf('/')
    const pkgName = slash === -1 ? rest : rest.slice(0, slash)
    if (PACKAGE_WORKSPACES.has(pkgName)) {
      targetBase = slash === -1
        ? `packages/${pkgName}/src/index.ts`
        : posix.normalize(`packages/${pkgName}/src/${rest.slice(slash + 1)}`)
    }
  } else if (specifier === 'create-kun-extension') {
    targetBase = 'packages/create-kun-extension/src/cli.mjs'
  }

  if (!targetBase || targetBase.startsWith('..')) return null
  return tryResolveCandidate(targetBase, knownFiles)
}

function findMatchingBrace(globPosix, openIndex) {
  let depth = 0
  for (let i = openIndex; i < globPosix.length; i += 1) {
    const ch = globPosix[i]
    if (ch === '\\') {
      i += 1
      continue
    }
    if (ch === '{') depth += 1
    else if (ch === '}') {
      depth -= 1
      if (depth === 0) return i
    }
  }
  return -1
}

function splitTopLevelAlternatives(content) {
  const parts = []
  let depth = 0
  let start = 0
  for (let i = 0; i < content.length; i += 1) {
    const ch = content[i]
    if (ch === '\\') {
      i += 1
      continue
    }
    if (ch === '{') depth += 1
    else if (ch === '}') depth -= 1
    else if (ch === ',' && depth === 0) {
      parts.push(content.slice(start, i))
      start = i + 1
    }
  }
  parts.push(content.slice(start))
  return parts
}

function globFragmentToRegExp(globPosix) {
  let regex = ''
  for (let i = 0; i < globPosix.length; i += 1) {
    const ch = globPosix[i]
    if (ch === '{') {
      const closeIndex = findMatchingBrace(globPosix, i)
      if (closeIndex > i) {
        const parts = splitTopLevelAlternatives(globPosix.slice(i + 1, closeIndex))
        if (parts.length > 1) {
          regex += `(?:${parts.map(globFragmentToRegExp).join('|')})`
          i = closeIndex
          continue
        }
      }
      regex += '\\{'
    } else if (ch === '*' && globPosix[i + 1] === '*') {
      if (globPosix[i + 2] === '/') {
        regex += '(?:.*/)?'
        i += 2
      } else {
        regex += '.*'
        i += 1
      }
    } else if (ch === '*') {
      regex += '[^/]*'
    } else if (ch === '?') {
      regex += '[^/]'
    } else if (/[.+^${}()|[\]\\]/.test(ch)) {
      regex += `\\${ch}`
    } else {
      regex += ch
    }
  }
  return regex
}

export function globToRegExp(globPosix) {
  return new RegExp(`^${globFragmentToRegExp(globPosix)}$`)
}

function collectFiles(rootDir, scanRoots = SCAN_ROOTS) {
  const files = []
  function walk(absDir, relPrefix) {
    let entries
    try {
      entries = readdirSync(absDir, { withFileTypes: true })
    } catch {
      return
    }
    for (const entry of entries) {
      if (SKIP_DIRS.has(entry.name)) continue
      const absPath = join(absDir, entry.name)
      const relPath = relPrefix ? `${relPrefix}/${entry.name}` : entry.name
      if (entry.isDirectory()) {
        walk(absPath, relPath)
      } else if (entry.isFile() && INDEXED_EXTENSIONS.has(extname(entry.name))) {
        files.push(relPath)
      }
    }
  }
  for (const sub of scanRoots) {
    walk(join(rootDir, sub), sub)
  }
  return files
}

export function loadOrUpdateGraph(rootDir, cachePath, options = {}) {
  const start = Date.now()
  let previous = null
  try {
    const parsed = JSON.parse(readFileSync(cachePath, 'utf8'))
    if (parsed && parsed.version === GRAPH_SCHEMA_VERSION && parsed.files) {
      previous = parsed.files
    }
  } catch {
    previous = null
  }

  const discovered = collectFiles(rootDir, options.scanRoots ?? SCAN_ROOTS)
  const knownFiles = new Set(discovered)
  const nextFiles = {}
  let reparsedCount = 0
  let dirty = previous === null

  for (const relPath of discovered) {
    let st
    try {
      st = statSync(join(rootDir, relPath))
    } catch {
      continue
    }
    const prev = previous?.[relPath]
    if (prev && prev.mtimeMs === st.mtimeMs && prev.size === st.size) {
      nextFiles[relPath] = prev
      continue
    }
    dirty = true
    reparsedCount += 1
    const content = readFileSync(join(rootDir, relPath))
    const sha1 = sha1Hex(content)
    if (CODE_EXTENSIONS.has(extname(relPath))) {
      const extracted = extractSpecifiers(content.toString('utf8'))
      nextFiles[relPath] = {
        mtimeMs: st.mtimeMs,
        size: st.size,
        sha1,
        specifiers: extracted.specifiers,
        globs: extracted.globs,
        dirRefs: extracted.dirRefs
      }
    } else {
      nextFiles[relPath] = { mtimeMs: st.mtimeMs, size: st.size, sha1 }
    }
  }

  if (!dirty && previous && Object.keys(previous).length !== Object.keys(nextFiles).length) {
    dirty = true
  }

  if (dirty && cachePath) {
    mkdirSync(dirname(cachePath), { recursive: true })
    const tmpPath = `${cachePath}.${process.pid}.tmp`
    writeFileSync(tmpPath, JSON.stringify({ version: GRAPH_SCHEMA_VERSION, files: nextFiles }), 'utf8')
    renameSync(tmpPath, cachePath)
  }

  // Build resolved forward & reverse adjacency lists in memory (O(edges)).
  const forward = new Map()
  const reverse = new Map()
  const compiledGlobs = []
  const resolvedDirRefs = []

  const addEdge = (from, to) => {
    let fwd = forward.get(from)
    if (!fwd) {
      fwd = new Set()
      forward.set(from, fwd)
    }
    fwd.add(to)
    let rev = reverse.get(to)
    if (!rev) {
      rev = new Set()
      reverse.set(to, rev)
    }
    rev.add(from)
  }

  for (const [relPath, entry] of Object.entries(nextFiles)) {
    if (entry.specifiers) {
      for (const spec of entry.specifiers) {
        const target = resolveSpecifier(relPath, spec, knownFiles)
        if (target && target !== relPath) addEdge(relPath, target)
      }
    }
    if (entry.globs && entry.globs.length > 0) {
      for (const rawGlob of entry.globs) {
        const normalized = posix.normalize(posix.join(posix.dirname(relPath), rawGlob))
        if (!normalized.startsWith('..')) {
          compiledGlobs.push({ owner: relPath, regex: globToRegExp(normalized) })
        }
      }
    }
    if (entry.dirRefs && entry.dirRefs.length > 0) {
      for (const rawDir of entry.dirRefs) {
        const normalized = posix.normalize(posix.join(posix.dirname(relPath), rawDir)).replace(/\/$/, '')
        if (!normalized.startsWith('..')) {
          resolvedDirRefs.push({ owner: relPath, prefix: `${normalized}/` })
        }
      }
    }
  }

  if (compiledGlobs.length > 0 || resolvedDirRefs.length > 0) {
    for (const relPath of knownFiles) {
      for (const item of compiledGlobs) {
        if (item.owner !== relPath && item.regex.test(relPath)) addEdge(item.owner, relPath)
      }
      for (const item of resolvedDirRefs) {
        if (item.owner !== relPath && relPath.startsWith(item.prefix)) addEdge(item.owner, relPath)
      }
    }
  }

  return {
    files: nextFiles,
    knownFiles,
    forward,
    reverse,
    stats: {
      totalFiles: knownFiles.size,
      reparsedCount,
      elapsedMs: Date.now() - start
    }
  }
}

export function classifyTestFile(relPath, env = process.env) {
  if (/^src\/.*\.test\.ts$/.test(relPath)) {
    if (relPath === 'src/main/engagement/live.test.ts' && env.KUN_ENGAGEMENT_LIVE !== '1') return null
    if (
      (relPath === 'src/main/services/latex/real-tex.integration.test.ts' ||
        relPath === 'src/main/services/latex/toolchain-install.integration.test.ts') &&
      env.KUN_REAL_TEX_TESTS !== '1'
    ) {
      return null
    }
    return 'gui'
  }
  if (/^kun\/(?:src|tests)\/.*\.test\.ts$/.test(relPath)) {
    if (relPath === 'kun/src/runtime/acp/acp-devin-live.test.ts' && env.KUN_DEVIN_LIVE_SMOKE !== '1') {
      return null
    }
    if (
      (relPath === 'kun/src/benchmark/replay-benchmark.test.ts' ||
        relPath === 'kun/src/benchmark/replay-benchmark-quality.test.ts') &&
      env.KUN_BENCH !== '1'
    ) {
      return null
    }
    return 'kun'
  }
  if (/^(?:scripts|kun\/scripts)\/[^/]+\.test\.(?:mjs|cjs)$/.test(relPath)) {
    return 'scripts'
  }
  return null
}

export function workspacePackageFor(relPath) {
  const match = /^packages\/([^/]+)\//.exec(relPath)
  if (!match) return null
  return PACKAGE_WORKSPACES.get(match[1]) ?? null
}

export function findAffectedTests(graph, changedFiles, env = process.env, options = {}) {
  const maxDepth = options.maxDepth ?? Infinity
  const visited = new Set()
  const queue = []
  const packages = new Set()

  const enqueue = (file, depth) => {
    if (!graph.knownFiles.has(file) || visited.has(file)) return
    visited.add(file)
    queue.push({ file, depth })
    const pkg = workspacePackageFor(file)
    if (pkg) packages.add(pkg)
  }

  for (const raw of changedFiles) {
    const file = toPosix(raw).replace(/^\.\//, '')
    const pkg = workspacePackageFor(file)
    if (pkg) packages.add(pkg)
    enqueue(file, 0)

    // In direct/shallow mode, also include sibling `<stem>.test.*` / `<stem>.*.test.*` files.
    if (Number.isFinite(maxDepth)) {
      const ext = posix.extname(file)
      if (ext && !file.includes('.test.')) {
        const stem = file.slice(0, -ext.length)
        const exactTest = `${stem}.test.ts`
        const prefix = `${stem}.`
        if (graph.knownFiles.has(exactTest)) enqueue(exactTest, 1)
        for (const candidate of graph.knownFiles) {
          if (candidate.startsWith(prefix) && candidate.endsWith('.test.ts')) {
            enqueue(candidate, 1)
          }
        }
      }
    }
  }

  for (let head = 0; head < queue.length; head += 1) {
    const { file: current, depth } = queue[head]
    if (depth >= maxDepth) continue
    const dependents = graph.reverse.get(current)
    if (!dependents) continue
    for (const dep of dependents) {
      enqueue(dep, depth + 1)
    }
  }

  const gui = []
  const kun = []
  const scripts = []
  for (const file of visited) {
    const suite = classifyTestFile(file, env)
    if (suite === 'gui') gui.push(file)
    else if (suite === 'kun') kun.push(file)
    else if (suite === 'scripts') scripts.push(file)
  }

  gui.sort()
  kun.sort()
  scripts.sort()
  return { gui, kun, scripts, packages: [...packages].sort() }
}

export function listAllTests(graph, env = process.env) {
  const gui = []
  const kun = []
  const scripts = []
  for (const file of graph.knownFiles) {
    const suite = classifyTestFile(file, env)
    if (suite === 'gui') gui.push(file)
    else if (suite === 'kun') kun.push(file)
    else if (suite === 'scripts') scripts.push(file)
  }
  gui.sort()
  kun.sort()
  scripts.sort()
  return { gui, kun, scripts, packages: [...PACKAGE_WORKSPACES.values()].sort() }
}

export function computeClosureHash(graph, testFile, globalFingerprint) {
  const visited = new Set([testFile])
  const queue = [testFile]
  for (let head = 0; head < queue.length; head += 1) {
    const current = queue[head]
    const deps = graph.forward.get(current)
    if (!deps) continue
    for (const dep of deps) {
      if (!visited.has(dep)) {
        visited.add(dep)
        queue.push(dep)
      }
    }
  }
  const ordered = [...visited].sort()
  const hash = createHash('sha256')
  hash.update(globalFingerprint)
  hash.update('\0')
  for (const file of ordered) {
    hash.update(file)
    hash.update(':')
    hash.update(graph.files[file]?.sha1 ?? 'missing')
    hash.update('\n')
  }
  return hash.digest('hex')
}
