import assert from 'node:assert/strict'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { build } from 'esbuild'
import {
  EXTERNAL_PACKAGES,
  EXTERNAL_RUNTIME_MODULES,
  unbundledImports
} from './build-runtime-bundles.mjs'

test('accepts a fully bundled entry output', () => {
  assert.deepEqual(
    unbundledImports({
      imports: [
        { path: 'node:fs', external: true },
        { path: 'zod', external: true },
        { path: '../tui/index.js', external: true, kind: 'dynamic-import' }
      ]
    }),
    []
  )
})

test('rejects emitted runtime files that survived bundling', () => {
  const leftover = unbundledImports({
    imports: [
      { path: './serve.js', external: true },
      { path: 'server/runtime-factory.js', external: false }
    ]
  })
  assert.deepEqual(
    leftover.map((entry) => entry.path),
    ['./serve.js', 'server/runtime-factory.js']
  )
})

test('reports an output with no imports at all as bundled', () => {
  assert.deepEqual(unbundledImports({ imports: [] }), [])
  assert.deepEqual(unbundledImports(undefined), [])
})

test('never flags Node builtins as unbundled files', () => {
  assert.deepEqual(unbundledImports({ imports: [{ path: 'node:sqlite' }] }), [])
})

test('accepts emitted shared split chunks only when explicitly allowlisted', () => {
  const allowed = new Set(['dist/chunks/chunk-ABC123.js'])
  assert.deepEqual(
    unbundledImports({ imports: [{ path: 'dist/chunks/chunk-ABC123.js', external: false }] }, allowed),
    []
  )
  assert.deepEqual(
    unbundledImports({ imports: [{ path: 'dist/chunks/chunk-OTHER.js', external: false }] }, allowed)
      .map((entry) => entry.path),
    ['dist/chunks/chunk-OTHER.js']
  )
})

test('keeps deliberately deferred modules external', () => {
  assert.equal(EXTERNAL_RUNTIME_MODULES.includes('../tui/*'), true)
  assert.equal(EXTERNAL_RUNTIME_MODULES.includes('./agent-cli.js'), true)
  assert.equal(EXTERNAL_RUNTIME_MODULES.includes('./room-cli.js'), true)
})

test('keeps native addons and workspace packages external', () => {
  for (const name of ['better-sqlite3', 'node-pty', 'sharp', '@computer-use/*', '@kun/*']) {
    assert.equal(EXTERNAL_PACKAGES.includes(name), true, name)
  }
})

test('bundled entrypoints read version metadata from the packaged runtime root', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'kun-bundled-version-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const dist = join(root, 'dist')
  const entry = join(dist, 'cli', 'version-probe.mjs')
  const metadata = {
    version: 1,
    serviceVersion: '0.4.8-fixture',
    channel: 'frontier',
    artifactVersion: '0.4.8-fixture-arm64',
    nodeVersion: process.versions.node
  }
  await mkdir(join(dist, 'cli'), { recursive: true })
  await writeFile(join(root, 'package.json'), JSON.stringify({ version: '0.4.8' }))
  await writeFile(join(dist, 'runtime-build.json'), JSON.stringify(metadata))
  await build({
    entryPoints: [fileURLToPath(new URL('../src/version.ts', import.meta.url))],
    outfile: entry,
    bundle: true,
    platform: 'node',
    format: 'esm'
  })

  const version = await import(pathToFileURL(entry).href)
  assert.equal(version.KUN_PACKAGE_VERSION, '0.4.8')
  assert.deepEqual(version.KUN_BUILD_METADATA, metadata)
})
