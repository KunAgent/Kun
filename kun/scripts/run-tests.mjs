import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { fullTestPlan, largeHistoryTest, parseTestShard } from './test-execution-plan.mjs'

const require = createRequire(import.meta.url)

function currentNodeCanLoadSqlite() {
  try {
    const Database = require('better-sqlite3')
    const database = new Database(':memory:')
    database.close()
    return true
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    if (/NODE_MODULE_VERSION|different Node\.js version/i.test(message)) return false
    throw error
  }
}

function resolveElectronExecutable() {
  try {
    const executable = require('electron')
    return typeof executable === 'string' && existsSync(executable) ? executable : null
  } catch {
    return null
  }
}

const vitest = join(dirname(fileURLToPath(import.meta.url)), '..', 'node_modules', 'vitest', 'vitest.mjs')
const doctorFiles = [
  largeHistoryTest,
  'src/adapters/hybrid/hybrid-memory-distillation.test.ts',
  'src/adapters/hybrid/hybrid-memory-context.test.ts',
  'src/adapters/hybrid/hybrid-memory-store.test.ts',
  'src/adapters/hybrid/hybrid-thread-store.test.ts',
  'src/adapters/hybrid/hybrid-thread-workbench.test.ts',
  'src/adapters/hybrid/hybrid-thread-index-write-failure.test.ts',
  'src/adapters/hybrid/hybrid-usage-backfill-sqlite.test.ts',
  'src/memory/memory-store-contract.test.ts',
  'tests/hybrid-store.test.ts',
  'tests/thread-store-doctor.test.ts',
  'tests/thread-store-doctor-race.test.ts',
  'src/manager/usage-query-runner.test.ts',
  'src/manager/remote-thread-workbench.test.ts',
  'src/services/opencode-go-local-quota.test.ts',
  // Memory suites that open the better-sqlite3 index directly.
  'src/adapters/hybrid/hybrid-memory-erasure.test.ts',
  'src/adapters/hybrid/hybrid-legacy-harness-usage.test.ts',
  'src/memory/memory-lifecycle.test.ts',
  'src/memory/memory-lexical-abstention-hybrid.test.ts',
  'src/memory/memory-project-identity.test.ts',
  'src/manager/agent-memory-roundtrip.test.ts',
  'src/manager/memory-relations-manager.test.ts',
  'src/server/memory-managed-runtime.integration.test.ts'
]

const jsonReportDir = process.env.KUN_VITEST_JSON_DIR?.trim() || ''
let jsonStepIndex = 0

function withOptionalJsonReport(args) {
  if (!jsonReportDir) return args
  if (args.some((arg) => arg === '--outputFile' || arg.startsWith('--outputFile='))) return args
  mkdirSync(jsonReportDir, { recursive: true })
  const hasReporter = args.some((arg) => arg === '--reporter' || arg.startsWith('--reporter='))
  const reportPath = join(jsonReportDir, `step-${++jsonStepIndex}.json`)
  return [
    ...args,
    ...(hasReporter ? [] : ['--reporter=default']),
    '--reporter=json',
    `--outputFile=${reportPath}`
  ]
}

function runVitest(executable, args, env = process.env) {
  const finalArgs = withOptionalJsonReport(args)
  // Prevent nested child test processes from writing into the parent's report dir.
  const childEnv = jsonReportDir ? { ...env, KUN_VITEST_JSON_DIR: '' } : env
  const result = spawnSync(executable, [vitest, 'run', ...finalArgs], {
    cwd: process.cwd(),
    env: childEnv,
    stdio: 'inherit'
  })
  if (result.error) throw result.error
  if (result.signal) {
    process.stderr.write(`Kun tests terminated by ${result.signal}.\n`)
    return 1
  }
  return result.status ?? 1
}

const requested = process.argv.slice(2)
// CI uses an environment variable so sharding cannot bypass the ABI-aware plan.
const shard = parseTestShard(process.env.KUN_TEST_SHARD)
if (shard && requested.length > 0) {
  throw new Error('KUN_TEST_SHARD requires the full suite without focused test arguments')
}
if (currentNodeCanLoadSqlite()) {
  if (requested.length > 0) process.exit(runVitest(process.execPath, requested))
  for (const step of fullTestPlan(doctorFiles, false, shard)) {
    const status = runVitest(process.execPath, step.args)
    if (status !== 0) process.exit(status)
  }
  process.exit(0)
}

// The desktop monorepo intentionally installs better-sqlite3 for Electron's
// ABI because Kun runs through ELECTRON_RUN_AS_NODE in production. Keep normal
// and child-process tests on system Node, and run only SQLite-backed doctor
// coverage on Electron Node. A standalone Kun checkout has a Node-ABI install
// and takes the simple path above.
const electron = resolveElectronExecutable()
if (!electron) {
  process.stderr.write(
    'Kun tests require a better-sqlite3 build matching Node, or the parent desktop Electron runtime.\n'
  )
  process.exit(1)
}
const electronEnv = { ...process.env, ELECTRON_RUN_AS_NODE: '1' }

if (requested.length === 0) {
  for (const step of fullTestPlan(doctorFiles, true, shard)) {
    const status = step.runtime === 'electron'
      ? runVitest(electron, step.args, electronEnv)
      : runVitest(process.execPath, step.args)
    if (status !== 0) process.exit(status)
  }
  process.exit(0)
}

const requestedDoctorFiles = requested.filter((arg) => doctorFiles.some((file) => arg.endsWith(file)))
const requestedOptions = requested.filter((arg) => arg.startsWith('-'))
const requestedOtherFiles = requested.filter(
  (arg) => !arg.startsWith('-') && !doctorFiles.some((file) => arg.endsWith(file))
)

if (requestedDoctorFiles.length === 0) {
  process.exit(runVitest(process.execPath, requested))
}
if (requestedOtherFiles.length > 0) {
  const nodeStatus = runVitest(process.execPath, [...requestedOtherFiles, ...requestedOptions])
  if (nodeStatus !== 0) process.exit(nodeStatus)
}
process.exit(runVitest(electron, [...requestedDoctorFiles, ...requestedOptions], electronEnv))
