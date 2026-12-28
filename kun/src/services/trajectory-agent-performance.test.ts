import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { FileSessionStore } from '../adapters/file/file-session-store.js'
import { InMemoryEventBus } from '../adapters/in-memory-event-bus.js'
import { RuntimeEventRecorder } from './runtime-event-recorder.js'
import { RuntimeEvent } from '../contracts/events.js'
import { AgentPerformanceSchema } from '../contracts/trajectory-agent-performance.js'
import { loadAgentPerformance } from './trajectory-agent-performance.js'

const stamp = (ms: number): string => new Date(1700000000000 + ms).toISOString()
const turn = { id: 'a', harnessId: 'cursor', startedAt: stamp(0), finishedAt: stamp(900), status: 'completed' as const }
const event = (seq: number, kind: string, extra = {}, at = seq * 50) => RuntimeEvent.parse({
  seq, timestamp: stamp(at), threadId: 't', turnId: 'a', kind, ...extra
})
const item = { id: 'm', threadId: 't', turnId: 'a', createdAt: stamp(0), status: 'running' }
const delta = (seq: number, text: string, kind = 'assistant_text') =>
  event(seq, `${kind}_delta`, { item: { ...item, kind, role: 'assistant', text } })
const ready = (seq: number, callId: string) => event(seq, 'tool_call_ready', { toolName: 'read', readyCount: 1, callId })
const finish = (seq: number, callId: string) => event(seq, 'tool_call_finished', {
  item: { ...item, role: 'tool', kind: 'tool_result', status: 'completed', toolName: 'read', toolKind: 'tool_call',
    callId, output: 'secret', isError: false }
})
const session = (seq: number) => event(seq, 'delegated_runtime', {
  harnessId: 'cursor', providerKind: 'cursor-sdk', providerId: 'cursor', phase: 'resumed',
  capabilities: { nativeResume: true, structuredStreaming: true, kunTools: true, externalApproval: false,
    liveSteering: false, nativeContextTelemetry: false, fork: false }
})
function store(events: RuntimeEvent[]) {
  return { highestSeq: async () => events.at(-1)?.seq ?? 0,
    loadEventPage: vi.fn(async () => ({ events, hasMore: false, eventBytes: 0 })) }
}

describe('Agent performance from retained runtime events', () => {
  it('reads the actual recorder and file store after reopening without using the live bus or model traces', async () => {
    const dataDir = await mkdtemp(join(tmpdir(), 'kun-trajectory-performance-'))
    try {
      const eventBus = new InMemoryEventBus()
      const recorder = new RuntimeEventRecorder({ eventBus, sessionStore: new FileSessionStore({ dataDir }),
        allocateSeq: id => eventBus.allocateSeq(id), nowIso: () => stamp(0) })
      for (const entry of [event(1, 'turn_started'), session(2), ready(3, 'read'), finish(4, 'read'),
        delta(5, 'secret'), event(6, 'turn_completed')]) await recorder.record(entry)
      const result = await loadAgentPerformance(new FileSessionStore({ dataDir }), 't', [turn])
      expect(result).toMatchObject({ partial: false, runs: [{ startupMs: 100, firstTextMs: 250, toolWaitMs: 50, totalMs: 900 }] })
      expect(JSON.stringify(result)).not.toContain('secret')
    } finally {
      await rm(dataDir, { recursive: true, force: true })
    }
  })

  it('separates delegation, first visible text, concurrent tool waits and wall time without counting reasoning or duplicates', async () => {
    const source = store([event(1, 'turn_started'), session(2), delta(3, 'secret', 'assistant_reasoning'), delta(4, ' '),
      ready(5, 'a'), ready(6, 'b'), finish(7, 'a'), finish(7, 'a'), finish(8, 'b'), delta(9, 'secret'),
      ready(10, 'c'), finish(11, 'c'), event(12, 'turn_completed')])
    const data = AgentPerformanceSchema.parse(await loadAgentPerformance(source, 't', [turn]))
    expect(data).toMatchObject({ partial: false, runs: [{ harnessId: 'cursor', startupMs: 100, firstTextMs: 450,
      toolWaitMs: 200, totalMs: 900, session: 'resumed', recovery: null }] })
    expect(JSON.stringify(data)).not.toContain('secret')
    expect(source.loadEventPage).toHaveBeenCalledWith('t', expect.objectContaining({ maxEvents: 2048, maxBytes: 4194304 }))
  })

  it('does not guess on gaps, missing pairs, invalid timestamps, missing text or unfinished turns', async () => {
    const source = store([event(1, 'turn_started'), ready(2, 'open'), event(3, 'turn_failed', { code: 'startup_failed', message: 'secret' })])
    const result = await loadAgentPerformance(source, 't', [{ ...turn, status: 'failed', finishedAt: stamp(-1) }])
    expect(result.runs[0]).toMatchObject({ failureCode: 'startup_failed', startupMs: null, firstTextMs: null, toolWaitMs: null, totalMs: null })
    expect(JSON.stringify(result)).not.toContain('secret')
    const gap = store([event(1, 'turn_started'), delta(3, 'late')])
    expect(await loadAgentPerformance(gap, 't', [{ ...turn, status: 'running' }])).toMatchObject({
      partial: true, runs: [{ firstTextMs: null, totalMs: null }]
    })
  })

  it.each([['harness_continuation_failed', 'continuationFailed'], ['harness_session_recreated', 'recreated'],
    ['harness_session_recreation_failed', 'recreationFailed']])('reports %s independently from the terminal outcome', async (kind, recovery) => {
    const failure = { stage: 'session/load', code: 'lost', message: 'secret', detailsAvailable: false, connectionClosed: true }
    const data = await loadAgentPerformance(store([event(1, 'turn_started'), event(2, kind, {
      harnessId: 'opencode', providerKind: 'acp', reason: 'native_state_unavailable', previousSession: { generation: 1 }, failure
    }), event(3, 'turn_completed')]), 't', [{ ...turn, harnessId: 'opencode' }])
    expect(data.runs[0]).toMatchObject({ status: 'completed', recovery, recoveryStage: 'session/load' })
    expect(JSON.stringify(data)).not.toContain('secret')
  })

  it('keeps real zeroes, restart evidence and aborted runs; excludes native, queued and unknown owners', async () => {
    const source = store([])
    source.loadEventPage.mockRejectedValue(new Error('no replay'))
    const data = await loadAgentPerformance(source, 't', [{ ...turn, harnessId: 'kun' }, { ...turn, harnessId: undefined },
      { ...turn, status: 'queued' }, { ...turn, status: 'aborted', finishedAt: stamp(0), interruptedResume: { sourceTurnId: 'old' } }])
    expect(data).toMatchObject({ partial: true, runs: [{ status: 'aborted', recovery: 'restart', totalMs: 0, startupMs: null }] })
  })
})
