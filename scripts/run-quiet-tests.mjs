#!/usr/bin/env node

import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { buildQuietSpawnSpec, npmCommand, runQuietCommand } from './lib/quiet-exec.mjs'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')
const NODE_TEST_SCRIPTS = new Set([
  'test:packaging',
  'test:release-workflows',
  'test:kun:npm',
  'test:avatar-assets',
  'test:file-lines',
  'test:kun:npm-publish',
  'test:kun:npm-registry'
])

export function buildQuietNpmScriptArgs(scriptName, scriptArgs, workers) {
  const effectiveArgs = [...scriptArgs]
  const hasConcurrency = effectiveArgs.some(
    (arg) => arg === '--test-concurrency' || arg.startsWith('--test-concurrency=')
  )
  if (NODE_TEST_SCRIPTS.has(scriptName) && !hasConcurrency && Number.isFinite(workers) && workers >= 1) {
    effectiveArgs.push(`--test-concurrency=${Math.floor(workers)}`)
  }
  return effectiveArgs.length > 0 ? ['run', scriptName, '--', ...effectiveArgs] : ['run', scriptName]
}

function printHelp() {
  process.stdout.write(`Usage: npm run test:quiet -- [options] [npm-script [args...]]

Runs tests with low CPU / disk I/O priority (on macOS Apple Silicon, clamps to
Efficiency cores with throttled disk I/O) and bounded worker concurrency so
other apps stay responsive.

Options:
  -b, --background     Strict background QoS (E-cores + IO throttle, default)
  -u, --utility        Utility QoS (low priority, borrows idle P-cores only)
  --normal             Disable OS QoS clamping (keeps worker/heap limits)
  --workers=<n>        Override VITEST_MAX_WORKERS (default: 2)
  --max-heap=<mb>      Cap Node worker old-space heap in MB (default: 2048)
  --cmd <bin> [args]   Run a raw command instead of an npm script
  -h, --help           Show this help

Examples:
  npm run test:quiet                   # Full npm test on E-cores (2 workers)
  npm run test:quiet -- test:gui       # Full GUI Vitest suite quietly
  npm run test:quiet -- test:kun       # Full Kun suite quietly
  npm run test:quiet -- test:smart     # Smart incremental suite on E-cores
  npm run test:quiet -- --workers=1 test:gui
`)
}

export function parseQuietArgs(argv) {
  let mode = 'background'
  let workers = process.env.VITEST_MAX_WORKERS ? Number.parseInt(process.env.VITEST_MAX_WORKERS, 10) : 2
  let maxOldSpaceMb = 2048
  let rawCmd = false
  let help = false
  const rest = []

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i]
    if (rest.length > 0) {
      rest.push(arg)
      continue
    }
    if (arg === '--') {
      rest.push(...argv.slice(i + 1))
      break
    }
    if (arg === '-h' || arg === '--help') {
      help = true
    } else if (arg === '-b' || arg === '--background') {
      mode = 'background'
    } else if (arg === '-u' || arg === '--utility') {
      mode = 'utility'
    } else if (arg === '--normal') {
      mode = 'normal'
    } else if (arg === '--cmd') {
      rawCmd = true
    } else if (arg.startsWith('--workers=')) {
      const value = Number.parseInt(arg.slice('--workers='.length), 10)
      if (!Number.isFinite(value) || value < 1) throw new Error(`Invalid --workers value: ${arg}`)
      workers = value
    } else if (arg.startsWith('--max-heap=')) {
      const value = Number.parseInt(arg.slice('--max-heap='.length), 10)
      if (!Number.isFinite(value) || value < 256) throw new Error(`Invalid --max-heap value: ${arg}`)
      maxOldSpaceMb = value
    } else {
      rest.push(arg)
    }
  }

  return { mode, workers, maxOldSpaceMb, rawCmd, help, rest }
}

function main() {
  const parsed = parseQuietArgs(process.argv.slice(2))
  if (parsed.help) {
    printHelp()
    return
  }

  let command
  let args
  if (parsed.rawCmd) {
    if (parsed.rest.length === 0) {
      throw new Error('--cmd requires a command to execute')
    }
    ;[command, ...args] = parsed.rest
  } else {
    const scriptName = parsed.rest[0] || 'test'
    const scriptArgs = parsed.rest.slice(1)
    command = npmCommand()
    args = buildQuietNpmScriptArgs(scriptName, scriptArgs, parsed.workers)
  }

  const start = Date.now()
  const displayCmd = `${command} ${args.join(' ')}`
  const preview = buildQuietSpawnSpec(command, args, {
    mode: parsed.mode,
    workers: parsed.workers,
    maxOldSpaceMb: parsed.maxOldSpaceMb
  })
  process.stderr.write(
    `[test:quiet] Starting | QoS=${preview.qosLabel} | workers=${parsed.workers} | heap=${parsed.maxOldSpaceMb}MB | ${displayCmd}\n`
  )
  const result = runQuietCommand(command, args, {
    cwd: ROOT,
    mode: parsed.mode,
    workers: parsed.workers,
    maxOldSpaceMb: parsed.maxOldSpaceMb
  })
  const elapsedSec = ((Date.now() - start) / 1000).toFixed(2)
  process.stderr.write(
    `[test:quiet] Finished in ${elapsedSec}s (exit=${result.status ?? 1})\n`
  )

  if (result.error) throw result.error
  if (result.signal) {
    process.stderr.write(`[test:quiet] Terminated by signal ${result.signal}\n`)
    process.exit(1)
  }
  process.exit(result.status ?? 1)
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  main()
}
