// Offline regression gate. No Manager launch against a user profile, distribution
// build, package installation, activation or deletion of migration candidates.
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'

const { values: { stress } } = parseArgs({ options: { stress: { type: 'boolean', default: false } } })
const [major, minor] = process.versions.node.split('.').map(Number)
if (major < 22 || (major === 22 && minor < 19)) throw new Error('Use Node >=22.19 with matching native dependencies')
const root = fileURLToPath(new URL('../../', import.meta.url))
const kun = join(root, 'kun')
const crate = join(root, 'native/service-manager/storage')
const scratch = mkdtempSync(join(tmpdir(), 'kun-stability-check-'))
const locked = ['--locked', '--offline']
const size = stress ? ['--stress'] : []
const report = {
  version: 1, scope: 'offline', stress, startedAt: new Date().toISOString(),
  platform: process.platform, arch: process.arch, node: process.version,
  checks: [], skipped: [], ok: false
}

function run(name, cwd, command, args, capture = false) {
  console.error(`[stability] ${name}`)
  const check = { name, ok: false }
  report.checks.push(check)
  const start = performance.now()
  const result = spawnSync(command, args, {
    cwd, encoding: 'utf8', windowsHide: true, timeout: 900_000, maxBuffer: 16 * 1024 ** 2,
    stdio: ['ignore', capture ? 'pipe' : 2, 2], env: { ...process.env, NO_COLOR: '1', CARGO_NET_OFFLINE: 'true' }
  })
  check.elapsedMs = Math.round(performance.now() - start)
  if (result.error) throw result.error
  if (result.status !== 0) {
    if (capture && result.stdout) console.error(result.stdout.slice(-3000))
    throw new Error(`${name} failed (${result.signal ?? result.status})`)
  }
  const output = capture ? JSON.parse(result.stdout) : undefined
  check.ok = true
  return output
}
const node = (name, args, cwd = root, capture = false) => run(name, cwd, process.execPath, args, capture)
const example = (name, args) => run(name, crate, 'cargo', [
  'run', ...locked, '--release', '--example', name, '--', ...args
], true)
function tests(name, cwd, filters) {
  const path = join(scratch, `${name}.json`)
  // Keep failing cases and stack traces in the log even when the JSON
  // report is removed by the scratch cleanup after a nonzero exit.
  node(name, ['node_modules/vitest/vitest.mjs', 'run', ...filters, '--maxWorkers=2',
    '--reporter=minimal', '--reporter=json', `--outputFile.json=${path}`], cwd)
  const result = JSON.parse(readFileSync(path, 'utf8'))
  assert(result.success && result.numPassedTests > 0 && result.numFailedTests === 0, `${name}: incomplete test run`)
  report[name] = { passed: result.numPassedTests, skipped: result.numPendingTests, todo: result.numTodoTests }
}

try {
  node('line-limit', ['scripts/check-file-lines.mjs'])
  node('main-dependencies', ['scripts/check-main-eager-deps.mjs'])
  node('lint', ['node_modules/eslint/bin/eslint.js', '--quiet', 'src', 'kun/src', 'eslint.config.js',
    'scripts/eslint-rules/native-storage-access.mjs', 'scripts/benchmarks/*.mjs'])
  node('kun-types', ['node_modules/typescript/bin/tsc', '--noEmit', '-p', 'tsconfig.json'], kun)
  node('main-types', ['node_modules/typescript/bin/tsc', '--noEmit', '-p', 'tsconfig.node.json'])
  tests('kun', kun, [
    'src/manager/', 'src/cli/serve-crash-handlers', 'src/cli/live-process-log', 'src/cli/serve-shutdown',
    'src/session/', 'src/runtime/pi/', 'src/runtime/codex/', 'src/adapters/file/file-session',
    'src/adapters/file/file-thread-store', 'src/adapters/file/account-notes/', 'src/adapters/hybrid/',
    'src/adapters/tool/mcp-', 'src/adapters/tool/lsp-', 'src/adapters/tool/builtin-bash',
    'src/adapters/tool/output-accumulator', 'src/services/background-shell', 'src/remote/workboard/',
    'src/server/native-store-boundary', 'src/server/runtime-data-dir-', 'src/server/runtime-factory-storage',
    'src/services/thread-snapshot', 'src/rooms/room-store-sqlite', 'src/memory/', 'src/history/',
    'src/services/runtime-migration-history-references', 'src/adapters/file/jsonl-file-access',
    'src/services/turn-service.history-compaction', 'src/loop/compaction-history', 'tests/builtin-tools.test.ts',
    'src/ade/check-runner', 'src/process/verification-', 'src/adapters/tool/builtin-verify-tool',
    'src/adapters/tool/verification-admission', 'src/runtime/acp/acp-client-host',
    'src/harness/harness-metadata-process-env', 'src/tui/session/', 'src/tui/operations.test.ts'
  ])
  tests('desktop', root, [
    'src/main/native-store-boundary', 'src/shared/native-storage-access', 'src/shared/electron-process-boundaries',
    'src/main/daily-notes/dida365/', 'src/main/runtime-data-dir-', 'src/main/services/storage-cleanup/',
    'src/main/storage-relocation/', 'src/main/kun-runtime-supervisor', 'src/main/macos-dmg-install',
    'src/main/main-runtime-startup', 'src/main/runtime-sse-ipc', 'src/main/remote/remote-access-service',
    'src/main/runtime/sse-frame-scanner', 'src/main/terminal/'
  ])
  run('rustfmt', crate, 'cargo', ['fmt', '--check'])
  run('clippy', crate, 'cargo', ['clippy', ...locked, '--all-targets', '--', '-D', 'warnings'])
  run('rust-tests', crate, 'cargo', ['test', ...locked])
  report.contract = node('storage-contract', ['scripts/benchmarks/storage-contract.mjs'], root, true)
  assert(report.contract.historyRestored && report.contract.memoryRestored, 'missing restore proof')
  assert.equal(report.contract.domainCopies, 4)
  assert.equal(report.contract.manager.version, 5)
  assert.equal(report.contract.manager.staleRenewalsRejected, 2)
  assert(report.contract.matched.includes('manager'))
  report.runtime = node('runtime', ['scripts/benchmarks/stability.mjs', ...size,
    `--runs=${stress ? 3 : 1}`], root, true)
  assert.equal(report.runtime.failures, 0)
  // Reject a successful but incomplete run (for example a lost --stress
  // argument or filtered-out workload). Latency budgets also live in scale.rs.
  for (const name of ['history', 'leases', 'mcp', 'shell']) {
    const samples = report.runtime.samples.filter(s => s.name === name && s.ok)
    assert.equal(samples.length, stress ? 3 : 1, `incomplete ${name} samples`)
    for (const { metrics } of samples) {
      if (name === 'mcp') assert.equal(metrics.stderrBytes, 10 * 1024 ** 2)
      if (name === 'shell') assert.equal(metrics.verifiedBytes, (stress ? 500 : 8) * 1024 ** 2)
      if (name === 'leases') assert.equal(metrics.activeTurns, stress ? 256 : 32)
    }
  }
  report.scale = example('scale', size)
  const scale = report.scale
  assert.equal(scale.stress, stress)
  assert.equal(scale.activeLeases, 256)
  if (stress) {
    assert.deepEqual([scale.threads, scale.items, scale.pageSize, scale.pages, scale.renewals],
      [20000, 500000, 50, 10000, 25600])
  }
  const rounds = stress ? 1000 : 10
  report.crash = example('crash', [String(rounds)])
  assert.equal(report.crash.rounds, rounds)
  assert.equal(report.crash.reservationChecks, rounds)
  assert(report.crash.confirmed >= rounds && report.crash.interruptedBeforeLastWrite > 0)
  assert.equal(report.crash.lost, 0)
  assert.equal(report.crash.integrityFailures, 0)
  if (process.platform === 'win32') {
    report.skipped.push('UDS paging: Windows Named Pipe parity not verified')
    if (stress) throw new Error(report.skipped[0])
  } else {
    report.pages = []
    for (let i = 0; i < (stress ? 3 : 1); i++) {
      const page = node(`pages-${i + 1}`, ['scripts/benchmarks/storage-contract.mjs', '--pages', ...size], root, true)
      report.pages.push(page)
      assert(page.scopeProbes > 0 && page.bytes > 0 && Number.isFinite(page.totalSpeedup))
      if (stress) assert(page.records === 100000 && page.pages === 100 && page.items === 5000)
    }
    if (stress) {
      const times = report.pages.map(p => p.totalSpeedup).sort((a, b) => a - b)
      report.pageMedianSpeedup = times[1]
      assert(times[1] >= 100, '100-page median speedup below offline performance target')
    }
  }
  report.ok = true
} catch (error) {
  report.failure = error.message
  console.error(error)
  process.exitCode = 1
} finally {
  rmSync(scratch, { recursive: true, force: true })
  console.log(JSON.stringify(report, null, 2))
}
