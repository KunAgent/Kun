import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { buildQuietEnv, buildQuietSpawnSpec, resolveQuietWrapper } from './lib/quiet-exec.mjs'
import {
  computeSuiteFingerprints,
  loadResultCache,
  partitionByCache,
  recordPassingFiles,
  saveResultCache
} from './lib/smart-test-cache.mjs'
import {
  classifyTestFile,
  computeClosureHash,
  extractSpecifiers,
  findAffectedTests,
  globToRegExp,
  loadOrUpdateGraph,
  resolveSpecifier,
  stripComments
} from './lib/smart-test-graph.mjs'
import {
  buildLucideExportMap,
  classifyGuiTestFiles,
  rewriteLucideImports
} from './lib/vitest-gui-helpers.mjs'
import { buildQuietNpmScriptArgs, parseQuietArgs } from './run-quiet-tests.mjs'
import { parseSmartArgs, readPassingFilesFromVitestJsonDir } from './run-smart-tests.mjs'

test('resolveQuietWrapper selects best supported macOS/Linux QoS wrapper with safe fallback', () => {
  const macBgFull = resolveQuietWrapper('background', {
    platform: 'darwin',
    probe: (_cmd, args) => args[0] === '-b'
  })
  assert.equal(macBgFull.prefixCommand, '/usr/sbin/taskpolicy')
  assert.deepEqual(macBgFull.prefixArgs, ['-b'])

  const macBgFallback = resolveQuietWrapper('background', {
    platform: 'darwin',
    probe: (_cmd, args) => args.includes('-d') && args.includes('background')
  })
  assert.deepEqual(macBgFallback.prefixArgs, ['-d', 'throttle', '-c', 'background'])

  const linuxNiceOnly = resolveQuietWrapper('utility', {
    platform: 'linux',
    probe: (cmd) => cmd === 'nice'
  })
  assert.equal(linuxNiceOnly.prefixCommand, 'nice')
  assert.deepEqual(linuxNiceOnly.prefixArgs, ['-n', '15'])

  const normal = resolveQuietWrapper('normal', { platform: 'darwin', probe: () => true })
  assert.equal(normal.prefixCommand, null)
})

test('buildQuietEnv sets worker limit and avoids duplicating max-old-space-size', () => {
  const fresh = buildQuietEnv({}, { workers: 2, maxOldSpaceMb: 2048 })
  assert.equal(fresh.VITEST_MAX_WORKERS, '2')
  assert.equal(fresh.NODE_OPTIONS, '--max-old-space-size=2048')

  const existing = buildQuietEnv(
    { NODE_OPTIONS: '--enable-source-maps --max-old-space-size=4096' },
    { workers: 3, maxOldSpaceMb: 2048 }
  )
  assert.equal(existing.VITEST_MAX_WORKERS, '3')
  assert.equal(existing.NODE_OPTIONS, '--enable-source-maps --max-old-space-size=4096')

  const spec = buildQuietSpawnSpec('node', ['a.mjs'], {
    mode: 'utility',
    platform: 'darwin',
    probe: () => true,
    env: {},
    workers: 2,
    maxOldSpaceMb: 1536
  })
  assert.equal(spec.command, '/usr/sbin/taskpolicy')
  assert.deepEqual(spec.args, ['-d', 'throttle', '-c', 'utility', 'node', 'a.mjs'])
})

test('CLI arg parsers validate quiet and smart flags accurately', () => {
  const quiet = parseQuietArgs(['--utility', '--workers=3', '--max-heap=1024', 'test:gui', '--reporter=dot'])
  assert.equal(quiet.mode, 'utility')
  assert.equal(quiet.workers, 3)
  assert.equal(quiet.maxOldSpaceMb, 1024)
  assert.deepEqual(quiet.rest, ['test:gui', '--reporter=dot'])
  assert.throws(() => parseQuietArgs(['--workers=0']), /Invalid --workers/)

  const smart = parseSmartArgs([
    '--background',
    '--since',
    'origin/develop',
    '--suite=gui,kun',
    '--no-cache',
    'src/main/app.ts',
    '--',
    '-t',
    'smoke'
  ])
  assert.equal(smart.mode, 'background')
  assert.equal(smart.workers, 2)
  assert.equal(smart.since, 'origin/develop')
  assert.equal(smart.useCache, false)
  assert.deepEqual([...smart.suites].sort(), ['gui', 'kun'])
  assert.deepEqual(smart.targets, ['src/main/app.ts'])
  assert.deepEqual(smart.passthrough, ['-t', 'smoke'])
  assert.throws(() => parseSmartArgs(['--suite=invalid']), /Unknown suite/)
})

test('stripComments and extractSpecifiers handle runtime imports, mocks, globs, and ignore type-only imports', () => {
  const source = `
    // import './commented-out'
    /* export * from './block-commented' */
    import { a, type Extra } from './alpha.js'
    import type { IgnoredType } from '@shared/type-only'
    import { type OnlyA, type OnlyB } from '@shared/all-inline-types'
    export type { B } from '@shared/beta'
    export { value } from '@shared/runtime-reexport'
    const url = 'https://example.com/not-a-comment'
    const mod = await import('@renderer/gamma')
    vi.mock('../delta', () => ({}))
    const files = import.meta.glob(['../../locales/*/common.json'])
    const style = new URL('./panel.css', import.meta.url)
    const wf = join(__dirname, '../.github/workflows', 'ci.yml')
  `
  const stripped = stripComments(source)
  assert.ok(stripped.includes('https://example.com/not-a-comment'))
  assert.ok(!stripped.includes('commented-out'))
  assert.ok(!stripped.includes('block-commented'))

  const extracted = extractSpecifiers(source)
  assert.ok(extracted.specifiers.includes('./alpha.js'))
  assert.ok(extracted.specifiers.includes('@shared/runtime-reexport'))
  assert.ok(!extracted.specifiers.includes('@shared/type-only'))
  assert.ok(!extracted.specifiers.includes('@shared/all-inline-types'))
  assert.ok(!extracted.specifiers.includes('@shared/beta'))
  assert.ok(extracted.specifiers.includes('@renderer/gamma'))
  assert.ok(extracted.specifiers.includes('../delta'))
  assert.ok(extracted.specifiers.includes('./panel.css'))
  assert.ok(extracted.globs.includes('../../locales/*/common.json'))
  assert.ok(extracted.dirRefs.includes('../.github/workflows'))
})

test('resolveSpecifier resolves aliases and TypeScript ESM .js specifiers', () => {
  const known = new Set([
    'src/renderer/src/store/chat.ts',
    'src/shared/types.ts',
    'packages/provider-catalog/src/index.ts',
    'kun/src/index.ts',
    'kun/src/loop/step.ts'
  ])
  assert.equal(
    resolveSpecifier('src/renderer/src/app.test.ts', '@renderer/store/chat', known),
    'src/renderer/src/store/chat.ts'
  )
  assert.equal(
    resolveSpecifier('src/main/a.test.ts', '@shared/types', known),
    'src/shared/types.ts'
  )
  assert.equal(
    resolveSpecifier('src/main/a.test.ts', '@kun/provider-catalog', known),
    'packages/provider-catalog/src/index.ts'
  )
  assert.equal(
    resolveSpecifier('kun/tests/smoke.test.ts', '@kun', known),
    'kun/src/index.ts'
  )
  assert.equal(
    resolveSpecifier('kun/src/loop/step.test.ts', './step.js', known),
    'kun/src/loop/step.ts'
  )
})

test('incremental graph, reverse closure, globs, and content-hash cache invalidate accurately', () => {
  const root = mkdtempSync(join(tmpdir(), 'kun-smart-test-'))
  try {
    const write = (rel, content) => {
      const abs = join(root, rel)
      mkdirSync(join(abs, '..'), { recursive: true })
      writeFileSync(abs, content, 'utf8')
      return abs
    }

    write('package-lock.json', '{"lock":1}')
    write('vitest.config.ts', 'export default {}')
    write('kun/package-lock.json', '{"lock":1}')
    write('kun/vitest.config.ts', 'export default {}')
    write('src/shared/leaf.ts', 'export const v = 1\n')
    write('src/renderer/src/mid.ts', "import { v } from '@shared/leaf'\nexport const m = v + 1\n")
    write('src/renderer/src/mid.test.ts', "import { m } from './mid'\nconsole.log(m)\n")
    write('src/renderer/src/locales/en/common.json', '{"hello":"world"}\n')
    write(
      'src/renderer/src/dialog.test.ts',
      "const g = import.meta.glob('./locales/*/common.json')\nconsole.log(g)\n"
    )
    write('kun/src/core.ts', 'export const core = 1\n')
    write('kun/src/core.test.ts', "import { core } from './core.js'\nconsole.log(core)\n")
    write('.github/workflows/ci.yml', 'name: ci\n')
    write('scripts/ci-check.test.cjs', "const d = '../.github/workflows'\nconsole.log(d)\n")
    write('packages/provider-catalog/src/index.ts', 'export const p = 1\n')
    write('src/main/use-pkg.test.ts', "import { p } from '@kun/provider-catalog'\nconsole.log(p)\n")

    const graphCache = join(root, '.cache', 'dep-graph.json')
    const resultCachePath = join(root, '.cache', 'results.json')

    const graph1 = loadOrUpdateGraph(root, graphCache)
    assert.ok(graph1.stats.reparsedCount > 0)

    // Second load with zero edits should reparse 0 files.
    const graph2 = loadOrUpdateGraph(root, graphCache)
    assert.equal(graph2.stats.reparsedCount, 0)

    // Transitive GUI propagation vs direct depth=1 propagation.
    assert.deepEqual(findAffectedTests(graph2, ['src/shared/leaf.ts']).gui, [
      'src/renderer/src/mid.test.ts'
    ])
    assert.deepEqual(findAffectedTests(graph2, ['src/shared/leaf.ts'], {}, { maxDepth: 1 }).gui, [])
    assert.deepEqual(findAffectedTests(graph2, ['src/renderer/src/mid.ts'], {}, { maxDepth: 1 }).gui, [
      'src/renderer/src/mid.test.ts'
    ])
    // Glob asset propagation.
    assert.deepEqual(findAffectedTests(graph2, ['src/renderer/src/locales/en/common.json']).gui, [
      'src/renderer/src/dialog.test.ts'
    ])
    // Kun .js -> .ts propagation.
    assert.deepEqual(findAffectedTests(graph2, ['kun/src/core.ts']).kun, ['kun/src/core.test.ts'])
    // Workflow directory ref propagation.
    assert.deepEqual(findAffectedTests(graph2, ['.github/workflows/ci.yml']).scripts, [
      'scripts/ci-check.test.cjs'
    ])
    // Workspace package propagation to both packages and GUI dependents.
    const pkgAffected = findAffectedTests(graph2, ['packages/provider-catalog/src/index.ts'])
    assert.deepEqual(pkgAffected.packages, ['@kun/provider-catalog'])
    assert.deepEqual(pkgAffected.gui, ['src/main/use-pkg.test.ts'])

    // Result cache hits when unchanged, invalidates when transitive leaf changes.
    const fp1 = computeSuiteFingerprints(root)
    const cache = loadResultCache(resultCachePath)
    const part1 = partitionByCache(
      ['src/renderer/src/mid.test.ts', 'src/renderer/src/dialog.test.ts'],
      (file) => computeClosureHash(graph2, file, fp1.gui),
      cache,
      true
    )
    assert.equal(part1.toRun.length, 2)
    recordPassingFiles(cache, part1.toRun, part1.hashes)
    saveResultCache(resultCachePath, cache, graph2.knownFiles)

    const reloadedCache = loadResultCache(resultCachePath)
    const part2 = partitionByCache(
      ['src/renderer/src/mid.test.ts', 'src/renderer/src/dialog.test.ts'],
      (file) => computeClosureHash(graph2, file, fp1.gui),
      reloadedCache,
      true
    )
    assert.equal(part2.toRun.length, 0)
    assert.equal(part2.cachedSkipped.length, 2)

    // Modify transitive leaf -> mid.test.ts invalidates while dialog.test.ts stays cached.
    const leafAbs = write('src/shared/leaf.ts', 'export const v = 2 // changed\n')
    const future = new Date(Date.now() + 5000)
    utimesSync(leafAbs, future, future)
    const graph3 = loadOrUpdateGraph(root, graphCache)
    assert.equal(graph3.stats.reparsedCount, 1)

    const part3 = partitionByCache(
      ['src/renderer/src/mid.test.ts', 'src/renderer/src/dialog.test.ts'],
      (file) => computeClosureHash(graph3, file, fp1.gui),
      reloadedCache,
      true
    )
    assert.deepEqual(part3.toRun, ['src/renderer/src/mid.test.ts'])
    assert.deepEqual(part3.cachedSkipped, ['src/renderer/src/dialog.test.ts'])

    // Global config edit invalidates all GUI cached entries.
    write('vitest.config.ts', 'export default { test: { css: false } }')
    const fp2 = computeSuiteFingerprints(root)
    assert.notEqual(fp1.gui, fp2.gui)
    const part4 = partitionByCache(
      ['src/renderer/src/dialog.test.ts'],
      (file) => computeClosureHash(graph3, file, fp2.gui),
      reloadedCache,
      true
    )
    assert.deepEqual(part4.toRun, ['src/renderer/src/dialog.test.ts'])
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('classifyTestFile respects live/bench env exclusions', () => {
  assert.equal(classifyTestFile('src/main/engagement/live.test.ts', {}), null)
  assert.equal(
    classifyTestFile('src/main/engagement/live.test.ts', { KUN_ENGAGEMENT_LIVE: '1' }),
    'gui'
  )
  assert.equal(classifyTestFile('kun/src/benchmark/replay-benchmark.test.ts', {}), null)
  assert.equal(
    classifyTestFile('kun/src/benchmark/replay-benchmark.test.ts', { KUN_BENCH: '1' }),
    'kun'
  )
})

test('globToRegExp expands brace groups including nested and preserves literal single braces', () => {
  const localeRe = globToRegExp('src/renderer/src/locales/{hi,ja,ko,ru,th,zh}/{common,settings}.ts')
  assert.equal(localeRe.test('src/renderer/src/locales/zh/common.ts'), true)
  assert.equal(localeRe.test('src/renderer/src/locales/ja/settings.ts'), true)
  assert.equal(localeRe.test('src/renderer/src/locales/en/common.ts'), false)
  assert.equal(localeRe.test('src/renderer/src/locales/zh/other.ts'), false)

  const nestedRe = globToRegExp('a/{b,{c,d}}/*.ts')
  assert.equal(nestedRe.test('a/b/x.ts'), true)
  assert.equal(nestedRe.test('a/d/x.ts'), true)
  assert.equal(nestedRe.test('a/e/x.ts'), false)

  const literalRe = globToRegExp('a/{single}/x.ts')
  assert.equal(literalRe.test('a/{single}/x.ts'), true)
  assert.equal(literalRe.test('a/single/x.ts'), false)
})

test('readPassingFilesFromVitestJsonDir merges per-file passes across partial-failure steps', () => {
  const dir = mkdtempSync(join(tmpdir(), 'kun-vitest-json-'))
  try {
    const repoRoot = join(import.meta.dirname, '..')
    writeFileSync(
      join(dir, 'step-1.json'),
      JSON.stringify({
        testResults: [
          { name: join(repoRoot, 'kun/src/a.test.ts'), status: 'passed', assertionResults: [{}] },
          { name: join(repoRoot, 'kun/src/b.test.ts'), status: 'failed', assertionResults: [{}] },
          { name: join(repoRoot, 'kun/src/empty.test.ts'), status: 'passed', assertionResults: [] }
        ]
      })
    )
    writeFileSync(
      join(dir, 'step-2.json'),
      JSON.stringify({
        testResults: [
          { name: join(repoRoot, 'kun/src/c.test.ts'), status: 'passed', assertionResults: [{}] },
          { name: join(repoRoot, 'kun/src/a.test.ts'), status: 'passed', assertionResults: [{}] }
        ]
      })
    )
    assert.deepEqual(readPassingFilesFromVitestJsonDir(dir).sort(), [
      'kun/src/a.test.ts',
      'kun/src/c.test.ts'
    ])
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('buildQuietNpmScriptArgs caps node --test concurrency without altering other scripts', () => {
  assert.deepEqual(buildQuietNpmScriptArgs('test:packaging', [], 2), [
    'run',
    'test:packaging',
    '--',
    '--test-concurrency=2'
  ])
  assert.deepEqual(buildQuietNpmScriptArgs('test:packaging', ['--test-concurrency=4'], 2), [
    'run',
    'test:packaging',
    '--',
    '--test-concurrency=4'
  ])
  assert.deepEqual(buildQuietNpmScriptArgs('test:gui', [], 2), ['run', 'test:gui'])
})

test('lucide direct-import rewriter maps icons/helpers and preserves types and unknown symbols', () => {
  const map = buildLucideExportMap(`
    export { default as Plus, default as PlusIcon } from './icons/plus.js';
    export { default as X, default as LucideX } from './icons/x.js';
    export { default as createLucideIcon } from './createLucideIcon.js';
  `)
  assert.equal(map.get('Plus'), 'lucide-react/dist/esm/icons/plus.js')
  assert.equal(map.get('createLucideIcon'), 'lucide-react/dist/esm/createLucideIcon.js')

  const typeOnly = "import type { LucideIcon } from 'lucide-react'\n"
  assert.equal(rewriteLucideImports(typeOnly, map), null)

  const mixed = "import { Plus, X as Close, type LucideIcon, icons } from 'lucide-react'\n"
  const rewritten = rewriteLucideImports(mixed, map)
  assert.ok(rewritten?.includes("import Plus from 'lucide-react/dist/esm/icons/plus.js';"))
  assert.ok(rewritten?.includes("import Close from 'lucide-react/dist/esm/icons/x.js';"))
  assert.ok(rewritten?.includes("import { type LucideIcon, icons } from 'lucide-react';"))
})

test('classifyGuiTestFiles creates disjoint tiers and reuses mtime cache', () => {
  const root = mkdtempSync(join(tmpdir(), 'kun-gui-tiers-'))
  try {
    const write = (rel, content) => {
      const abs = join(root, rel)
      mkdirSync(join(abs, '..'), { recursive: true })
      writeFileSync(abs, content, 'utf8')
    }
    write('src/a.test.ts', "import { expect, it } from 'vitest'\nit('ok', () => expect(1).toBe(1))\n")
    write('src/b.test.ts', "import { vi } from 'vitest'\nvi.mock('./x', () => ({}))\n")
    write('src/c.test.ts', "// @vitest-environment jsdom\nimport { it, vi } from 'vitest'\nvi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)\n")
    write('src/d.test.ts', "// @vitest-environment jsdom\nimport { vi } from 'vitest'\nvi.stubGlobal('foo', 1)\n")
    write('src/disk.test.ts', "import '../tests/support/disk-space-test-support'\n")
    write('src/manager.test.ts', 'configureKunManagerDataPlaneForCurrentProcess(manager)\n')
    write('src/runtime.test.ts', 'await createKunServeRuntime(options)\n')
    write('src/shutdown.test.ts', 'await shutdownOwnedProcesses()\n')
    write('src/renderer/src/components/chat/stream-decode.test.ts',
      "// @vitest-environment jsdom\nimport './stream-decode.test.jsx'\n")
    write('src/skip.test.ts', 'export {}\n')

    const cachePath = join(root, 'tiers.json')
    const first = classifyGuiTestFiles(root, cachePath, ['src/skip.test.ts'])
    assert.deepEqual(first, {
      nodeShared: ['src/a.test.ts'],
      nodeIsolated: [
        'src/b.test.ts', 'src/disk.test.ts', 'src/manager.test.ts', 'src/runtime.test.ts', 'src/shutdown.test.ts'
      ],
      jsdomShared: ['src/c.test.ts'],
      jsdomIsolated: ['src/d.test.ts', 'src/renderer/src/components/chat/stream-decode.test.ts']
    })
    const second = classifyGuiTestFiles(root, cachePath, ['src/skip.test.ts'])
    assert.deepEqual(second, first)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})
