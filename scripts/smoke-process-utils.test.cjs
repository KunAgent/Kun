'use strict'

const assert = require('node:assert/strict')
const { EventEmitter } = require('node:events')
const test = require('node:test')
const {
  argumentValue,
  poll,
  positiveIntegerArgument,
  releaseChildProcessHandles,
  waitForPortOpen,
  withTimeout
} = require('./lib/smoke-process-utils.cjs')

test('waitForPortOpen accepts both ChildProcess objects and status callback functions', async () => {
  let checks = 0
  await waitForPortOpen(4123, 1000, () => ({ exited: false }), 'Renderer', async () => {
    checks += 1
    return checks >= 2
  })
  assert.equal(checks, 2)

  await assert.rejects(
    () => waitForPortOpen(4123, 1000, () => ({ exited: true }), 'Renderer', async () => true),
    /Renderer exited before port 4123 opened/u
  )

  await waitForPortOpen(4123, 1000, { exitCode: null, signalCode: null }, 'Runtime', async () => true)

  await assert.rejects(
    () => waitForPortOpen(4123, 1000, { exitCode: 1, signalCode: null }, 'Runtime', async () => true),
    /Runtime exited before port 4123 opened/u
  )

  await assert.rejects(
    () => waitForPortOpen(4123, 1000, { exitCode: null, signalCode: 'SIGTERM' }, 'Runtime', async () => true),
    /Runtime exited before port 4123 opened/u
  )
})

test('poll returns truthy results, retries thrown errors, and invokes checkTerminalFailure', async () => {
  let attempts = 0
  const value = await poll(async () => {
    attempts += 1
    if (attempts === 1) throw new Error('transient')
    return attempts === 2 ? { ready: true } : undefined
  }, 1000, 'readiness', { intervalMs: 1 })
  assert.deepEqual(value, { ready: true })

  await assert.rejects(
    () => poll(async () => { throw new Error('boom') }, 25, 'server health', { intervalMs: 5 }),
    /Timed out waiting for server health: boom/u
  )

  let checks = 0
  await assert.rejects(
    () => poll(async () => false, 1000, 'terminal condition', () => {
      checks += 1
      if (checks >= 2) throw new Error('terminal failure')
    }),
    /terminal failure/u
  )
})

test('argumentValue, positiveIntegerArgument, withTimeout, and releaseChildProcessHandles', async () => {
  const argv = ['node', 'script.cjs', '--port', '8080', '--bad', '--next', '--zero', '0']
  assert.equal(argumentValue('--port', argv), '8080')
  assert.equal(argumentValue('--missing', argv), undefined)
  assert.throws(() => argumentValue('--bad', argv), /--bad requires a value/u)

  assert.equal(positiveIntegerArgument('--port', 3000, argv), 8080)
  assert.equal(positiveIntegerArgument('--missing', 3000, argv), 3000)
  assert.throws(() => positiveIntegerArgument('--zero', 3000, argv), /--zero must be a positive integer/u)

  assert.equal(await withTimeout(Promise.resolve('ok'), 100, 'resolving'), 'ok')
  await assert.rejects(
    () => withTimeout(new Promise(() => {}), 15, 'waiting forever'),
    /Timed out while waiting forever/u
  )

  let stdoutDestroyed = false
  let stderrDestroyed = false
  let unrefCalled = false
  const child = Object.assign(new EventEmitter(), {
    stdout: { destroy: () => { stdoutDestroyed = true } },
    stderr: { destroy: () => { stderrDestroyed = true } },
    unref: () => { unrefCalled = true }
  })
  releaseChildProcessHandles(child)
  assert.equal(stdoutDestroyed, true)
  assert.equal(stderrDestroyed, true)
  assert.equal(unrefCalled, true)
})
