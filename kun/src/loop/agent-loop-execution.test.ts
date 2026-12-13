import { afterEach, describe, expect, it, vi } from 'vitest'
import { InMemoryEventBus } from '../adapters/in-memory-event-bus.js'
import { InMemorySessionStore } from '../adapters/in-memory-session-store.js'
import { InMemoryThreadStore } from '../adapters/in-memory-thread-store.js'
import { LocalToolHost } from '../adapters/tool/local-tool-host.js'
import { createImmutablePrefix } from '../cache/immutable-prefix.js'
import { createThreadRecord } from '../domain/thread.js'
import type { ModelClient, ModelStreamChunk } from '../ports/model-client.js'
import { SequentialIdGenerator } from '../ports/id-generator.js'
import { RuntimeEventRecorder } from '../services/runtime-event-recorder.js'
import { TurnService } from '../services/turn-service.js'
import { UsageService } from '../services/usage-service.js'
import { AgentLoop } from './agent-loop.js'
import { ContextCompactor } from './context-compactor.js'
import { InflightTracker } from './inflight-tracker.js'
import { SteeringQueue } from './steering-queue.js'

afterEach(() => {
  vi.useRealTimers()
})

async function flushIoUntil(predicate: () => boolean, maxTicks = 200, maxWaitMs = 2_000): Promise<void> {
  for (let tick = 0; tick < maxTicks; tick += 1) {
    if (predicate()) return
    await new Promise<void>((resolve) => setImmediate(resolve))
  }
  const deadline = Date.now() + maxWaitMs
  while (Date.now() < deadline) {
    if (predicate()) return
    // setInterval is not faked by vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] }).
    await new Promise<void>((resolve) => {
      const timer = setInterval(() => {
        clearInterval(timer)
        resolve()
      }, 5)
    })
  }
  if (predicate()) return
  throw new Error('timed out waiting for predicate')
}

function createGraphDisconnectHarness(
  suspension: 'graph_terminal' | 'pending_steering',
  failAttempts = Number.POSITIVE_INFINITY
) {
  let attempts = 0
  let suspendCalls = 0
  const model: ModelClient = {
    provider: 'test',
    model: 'disconnect-model',
    async *stream(): AsyncIterable<ModelStreamChunk> {
      attempts += 1
      if (attempts <= failAttempts) {
        yield {
          kind: 'error',
          code: 'stream_disconnected',
          message: 'stream closed before response.completed'
        }
        return
      }
      yield { kind: 'assistant_text_delta', text: 'recovered answer' }
      yield { kind: 'completed', stopReason: 'stop' }
    }
  }
  const sessionStore = new InMemorySessionStore()
  const threadStore = new InMemoryThreadStore()
  const eventBus = new InMemoryEventBus()
  const inflight = new InflightTracker()
  const steering = new SteeringQueue()
  const ids = new SequentialIdGenerator()
  const nowIso = () => '2026-12-08T00:00:00.000Z'
  const events = new RuntimeEventRecorder({
    eventBus,
    sessionStore,
    allocateSeq: (threadId) => eventBus.allocateSeq(threadId),
    nowIso
  })
  const compactor = new ContextCompactor()
  const turns = new TurnService({
    threadStore,
    sessionStore,
    events,
    inflight,
    steering,
    compactor,
    ids,
    nowIso
  })
  vi.spyOn(turns, 'suspendGraphLeadTurn').mockImplementation(async () => {
    suspendCalls += 1
    if (attempts > failAttempts) return 'not_graph'
    return suspension
  })
  const loop = new AgentLoop({
    threadStore,
    sessionStore,
    approvalGate: { request: async () => 'allow' } as never,
    userInputGate: {} as never,
    model,
    toolHost: new LocalToolHost({ tools: [] }),
    usage: new UsageService(),
    events,
    turns,
    inflight,
    steering,
    compactor,
    prefix: createImmutablePrefix({ systemPrompt: 'test system prompt' }),
    ids,
    nowIso,
    disableWallTimeLimit: true
  })
  return {
    threadStore,
    turns,
    loop,
    getAttempts: () => attempts,
    getSuspendCalls: () => suspendCalls
  }
}

describe('AgentLoopExecution recoverable graph stream retries', () => {
  it.each(['graph_terminal', 'pending_steering'] as const)(
    'bounds retries to 3 with exponential backoff and fails once exhausted (%s)',
    async (suspension) => {
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
      const h = createGraphDisconnectHarness(suspension)
      await h.threadStore.upsert(createThreadRecord({
        id: `thr_${suspension}`,
        title: suspension,
        workspace: '/tmp/workspace',
        model: 'disconnect-model'
      }))
      const started = await h.turns.startTurn({
        threadId: `thr_${suspension}`,
        request: { prompt: 'synthesize', model: 'disconnect-model' }
      })

      const running = h.loop.runTurn(`thr_${suspension}`, started.turnId)
      await flushIoUntil(() => h.getSuspendCalls() === 1)
      expect(h.getAttempts()).toBe(1)

      await vi.advanceTimersByTimeAsync(249)
      expect(h.getAttempts()).toBe(1)
      await vi.advanceTimersByTimeAsync(1)
      await flushIoUntil(() => h.getSuspendCalls() === 2)
      expect(h.getAttempts()).toBe(2)

      await vi.advanceTimersByTimeAsync(499)
      expect(h.getAttempts()).toBe(2)
      await vi.advanceTimersByTimeAsync(1)
      await flushIoUntil(() => h.getSuspendCalls() === 3)
      expect(h.getAttempts()).toBe(3)

      await vi.advanceTimersByTimeAsync(999)
      expect(h.getAttempts()).toBe(3)
      await vi.advanceTimersByTimeAsync(1)
      await flushIoUntil(() => h.getSuspendCalls() === 4)
      expect(h.getAttempts()).toBe(4)

      await expect(running).resolves.toBe('failed')
      expect(h.getAttempts()).toBe(4)
    }
  )

  it('aborts promptly while waiting in recoverable stream retry backoff', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const h = createGraphDisconnectHarness('graph_terminal')
    await h.threadStore.upsert(createThreadRecord({
      id: 'thr_abort_backoff',
      title: 'abort backoff',
      workspace: '/tmp/workspace',
      model: 'disconnect-model'
    }))
    const started = await h.turns.startTurn({
      threadId: 'thr_abort_backoff',
      request: { prompt: 'synthesize', model: 'disconnect-model' }
    })

    const running = h.loop.runTurn('thr_abort_backoff', started.turnId)
    await flushIoUntil(() => h.getSuspendCalls() === 1)
    expect(h.getAttempts()).toBe(1)
    h.turns.abortTurnExecution(started.turnId)
    await expect(running).resolves.toBe('aborted')
    expect(h.getAttempts()).toBe(1)
  })

  it('completes when a retry succeeds within the retry budget', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const h = createGraphDisconnectHarness('graph_terminal', 2)
    await h.threadStore.upsert(createThreadRecord({
      id: 'thr_recover',
      title: 'recover',
      workspace: '/tmp/workspace',
      model: 'disconnect-model'
    }))
    const started = await h.turns.startTurn({
      threadId: 'thr_recover',
      request: { prompt: 'synthesize', model: 'disconnect-model' }
    })

    const running = h.loop.runTurn('thr_recover', started.turnId)
    await flushIoUntil(() => h.getSuspendCalls() === 1)
    await vi.advanceTimersByTimeAsync(250)
    await flushIoUntil(() => h.getSuspendCalls() === 2)
    await vi.advanceTimersByTimeAsync(500)
    await expect(running).resolves.toBe('completed')
    expect(h.getAttempts()).toBe(3)
  })
})
