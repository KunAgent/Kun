import { EventEmitter } from 'node:events'
import { PassThrough } from 'node:stream'
import { describe, expect, it, vi } from 'vitest'
import type { SpawnOptions } from '@anthropic-ai/claude-agent-sdk'
import type { SteeringEntry } from '../../contracts/turns.js'
import type { DelegatedSteering } from '../../services/delegated-steering.js'
import { AgentSdkRuntime, type SdkRuntimeDeps } from './agent-sdk-runtime.js'
import type { SdkMessage, SdkQueryInput, SdkQueryResult } from './sdk-protocol.js'

const result: SdkMessage = { type: 'result', subtype: 'success', session_id: 'native', num_turns: 1 }
const image = { mediaType: 'image/png', base64: 'aQ==' }
function fixture(run: (input: SdkQueryInput, index: number) => SdkQueryResult) {
  const abort = new AbortController()
  const queue: SteeringEntry[] = []
  const order: string[] = []
  const calls: SdkQueryInput[] = []
  const listeners = new Set<() => void>()
  const push = (text: string, attachmentIds?: string[]) => {
    queue.push({ text, attachmentIds })
    for (const notify of listeners) notify()
  }
  const steering: DelegatedSteering = {
    subscribe(listener) { listeners.add(listener); return () => listeners.delete(listener) },
    async take() { const entries = queue.splice(0); order.push(...entries.map(e => e.text)); return entries },
    sealIfEmpty() { if (queue.length) return false; order.push('sealed'); return true }
  }
  const deps: SdkRuntimeDeps = {
    handlesProvider: () => true, openDelegatedSteering: () => steering,
    resolveSteeringImages: async () => [image],
    loadTurnContext: async () => ({ workspace: '/ws', approvalPolicy: 'auto', userText: 'first', images: [image], bridgeableTools: [] }),
    recordEvent: async event => { order.push(event.kind) },
    applyAssistantDelta: async () => { order.push('delta') }, applyItem: async () => {},
    saveSessionId: async () => {}, finishTurn: async (_t, _u, status) => { order.push(status) },
    executeKunTool: async () => ({ output: '' }), decideToolApproval: async () => ({ allow: false, message: 'deny' }),
    nextId: prefix => prefix, baseEnv: () => ({}), kunSystemPrompt: () => 'system',
    loadSdk: async () => ({ query(input) { calls.push(input); return run(input, calls.length) },
      createSdkMcpServer: config => ({ type: 'sdk', name: config.name, instance: {} }), tool: () => ({}) })
  }
  const runtime = new AgentSdkRuntime(deps)
  return { run: () => runtime.runTurn('thread', 'turn', abort.signal), abort, calls, deps, listeners, order, push, steering, runtime }
}

function reader(input: SdkQueryInput) {
  if (typeof input.prompt === 'string') throw new Error('not streaming')
  return input.prompt[Symbol.asyncIterator]()
}

describe('Claude SDK live steering', () => {
  it('sends two frames through the installed SDK and reads native context before EOF, with an in-memory CLI', async () => {
    const { query } = await import('@anthropic-ai/claude-agent-sdk')
    const stdin = new PassThrough(), stdout = new PassThrough()
    const child = Object.assign(new EventEmitter(), { stdin, stdout, killed: false, exitCode: null,
      kill() { this.killed = true; stdout.end(); child.emit('exit', 0); return true } })
    const frames: Array<{ priority?: string; uuid?: string; message: { content: unknown[] } }> = []
    const snapshots: unknown[] = []
    let args: string[] = []
    const spawn = (options: SpawnOptions) => { args = options.args; return child }
    const f = fixture(input => query({ ...input, options: { ...input.options, spawnClaudeCodeProcess: spawn } } as Parameters<typeof query>[0]) as unknown as SdkQueryResult)
    f.deps.loadTurnContext = async () => ({ workspace: '/ws', approvalPolicy: 'auto', userText: 'first', bridgeableTools: [],
      contextProfile: { contextWindowTokens: 32000, softThresholdTokens: 24000, hardThresholdTokens: 27000 } })
    f.deps.recordEvent = async event => { if (event.kind === 'context_snapshot') snapshots.push(event) }
    const send = (value: unknown) => stdout.write(JSON.stringify(value) + '\n')
    stdin.on('data', data => {
      const frame = JSON.parse(String(data))
      if (frame.type === 'control_request') {
        const response = frame.request.subtype === 'get_context_usage' ? { totalTokens: 876, maxTokens: 200000 } : {}
        send({ type: 'control_response', response: { subtype: 'success', request_id: frame.request_id, response } })
      } else if (frame.type === 'user') {
        frames.push(frame)
        if (frames.length === 1) f.push('second')
        else { send({ ...frame, isReplay: true }); send(result) }
      }
    })
    try {
      expect(await f.run()).toBe('completed')
      expect(args).toContain('--replay-user-messages')
      expect(frames).toMatchObject([{ message: { content: [{ text: 'first' }] } },
        { priority: 'next', uuid: expect.any(String), message: { content: [{ text: 'second' }] } }])
      expect(snapshots.at(-1)).toMatchObject({ occupancySource: 'agent', estimatedInputTokens: 876, contextWindowTokens: 200000 })
      expect(f.calls).toHaveLength(1)
    } finally { f.abort.abort(); stdout.end() }
  })

  it('streams FIFO into the running query; flushes deltas before user items; only UUID replay acknowledges', async () => {
    const inputs: unknown[] = []
    let eof: Promise<IteratorResult<unknown>> | undefined
    const f = fixture(async function* (input) {
      const stream = reader(input)
      inputs.push((await stream.next()).value)
      yield { type: 'stream_event', event: { type: 'content_block_delta', delta: { type: 'text_delta', text: 'ok' } } }
      f.push('two', ['image']); f.push('three')
      for (let i = 0; i < 2; i++) {
        const entry = (await stream.next()).value as Record<string, unknown>
        inputs.push(entry)
        yield { ...entry, type: 'user', isReplay: true }
      }
      eof = stream.next()
      yield result
    })
    expect(f.runtime.capabilities('p')).toMatchObject({ liveSteering: true, nativeContextTelemetry: true, fork: false })
    await expect(f.run()).resolves.toBe('completed')
    expect(f.calls).toHaveLength(1)
    expect(f.calls[0].options?.extraArgs).toMatchObject({ 'replay-user-messages': null })
    expect(inputs).toMatchObject([
      { message: { content: [{ text: 'first' }, { type: 'image' }] } },
      { priority: 'next', uuid: expect.any(String), message: { content: [{ text: 'two' }, { source: { data: image.base64 } }] } },
      { message: { content: [{ text: 'three' }] } }
    ])
    await expect(eof).resolves.toMatchObject({ done: true })
    expect(f.order.indexOf('delta')).toBeLessThan(f.order.indexOf('two'))
    expect(f.order.slice(-2)).toEqual(['sealed', 'completed'])
    expect(f.listeners.size).toBe(0)
  })

  it('resumes unacknowledged input, then drains a late admission even if the SDK stops reading stdin', async () => {
    const inputs: unknown[] = []
    const f = fixture(async function* (input, n) {
      const stream = reader(input)
      inputs.push((await stream.next()).value)
      if (n === 1) {
        f.push('retry me')
        const user = (await stream.next()).value as Record<string, unknown>
        yield { ...user, type: 'user', isReplay: true, parent_tool_use_id: 'child' }
      } else if (n === 2) f.push('late')
      yield result
    })
    f.deps.getTurnLimits = () => ({ maxSteps: 3 })
    expect(await f.run()).toBe('completed')
    expect(f.calls.map(i => i.options?.resume)).toEqual([undefined, 'native', 'native'])
    expect(f.calls.map(i => i.options?.maxTurns)).toEqual([3, 2, 1])
    expect(inputs.slice(1)).toMatchObject([{ message: { content: [{ text: 'retry me' }] } }, { message: { content: [{ text: 'late' }] } }])
    expect(f.order.filter(item => item === 'retry me')).toHaveLength(1)
  })

  it('wakes a blocked pull on cancel, interrupts once and persists without sending more', async () => {
    const interrupt = vi.fn(async () => {})
    let pending: Promise<IteratorResult<unknown>> | undefined
    const f = fixture(input => Object.assign((async function* (): AsyncGenerator<SdkMessage> {
      const stream = reader(input)
      await stream.next()
      pending = stream.next()
      await Promise.resolve()
      f.push('keep'); f.abort.abort()
      yield await new Promise<SdkMessage>(() => {})
    })(), { interrupt }))
    expect(await f.run()).toBe('aborted')
    await expect(pending).resolves.toMatchObject({ done: true })
    expect(f.order.slice(-3)).toEqual(['keep', 'sealed', 'aborted'])
    expect(f.listeners.size).toBe(0)
    expect(interrupt).toHaveBeenCalledTimes(1)
    expect(f.calls).toHaveLength(1)
  })

  it('rejects a follow-up over the shared step limit instead of silently reporting success', async () => {
    const f = fixture(async function* () { f.push('keep'); yield result })
    f.deps.getTurnLimits = () => ({ maxSteps: 1 })
    expect(await f.run()).toBe('failed')
    expect(f.calls).toHaveLength(1)
    expect(f.order).toContain('keep')
    expect(f.order.indexOf('sealed')).toBeLessThan(f.order.indexOf('failed'))
  })

  it('keeps the follow-up and original images on a rejected resume and drops the stale session id', async () => {
    const prompts: unknown[] = []
    const f = fixture(async function* (input, n) {
      prompts.push((await reader(input).next()).value)
      if (n === 1) { f.push('late', ['second-image']); yield result }
      else if (n === 2) throw new Error('stale session')
      else yield { type: 'result', subtype: 'success' }
    })
    const save = vi.fn(async () => {})
    f.deps.saveSessionId = save
    expect(await f.run()).toBe('completed')
    expect(f.calls.map(c => c.options?.resume)).toEqual([undefined, 'native', undefined])
    expect(prompts[2]).toMatchObject({ message: { content: [{ text: 'first\n\nlate' }, { type: 'image' }, { type: 'image' }] } })
    expect(save).not.toHaveBeenCalled()
  })

  it('cancels a late image lookup without starting another query', async () => {
    const f = fixture(async function* () { f.push('keep', ['id']); yield result })
    f.deps.resolveSteeringImages = () => { f.abort.abort(); return new Promise(() => {}) }
    expect(await f.run()).toBe('aborted')
    expect(f.calls).toHaveLength(1)
    expect(f.order.slice(-3)).toEqual(['keep', 'sealed', 'aborted'])
  })

  it('does not advertise live steering on a host without admission', async () => {
    const f = fixture(async function* () { yield result })
    delete f.deps.openDelegatedSteering
    expect(f.runtime.capabilities('p')?.liveSteering).toBe(false)
    expect(await f.run()).toBe('completed')
    expect(f.calls[0].options?.extraArgs).toBeUndefined()
  })
})
