#!/usr/bin/env node

import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync } from 'node:fs'
import { dirname, join, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { buildQuietSpawnSpec, npmCommand, runQuietCommand } from './lib/quiet-exec.mjs'
import {
  computeSuiteFingerprints,
  loadResultCache,
  partitionByCache,
  recordPassingFiles,
  saveResultCache
} from './lib/smart-test-cache.mjs'
import {
  computeClosureHash,
  findAffectedTests,
  listAllTests,
  loadOrUpdateGraph,
  toPosix
} from './lib/smart-test-graph.mjs'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')
const CACHE_DIR = join(ROOT, '.cache', 'smart-test')
const GRAPH_CACHE_PATH = join(CACHE_DIR, 'dep-graph.json')
const RESULT_CACHE_PATH = join(CACHE_DIR, 'results.json')
const ALL_SUITES = new Set(['gui', 'kun', 'scripts', 'packages'])

const GLOBAL_MANIFEST_PATTERNS = [
  /^package\.json$/,
  /^package-lock\.json$/,
  /^vitest\.config\.ts$/,
  /^tsconfig.*\.json$/,
  /^kun\/package\.json$/,
  /^kun\/package-lock\.json$/,
  /^kun\/vitest\.config\.ts$/,
  /^kun\/tsconfig.*\.json$/
]

function printHelp() {
  process.stdout.write(`Usage: npm run test:smart -- [options] [paths...] [-- vitest-args...]

Fast incremental + content-hash cached test runner with low-impact OS scheduling.
Avoids full-suite reruns and Vitest's slow cold dependency scan while preserving
all test isolation, ABI routing, and CI full-suite guarantees.

Options:
  --since <git-ref>    Include changes since <git-ref> plus uncommitted edits
  --all                Target all test suites (skipping unchanged cached passes)
  --direct             Inner-loop fast mode: only direct + sibling tests (depth=1)
  --depth=<n>          Limit reverse-dependency traversal hops (default: unlimited)
  --suite=<list>       Limit suites: comma-separated gui,kun,scripts,packages
  --no-cache           Re-run selected tests without skipping cached passes
  --clear-cache        Delete .cache/smart-test before running
  --dry-run, --list    Print selected / cached tests without running them
  -b, --background     Strict macOS E-core background QoS + disk IO throttle
  -u, --utility        macOS utility QoS + disk IO throttle (default)
  --normal             Disable OS QoS clamping
  --workers=<n>        Override VITEST_MAX_WORKERS (default: 2 bg / 3 utility)
  --max-heap=<mb>      Cap Node worker old-space heap in MB (default: 2048)
  -h, --help           Show this help

Examples:
  npm run test:smart                                # Test uncommitted changes
  npm run test:smart -- --since origin/develop      # Test whole branch diff
  npm run test:smart -- src/main/app-identity.ts    # Test files affected by path
  npm run test:smart -- --background --all          # Warm full cache on E-cores
  npm run test:smart -- --dry-run                   # Inspect selection in <0.5s
`)
}

export function parseSmartArgs(argv) {
  const options = {
    since: null,
    all: false,
    maxDepth: Infinity,
    suites: new Set(ALL_SUITES),
    useCache: true,
    clearCache: false,
    dryRun: false,
    mode: 'utility',
    workers: null,
    maxOldSpaceMb: 2048,
    help: false,
    targets: [],
    passthrough: []
  }

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i]
    if (arg === '--') {
      options.passthrough.push(...argv.slice(i + 1))
      break
    }
    if (arg === '-h' || arg === '--help') options.help = true
    else if (arg === '--all') options.all = true
    else if (arg === '--direct') options.maxDepth = 1
    else if (arg.startsWith('--depth=')) {
      const value = Number.parseInt(arg.slice('--depth='.length), 10)
      if (!Number.isFinite(value) || value < 0) throw new Error(`Invalid --depth: ${arg}`)
      options.maxDepth = value
    } else if (arg === '--no-cache') options.useCache = false
    else if (arg === '--clear-cache') options.clearCache = true
    else if (arg === '--dry-run' || arg === '--list') options.dryRun = true
    else if (arg === '-b' || arg === '--background') options.mode = 'background'
    else if (arg === '-u' || arg === '--utility') options.mode = 'utility'
    else if (arg === '--normal') options.mode = 'normal'
    else if (arg === '--since') {
      const next = argv[i + 1]
      if (!next) throw new Error('--since requires a git ref argument')
      options.since = next
      i += 1
    } else if (arg.startsWith('--since=')) {
      options.since = arg.slice('--since='.length)
    } else if (arg.startsWith('--suite=')) {
      const selected = arg
        .slice('--suite='.length)
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean)
      for (const s of selected) {
        if (!ALL_SUITES.has(s)) throw new Error(`Unknown suite: ${s}`)
      }
      options.suites = new Set(selected)
    } else if (arg.startsWith('--workers=')) {
      const value = Number.parseInt(arg.slice('--workers='.length), 10)
      if (!Number.isFinite(value) || value < 1) throw new Error(`Invalid --workers: ${arg}`)
      options.workers = value
    } else if (arg.startsWith('--max-heap=')) {
      const value = Number.parseInt(arg.slice('--max-heap='.length), 10)
      if (!Number.isFinite(value) || value < 256) throw new Error(`Invalid --max-heap: ${arg}`)
      options.maxOldSpaceMb = value
    } else if (arg.startsWith('-')) {
      throw new Error(`Unknown option: ${arg} (put Vitest flags after "--")`)
    } else {
      options.targets.push(arg)
    }
  }

  if (options.workers === null) {
    options.workers = process.env.VITEST_MAX_WORKERS
      ? Number.parseInt(process.env.VITEST_MAX_WORKERS, 10)
      : options.mode === 'background'
        ? 2
        : 3
  }
  return options
}

function runGitLines(args) {
  const result = spawnSync('git', args, { cwd: ROOT, encoding: 'utf8', maxBuffer: 32 * 1024 * 1024 })
  if (result.status !== 0) return []
  return result.stdout
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean)
    .map(toPosix)
}

function detectChangedFiles(sinceRef) {
  const changed = new Set()
  const porcelain = spawnSync('git', ['status', '--porcelain=v1', '-uall', '-z'], {
    cwd: ROOT,
    encoding: 'utf8',
    maxBuffer: 32 * 1024 * 1024
  })
  if (porcelain.status === 0 && porcelain.stdout) {
    const entries = porcelain.stdout.split('\0').filter(Boolean)
    for (let i = 0; i < entries.length; i += 1) {
      const entry = entries[i]
      if (entry.length < 4) continue
      const status = entry.slice(0, 2)
      const pathPart = toPosix(entry.slice(3))
      changed.add(pathPart)
      if (status.includes('R') || status.includes('C')) i += 1
    }
  }
  if (sinceRef) {
    for (const file of runGitLines(['diff', '--name-only', sinceRef])) changed.add(file)
  }
  return [...changed].sort()
}

function expandTargetPaths(targets, knownFiles) {
  const matched = []
  for (const raw of targets) {
    const abs = resolve(ROOT, raw)
    const rel = toPosix(relative(ROOT, abs)).replace(/\/$/, '')
    if (!rel || rel.startsWith('..')) continue
    if (knownFiles.has(rel)) {
      matched.push(rel)
      continue
    }
    try {
      if (statSync(abs).isDirectory()) {
        const prefix = `${rel}/`
        for (const file of knownFiles) {
          if (file.startsWith(prefix)) matched.push(file)
        }
        continue
      }
    } catch {
      // Fall through to prefix match.
    }
    matched.push(rel)
  }
  return matched
}

function hasTestNameFilter(passthrough) {
  return passthrough.some(
    (arg) => arg === '-t' || arg === '--testNamePattern' || arg.startsWith('--testNamePattern=')
  )
}

function hasCustomOutputFile(passthrough) {
  return passthrough.some((arg) => arg === '--outputFile' || arg.startsWith('--outputFile='))
}

function hasCustomReporter(passthrough) {
  return passthrough.some((arg) => arg === '--reporter' || arg.startsWith('--reporter='))
}

function readPassingFilesFromVitestJson(jsonPath) {
  try {
    const report = JSON.parse(readFileSync(jsonPath, 'utf8'))
    const passed = []
    for (const suite of report.testResults ?? []) {
      if (suite.status !== 'passed') continue
      if (Array.isArray(suite.assertionResults) && suite.assertionResults.length === 0) continue
      passed.push(toPosix(relative(ROOT, suite.name)))
    }
    return passed
  } catch {
    return []
  }
}

export function readPassingFilesFromVitestJsonDir(dirPath) {
  const passed = new Set()
  try {
    for (const entry of readdirSync(dirPath)) {
      if (!entry.endsWith('.json')) continue
      for (const file of readPassingFilesFromVitestJson(join(dirPath, entry))) {
        passed.add(file)
      }
    }
  } catch {
    return []
  }
  return [...passed]
}

function runGuiTests(files, allGuiFilesCount, options, passthrough, canRecordCache) {
  const vitestBin = join(ROOT, 'node_modules', 'vitest', 'vitest.mjs')
  mkdirSync(CACHE_DIR, { recursive: true })
  const runningFull = files.length === allGuiFilesCount && passthrough.length === 0
  const batches = runningFull
    ? [[]]
    : chunkList(files, process.platform === 'win32' ? 120 : 600)

  let finalStatus = 0
  const passedFiles = new Set()
  const preserveReporter = hasCustomReporter(passthrough)
  for (let i = 0; i < batches.length; i += 1) {
    const batch = batches[i]
    const jsonReport = join(CACHE_DIR, `last-gui-${process.pid}-${i}.json`)
    const args = [vitestBin, 'run', ...batch, ...passthrough]
    if (canRecordCache) {
      if (!preserveReporter) args.push('--reporter=default')
      args.push('--reporter=json', `--outputFile=${jsonReport}`)
    }
    try {
      const result = runQuietCommand(process.execPath, args, {
        cwd: ROOT,
        mode: options.mode,
        workers: options.workers,
        maxOldSpaceMb: options.maxOldSpaceMb
      })
      if (canRecordCache) {
        for (const file of readPassingFilesFromVitestJson(jsonReport)) passedFiles.add(file)
      }
      if ((result.status ?? 1) !== 0) finalStatus = result.status ?? 1
    } finally {
      rmSync(jsonReport, { force: true })
    }
  }
  return { status: finalStatus, passedFiles: [...passedFiles] }
}

function chunkList(items, size) {
  const chunks = []
  for (let i = 0; i < items.length; i += size) {
    chunks.push(items.slice(i, i + size))
  }
  return chunks
}

function runKunTests(files, allKunFilesCount, options, passthrough, canRecordCache) {
  const kunDir = join(ROOT, 'kun')
  const runner = join(kunDir, 'scripts', 'run-tests.mjs')
  mkdirSync(CACHE_DIR, { recursive: true })
  const runningFull = files.length === allKunFilesCount && passthrough.length === 0
  const relFiles = files.map((file) => file.replace(/^kun\//, ''))
  const batches = runningFull
    ? [[]]
    : chunkList(relFiles, process.platform === 'win32' ? 120 : 600)

  let finalStatus = 0
  const passedFiles = new Set()
  for (let i = 0; i < batches.length; i += 1) {
    const batch = batches[i]
    const jsonDir = join(CACHE_DIR, `last-kun-${process.pid}-${i}`)
    const args = runningFull ? [runner] : [runner, ...batch, ...passthrough]
    const env = canRecordCache
      ? { ...process.env, KUN_VITEST_JSON_DIR: jsonDir }
      : process.env
    try {
      const result = runQuietCommand(process.execPath, args, {
        cwd: kunDir,
        env,
        mode: options.mode,
        workers: options.workers,
        maxOldSpaceMb: options.maxOldSpaceMb
      })
      const status = result.status ?? 1
      if (canRecordCache) {
        const reported = readPassingFilesFromVitestJsonDir(jsonDir)
        if (reported.length > 0) {
          for (const file of reported) passedFiles.add(file)
        } else if (status === 0) {
          const fallback = runningFull ? files : batch.map((file) => `kun/${file}`)
          for (const file of fallback) passedFiles.add(file)
        }
      }
      if (status !== 0) finalStatus = status
    } finally {
      rmSync(jsonDir, { recursive: true, force: true })
    }
  }
  return { status: finalStatus, passedFiles: [...passedFiles] }
}

function runScriptTests(files, options, canRecordCache) {
  const rootScripts = files.filter((file) => !file.startsWith('kun/'))
  const kunScripts = files.filter((file) => file.startsWith('kun/'))
  const concurrencyFlag = `--test-concurrency=${Math.max(1, options.workers)}`
  const passedFiles = []
  let finalStatus = 0

  if (rootScripts.length > 0) {
    const res = runQuietCommand(process.execPath, ['--test', concurrencyFlag, ...rootScripts], {
      cwd: ROOT,
      mode: options.mode,
      workers: options.workers,
      maxOldSpaceMb: options.maxOldSpaceMb
    })
    if ((res.status ?? 1) === 0) {
      if (canRecordCache) passedFiles.push(...rootScripts)
    } else {
      finalStatus = res.status ?? 1
    }
  }
  if (kunScripts.length > 0) {
    const rel = kunScripts.map((file) => file.replace(/^kun\//, ''))
    const res = runQuietCommand(process.execPath, ['--test', concurrencyFlag, ...rel], {
      cwd: join(ROOT, 'kun'),
      mode: options.mode,
      workers: options.workers,
      maxOldSpaceMb: options.maxOldSpaceMb
    })
    if ((res.status ?? 1) === 0) {
      if (canRecordCache) passedFiles.push(...kunScripts)
    } else {
      finalStatus = res.status ?? 1
    }
  }
  return { status: finalStatus, passedFiles }
}

function runPackageTests(packages, options) {
  let finalStatus = 0
  for (const pkg of packages) {
    const res = runQuietCommand(npmCommand(), ['run', 'test', '--workspace', pkg], {
      cwd: ROOT,
      mode: options.mode,
      workers: options.workers,
      maxOldSpaceMb: options.maxOldSpaceMb
    })
    if ((res.status ?? 1) !== 0) finalStatus = res.status ?? 1
  }
  return finalStatus
}

function main() {
  process.stdout.on('error', (error) => {
    if (error && error.code === 'EPIPE') process.exit(0)
    throw error
  })
  const totalStart = Date.now()
  const options = parseSmartArgs(process.argv.slice(2))
  if (options.help) {
    printHelp()
    return
  }

  if (options.clearCache && existsSync(CACHE_DIR)) {
    rmSync(CACHE_DIR, { recursive: true, force: true })
    process.stdout.write('[test:smart] Cleared .cache/smart-test\n')
    if (!options.all && !options.since && options.targets.length === 0) return
  }

  const graph = loadOrUpdateGraph(ROOT, GRAPH_CACHE_PATH)
  const fingerprints = computeSuiteFingerprints(ROOT)
  const resultCache = loadResultCache(RESULT_CACHE_PATH)
  const allSuitesTests = listAllTests(graph)

  let selected
  let globalManifestsChanged = []
  let sourceSummary = ''

  if (options.all) {
    selected = allSuitesTests
    sourceSummary = 'all suites'
  } else if (options.targets.length > 0) {
    const targetFiles = expandTargetPaths(options.targets, graph.knownFiles)
    selected = findAffectedTests(graph, targetFiles, process.env, { maxDepth: options.maxDepth })
    sourceSummary = `${targetFiles.length} target path(s)${Number.isFinite(options.maxDepth) ? ` (depth<=${options.maxDepth})` : ''}`
  } else {
    const changed = detectChangedFiles(options.since)
    globalManifestsChanged = changed.filter((file) =>
      GLOBAL_MANIFEST_PATTERNS.some((pattern) => pattern.test(file))
    )
    if (changed.length === 0) {
      process.stdout.write(
        `[test:smart] Working tree is clean (graph ready in ${graph.stats.elapsedMs}ms, ${graph.stats.totalFiles} files).\n` +
          'Pass --since origin/develop, explicit paths, or --all to run tests.\n'
      )
      return
    }
    selected = findAffectedTests(graph, changed, process.env, { maxDepth: options.maxDepth })
    sourceSummary = `${changed.length} changed file(s)${Number.isFinite(options.maxDepth) ? ` (depth<=${options.maxDepth})` : ''}`
  }

  if (!options.suites.has('gui')) selected.gui = []
  if (!options.suites.has('kun')) selected.kun = []
  if (!options.suites.has('scripts')) selected.scripts = []
  if (!options.suites.has('packages')) selected.packages = []

  const canRecordCache = !hasTestNameFilter(options.passthrough) && !hasCustomOutputFile(options.passthrough)
  const useCache = options.useCache && canRecordCache

  const guiPart = partitionByCache(
    selected.gui,
    (file) => computeClosureHash(graph, file, fingerprints.gui),
    resultCache,
    useCache
  )
  const kunPart = partitionByCache(
    selected.kun,
    (file) => computeClosureHash(graph, file, fingerprints.kun),
    resultCache,
    useCache
  )
  const scriptPart = partitionByCache(
    selected.scripts,
    (file) => computeClosureHash(graph, file, fingerprints.scripts),
    resultCache,
    useCache
  )

  const totalAffected = selected.gui.length + selected.kun.length + selected.scripts.length
  const totalSkipped =
    guiPart.cachedSkipped.length + kunPart.cachedSkipped.length + scriptPart.cachedSkipped.length
  const totalToRun = guiPart.toRun.length + kunPart.toRun.length + scriptPart.toRun.length

  const qosSpec = buildQuietSpawnSpec(process.execPath, [], {
    mode: options.mode,
    workers: options.workers,
    maxOldSpaceMb: options.maxOldSpaceMb
  })

  process.stdout.write(
    `[test:smart] Graph ${graph.stats.elapsedMs}ms (${graph.stats.reparsedCount}/${graph.stats.totalFiles} updated) | ` +
      `Scope: ${sourceSummary} | Affected: ${totalAffected} files + ${selected.packages.length} pkg(s) | ` +
      `Cache hits: ${totalSkipped} | To run: ${totalToRun} | QoS: ${qosSpec.qosLabel} (workers=${options.workers})\n`
  )
  if (globalManifestsChanged.length > 0) {
    process.stdout.write(
      `[test:smart] Notice: global config/manifest changed (${globalManifestsChanged.join(', ')}); ` +
        'result cache fingerprint updated automatically. Run `npm run test:quiet` before merge for full verification.\n'
    )
  }

  if (options.dryRun) {
    const printGroup = (label, part) => {
      if (part.toRun.length === 0 && part.cachedSkipped.length === 0) return
      process.stdout.write(`\n${label}: ${part.toRun.length} to run, ${part.cachedSkipped.length} cached\n`)
      for (const file of part.toRun) process.stdout.write(`  RUN    ${file}\n`)
      for (const file of part.cachedSkipped) process.stdout.write(`  CACHED ${file}\n`)
    }
    printGroup('GUI', guiPart)
    printGroup('Kun', kunPart)
    printGroup('Scripts', scriptPart)
    if (selected.packages.length > 0) {
      process.stdout.write(`\nPackages: ${selected.packages.join(', ')}\n`)
    }
    return
  }

  if (totalToRun === 0 && selected.packages.length === 0) {
    const elapsedMs = Date.now() - totalStart
    if (totalAffected === 0 && globalManifestsChanged.length > 0) {
      process.stdout.write(
        `[test:smart] No source-dependent unit tests selected (${elapsedMs}ms). Run \`npm run test:quiet\` to verify global config changes.\n`
      )
    } else if (totalSkipped > 0) {
      process.stdout.write(
        `[test:smart] All ${totalSkipped} affected test file(s) already passed for identical content hashes (${elapsedMs}ms).\n`
      )
    } else {
      process.stdout.write(`[test:smart] No test files affected by current changes (${elapsedMs}ms).\n`)
    }
    return
  }

  let exitCode = 0
  let cacheMutated = false

  if (selected.packages.length > 0) {
    const pkgStatus = runPackageTests(selected.packages, options)
    if (pkgStatus !== 0) exitCode = pkgStatus
  }
  if (guiPart.toRun.length > 0) {
    const guiRes = runGuiTests(
      guiPart.toRun,
      allSuitesTests.gui.length,
      options,
      options.passthrough,
      canRecordCache
    )
    if (guiRes.passedFiles.length > 0) {
      recordPassingFiles(resultCache, guiRes.passedFiles, guiPart.hashes)
      cacheMutated = true
    }
    if (guiRes.status !== 0) exitCode = guiRes.status
  }
  if (kunPart.toRun.length > 0) {
    const kunRes = runKunTests(
      kunPart.toRun,
      allSuitesTests.kun.length,
      options,
      options.passthrough,
      canRecordCache
    )
    if (kunRes.passedFiles.length > 0) {
      recordPassingFiles(resultCache, kunRes.passedFiles, kunPart.hashes)
      cacheMutated = true
    }
    if (kunRes.status !== 0) exitCode = kunRes.status
  }
  if (scriptPart.toRun.length > 0) {
    const scriptRes = runScriptTests(scriptPart.toRun, options, canRecordCache)
    if (scriptRes.passedFiles.length > 0) {
      recordPassingFiles(resultCache, scriptRes.passedFiles, scriptPart.hashes)
      cacheMutated = true
    }
    if (scriptRes.status !== 0) exitCode = scriptRes.status
  }

  if (cacheMutated) {
    saveResultCache(RESULT_CACHE_PATH, resultCache, graph.knownFiles)
  }

  const elapsedSec = ((Date.now() - totalStart) / 1000).toFixed(2)
  process.stdout.write(
    `[test:smart] Finished in ${elapsedSec}s (exit=${exitCode}, ran=${totalToRun}, cached=${totalSkipped})\n`
  )
  process.exit(exitCode)
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  main()
}
