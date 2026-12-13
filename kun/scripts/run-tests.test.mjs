import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { classifyKunTestFiles } from './vitest-tiers.mjs'

const contextTest = 'src/adapters/hybrid/hybrid-memory-context.test.ts'
const ordinaryTest = 'src/memory/memory-relation-pagination.test.ts'

// Execute the real routing script in an isolated process. Simulate only ABI
// availability and child launches: never rebuild or replace installed addons.
function route(requested, mismatched = true, shard = '', extraEnv = {}) {
  const runner = new URL('./run-tests.mjs', import.meta.url).href
  const source = `
    import Module, { syncBuiltinESMExports } from 'node:module'
    import cp from 'node:child_process'
    const load = Module._load
    Module._load = function (id, ...args) {
      if (id === 'better-sqlite3') {
        if (${JSON.stringify(mismatched)}) throw new Error('NODE_MODULE_VERSION mismatch')
        return class Database { close() {} }
      }
      if (id === 'electron') return process.execPath
      return load.call(this, id, ...args)
    }
    cp.spawnSync = (executable, args, options) => {
      process.stdout.write(JSON.stringify({
        args: args.slice(2),
        electron: options.env.ELECTRON_RUN_AS_NODE === '1',
        childJsonDir: options.env.KUN_VITEST_JSON_DIR ?? ''
      }) + '\\n')
      return { status: 0 }
    }
    syncBuiltinESMExports()
    process.argv = [process.execPath, 'run-tests.mjs', ...${JSON.stringify(requested)}]
    await import(${JSON.stringify(runner)})
  `
  const result = spawnSync(process.execPath, ['--input-type=module', '--eval', source], {
    encoding: 'utf8',
    env: { ...process.env, ELECTRON_RUN_AS_NODE: '', KUN_TEST_SHARD: shard, KUN_VITEST_JSON_DIR: '', ...extraEnv }
  })
  assert.equal(result.status, 0, result.stderr)
  return result.stdout.trim().split('\n').map((line) => JSON.parse(line))
}

test('full ABI-mismatched run excludes Hybrid context from Node and includes it in Electron', () => {
  const calls = route([])
  assert.equal(calls.length, 3)
  assert.equal(calls[0].electron, false)
  const index = calls[0].args.indexOf(contextTest)
  assert.ok(index > 0)
  assert.equal(calls[0].args[index - 1], '--exclude')
  assert.equal(calls[1].electron, true)
  assert.ok(calls[1].args.includes(contextTest))
  assert.equal(calls[2].electron, true)
  assert.deepEqual(calls[2].args, ['src/manager/large-thread-mutations.test.ts', '--maxWorkers=1'])
})

test('explicit mixed requests keep ordinary tests on Node and route Hybrid context to Electron', () => {
  assert.deepEqual(route([contextTest, ordinaryTest, '--reporter=verbose']), [
    { args: [ordinaryTest, '--reporter=verbose'], electron: false, childJsonDir: '' },
    { args: [contextTest, '--reporter=verbose'], electron: true, childJsonDir: '' }
  ])
})

test('matching Node ABI uses the normal single-run path', () => {
  assert.deepEqual(route([contextTest, ordinaryTest], false), [
    { args: [contextTest, ordinaryTest], electron: false, childJsonDir: '' }
  ])
})

test('an ordinary focused request does not launch Electron', () => {
  assert.deepEqual(route([ordinaryTest]), [{ args: [ordinaryTest], electron: false, childJsonDir: '' }])
})

test('CI shards execute the full ABI-aware plan and isolate large history only on shard one', () => {
  for (const mismatched of [false, true]) {
    const first = route([], mismatched, '1/4')
    const other = route([], mismatched, '2/4')
    assert.equal(first.length, mismatched ? 3 : 2)
    assert.equal(other.length, mismatched ? 2 : 1)
    assert.deepEqual(first.at(-1), {
      args: ['src/manager/large-thread-mutations.test.ts', '--maxWorkers=1'],
      electron: mismatched,
      childJsonDir: ''
    })
    for (const call of other) assert.ok(call.args.includes('--shard=2/4'))
    if (mismatched) {
      assert.equal(other[0].electron, false)
      assert.ok(other[0].args.includes(contextTest))
      assert.equal(other[1].electron, true)
      assert.ok(other[1].args.includes(contextTest))
    }
  }
})

test('KUN_VITEST_JSON_DIR assigns distinct per-step JSON reports and strips child env', () => {
  const dir = mkdtempSync(join(tmpdir(), 'kun-json-route-'))
  try {
    const calls = route([contextTest, ordinaryTest], true, '', { KUN_VITEST_JSON_DIR: dir })
    assert.equal(calls.length, 2)
    assert.ok(calls[0].args.includes(`--outputFile=${join(dir, 'step-1.json')}`))
    assert.ok(calls[1].args.includes(`--outputFile=${join(dir, 'step-2.json')}`))
    assert.equal(calls[0].childJsonDir, '')
    assert.equal(calls[1].childJsonDir, '')

    const withCustomReporter = route([ordinaryTest, '--reporter=dot'], false, '', {
      KUN_VITEST_JSON_DIR: dir
    })
    assert.ok(!withCustomReporter[0].args.includes('--reporter=default'))
    assert.ok(withCustomReporter[0].args.includes('--reporter=json'))
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('classifyKunTestFiles partitions pure tests from mocked/env-mutating and always-isolated files', () => {
  const root = mkdtempSync(join(tmpdir(), 'kun-tiers-'))
  try {
    const write = (rel, content) => {
      const abs = join(root, rel)
      mkdirSync(join(abs, '..'), { recursive: true })
      writeFileSync(abs, content, 'utf8')
    }
    write('src/pure.test.ts', "import { expect, it } from 'vitest'\nit('ok', () => expect(1).toBe(1))\n")
    write('src/mocked.test.ts', "import { vi } from 'vitest'\nvi.mock('node:fs', () => ({}))\n")
    write('tests/env.test.ts', "process.env.FOO = 'bar'\n")
    write('src/manager/large-thread-mutations.test.ts', 'export {}\n')
    write('src/ade/worker.test.ts', "import { makeHarness } from './manager-controls-test-support.js'\n")

    const tiers = classifyKunTestFiles(root, join(root, 'tiers.json'))
    assert.deepEqual(tiers.shared, ['src/pure.test.ts'])
    assert.deepEqual(tiers.isolated, [
      'src/ade/worker.test.ts',
      'src/manager/large-thread-mutations.test.ts',
      'src/mocked.test.ts',
      'tests/env.test.ts'
    ])
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})
