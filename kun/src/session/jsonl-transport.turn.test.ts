import { getEventListeners } from 'node:events'
import { PassThrough } from 'node:stream'
import { setImmediate as tick } from 'node:timers/promises'
import { describe, expect, it, vi } from 'vitest'
import { CodexClient } from '../runtime/codex/codex-client.js'
import { CodexSession } from '../runtime/codex/codex-session.js'
import { PiClient } from '../runtime/pi/pi-client.js'
import { PiSession } from '../runtime/pi/pi-session.js'
import type { HarnessProcess, HarnessProcessExitInfo } from './harness-process.js'
import type { HarnessSessionStartInput, HarnessTurnSink } from './harness-session.js'

// Exercise the real clients and framer. The child can outlive either pipe.
async function start(kind: 'codex' | 'pi', terminalAck = false) {
  const stdin = new PassThrough()
  const stdout = new PassThrough()
  let exit!: (info: HarnessProcessExitInfo) => void
  const proc = { stdin, stdout, exit: new Promise<HarnessProcessExitInfo>(r => { exit = r }) } as unknown as HarnessProcess
  const controller = new AbortController()
  const input: HarnessSessionStartInput = {
    threadId: 'thread', turnId: 'turn', workspacePath: '/repo', harnessId: kind, items: [],
    preparation: { resumed: false } as HarnessSessionStartInput['preparation'], signal: controller.signal
  }
  const unregister = vi.fn()
  const session = kind === 'codex'
    ? new CodexSession(new CodexClient({ process: proc }), 'native', input, { register: () => unregister })
    : new PiSession(new PiClient(proc), 'native', input)
  const sink: HarnessTurnSink = {
    emit: async () => {}, requestApproval: async () => ({ decision: 'cancel' }),
    requestUserInput: async () => ({ answers: {} }), diagnostic: vi.fn()
  }
  const result = vi.fn()
  const run = session.runTurn({
    instructionBlocks: [], userText: 'hello', images: [], attachmentPaths: [], fileReferences: [],
    workspacePath: '/repo', kunPermissionMode: 'ask-for-approval', approvalPolicy: 'on-request'
  }, sink, controller.signal).then(result)
  await tick()
  const request = JSON.parse(stdin.read().toString())
  expect(request.method ?? request.type).toBe(kind === 'codex' ? 'turn/start' : 'prompt')
  const ack = kind === 'codex'
    ? { id: request.id, result: { turn: { id: 't', status: terminalAck ? 'completed' : 'inProgress' } } }
    : { id: request.id, type: 'response', command: 'prompt', success: true, data: { disposition: terminalAck ? 'handled' : 'started' } }
  stdout.write(JSON.stringify(ack) + '\n')
  if (!terminalAck) await tick()
  const complete = kind === 'codex'
    ? { method: 'turn/completed', params: { threadId: 'native', turn: { id: 't', status: 'completed', items: [] } } }
    : { type: 'agent_settled' }
  const check = async (expected: object) => {
    await tick()
    // Assert before exit: otherwise the process fallback masks a hung turn.
    expect(result).toHaveBeenCalledWith(expect.objectContaining(expected))
    await run
    expect(getEventListeners(controller.signal, 'abort')).toHaveLength(0)
    stdout.emit('close')
    exit({ code: 9, signal: null })
    session.detach()
    await tick()
    expect(result).toHaveBeenCalledOnce()
    if (kind === 'codex') expect(unregister).toHaveBeenCalledOnce()
  }
  return { stdout, controller, session, complete, exit, check }
}

describe.each(['codex', 'pi'] as const)('%s acknowledged JSONL turn', kind => {
  it.each(['end', 'error', 'close'])('fails on stdout %s without child exit', async event => {
    const { stdout, check } = await start(kind)
    if (event === 'end') stdout.end()
    else if (event === 'error') stdout.emit('error', new Error('pipe error'))
    else stdout.emit('close')
    await check({ status: 'failed', code: 'harness_crashed' })
  })

  it('preserves a final notification immediately followed by EOF', async () => {
    const { stdout, complete, check } = await start(kind)
    stdout.end(JSON.stringify(complete) + '\n')
    await check({ status: 'completed' })
  })

  it('needs no further events after a terminal acknowledgement', async () => {
    const { stdout, check } = await start(kind, true)
    stdout.emit('close')
    await check({ status: 'completed' })
  })

  it('keeps cancellation when the pipe closes during interrupt', async () => {
    const { stdout, controller, check } = await start(kind)
    controller.abort()
    stdout.end()
    await check({ status: 'cancelled' })
  })

  it('detaches a pending turn without waiting for an exit or leaking its abort listener', async () => {
    const { session, check } = await start(kind)
    session.detach()
    await check({ status: 'cancelled' })
  })

  it('keeps the process exit diagnostic when exit closes the transport', async () => {
    const { exit, check } = await start(kind)
    exit({ code: 17, signal: null })
    await check({ status: 'failed', code: 'harness_crashed', message: expect.stringContaining('code 17') })
  })
})
