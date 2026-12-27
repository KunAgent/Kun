import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ActivityStore } from './activity-store.js'
import { projectRuntimeEvent } from './activity-event-projection.js'
import type { RuntimeEvent } from '../contracts/events.js'
import type { RegisterUnit } from '../contracts/activity.js'
import { ChildLauncherSchema } from '../contracts/runtime-event-base.js'

const NOW = '2026-09-01T12:00:00.000Z'

function ev(kind: RuntimeEvent['kind'], threadId: string, extra: Record<string, unknown> = {}): RuntimeEvent {
  return { kind, threadId, seq: 1, timestamp: NOW, ...extra } as RuntimeEvent
}

function makeStore(options: Omit<ConstructorParameters<typeof ActivityStore>[0], 'nowIso'> = {}) {
  return new ActivityStore({ nowIso: () => NOW, ...options })
}

function registerThread(store: ActivityStore, unitId: string, extra: Partial<RegisterUnit> = {}) {
  return store.register({
    unitId,
    kind: 'thread',
    threadId: unitId,
    harnessId: 'kun',
    title: unitId,
    workspace: { path: '/ws', kind: 'local' },
    ...extra
  })
}

describe('activity review facts', () => {
  it('does not mark an ordinary child as awaiting formal review', () => {
    const store = makeStore()
    const row = store.register({
      unitId: 'child', kind: 'worker', threadId: 'child', parentThreadId: 'parent',
      harnessId: 'kun', title: 'Child', workspace: { path: '/ws', kind: 'local' }
    })
    expect(row.reviewRequired).toBe(false)
  })

  it('keeps manager-dispatched quality facts separate from read acknowledgement', () => {
    const store = makeStore()
    store.register({
      unitId: 'worker', kind: 'worker', threadId: 'worker', parentThreadId: 'parent',
      harnessId: 'kun', title: 'Worker', workspace: { path: '/ws', kind: 'worktree' },
      reviewRequired: true, reviewStatus: 'pending'
    })
    store.apply('worker', { acknowledgedAt: NOW, reviewStatus: 'passed' }, 'runtime')
    expect(store.get('worker')).toMatchObject({
      acknowledgedAt: NOW, reviewRequired: true, reviewStatus: 'passed'
    })
  })
})

describe('projectRuntimeEvent', () => {
  const projections: Array<[string, RuntimeEvent, Record<string, unknown>]> = [
    ['turn_queued', ev('turn_queued', 't1'), { mainState: 'initializing' }],
    [
      'turn_started',
      ev('turn_started', 't1', { turnId: 'turn-1' }),
      { mainState: 'working', turnId: 'turn-1', stalled: false }
    ],
    [
      'approval_requested',
      ev('approval_requested', 't1', { status: 'pending' }),
      { mainState: 'waiting', waitingReason: 'approval' }
    ],
    [
      'user_input_requested',
      ev('user_input_requested', 't1', { status: 'pending' }),
      { mainState: 'waiting', waitingReason: 'user_input' }
    ],
    [
      'approval_resolved',
      ev('approval_resolved', 't1', { status: 'allowed' }),
      { mainState: 'working', waitingReason: undefined }
    ],
    [
      'user_input_resolved',
      ev('user_input_resolved', 't1', { status: 'submitted' }),
      { mainState: 'working', waitingReason: undefined }
    ],
    [
      'tool_call_started',
      ev('tool_call_started', 't1', { item: { kind: 'tool_call', toolName: 'read' } }),
      { currentTool: 'read' }
    ],
    ['tool_call_finished', ev('tool_call_finished', 't1'), { currentTool: undefined }],
    [
      'assistant_text_delta',
      ev('assistant_text_delta', 't1', { item: { kind: 'assistant_text', text: 'hello world' } }),
      { lastMessagePreview: 'hello world' }
    ],
    [
      'turn_completed',
      ev('turn_completed', 't1', { turnId: 'turn-1' }),
      { mainState: 'done', lastOutcome: 'completed', turnId: 'turn-1' }
    ],
    [
      'turn_failed',
      ev('turn_failed', 't1', { turnId: 'turn-1' }),
      { mainState: 'failed', lastOutcome: 'failed', turnId: 'turn-1' }
    ],
    [
      'turn_aborted',
      ev('turn_aborted', 't1', { turnId: 'turn-1' }),
      { mainState: 'idle', lastOutcome: 'cancelled', turnId: 'turn-1' }
    ],
    ['thread_updated', ev('thread_updated', 't1', { title: 'Renamed' }), { title: 'Renamed' }],
    [
      'harness_runtime',
      ev('harness_runtime', 't1', { harnessId: 'claude-code' }),
      { harnessId: 'claude-code' }
    ]
  ]

  it.each(projections.map(([name, event, patch]) => [name, event, patch] as const))(
    '%s maps to the patch',
    (_name, event, patch) => {
      expect(projectRuntimeEvent(event)).toEqual([{ unitId: 't1', patch }])
    }
  )

  it('routes child lifecycle events to the child unit only', () => {
    const child = {
      parentThreadId: 'parent-1',
      parentTurnId: 'pturn-1',
      childId: 'child-1',
      childStatus: 'completed' as const,
      childSeq: 3
    }
    expect(projectRuntimeEvent(ev('turn_completed', 'parent-1', { child }))).toEqual([
      {
        unitId: 'child-1',
        patch: {
          parentThreadId: 'parent-1',
          mainState: 'done',
          lastOutcome: 'completed'
        }
      }
    ])
  })

  it('ignores unrelated event kinds', () => {
    expect(projectRuntimeEvent(ev('heartbeat', 't1'))).toEqual([])
    expect(projectRuntimeEvent(ev('assistant_reasoning_delta', 't1'))).toEqual([])
  })

  it('projects task_workspace updates onto the bound unit workspace', () => {
    const event = ev('task_workspace', 'owner-thread', {
      taskWorkspace: {
        workspaceId: 'tws_abc12345',
        unitId: 'worker-1',
        state: 'ready' as const,
        workspace: {
          path: '/tmp/wt',
          sourceRoot: '/repo',
          kind: 'worktree' as const,
          branch: 'kun/task-abc123'
        }
      }
    })
    expect(projectRuntimeEvent(event)).toEqual([
      {
        unitId: 'worker-1',
        patch: {
          workspace: { path: '/tmp/wt', kind: 'worktree', branch: 'kun/task-abc123' }
        }
      }
    ])
  })
})

describe('ActivityStore', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    vi.setSystemTime(Date.parse(NOW))
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  it('auto-registers a thread on turn_started and drives it through a turn', () => {
    const store = makeStore()
    store.record(ev('turn_started', 't1', { turnId: 'turn-1' }))
    expect(store.get('t1')).toMatchObject({
      kind: 'thread',
      state: 'working',
      mainState: 'working',
      turnId: 'turn-1'
    })
    store.record(ev('approval_requested', 't1', { status: 'pending' }))
    expect(store.get('t1')).toMatchObject({ state: 'waiting', waitingReason: 'approval' })
    store.record(ev('approval_resolved', 't1', { status: 'allowed' }))
    expect(store.get('t1')?.state).toBe('working')
    store.record(ev('turn_completed', 't1', { turnId: 'turn-1' }))
    expect(store.get('t1')).toMatchObject({ state: 'done', mainState: 'done', lastOutcome: 'completed' })
  })

  it('fills title and workspace from thread metadata asynchronously', async () => {
    const store = makeStore({
      threadMetadata: async () =>
        ({
          id: 't1',
          title: 'Real title',
          workspace: '/real/ws',
          status: 'idle',
          turns: [], roomContext: { roomId: 'room', kind: 'conversation' }
        }) as never
    })
    store.record(ev('turn_started', 't1'))
    await vi.waitFor(() => {
      expect(store.get('t1')).toMatchObject({
        title: 'Real title', roomId: 'room', metadataPending: undefined,
        workspace: { path: '/real/ws', kind: 'local' }
      })
    })
  })

  it('remaps child events onto the graph-attempt unit row', () => {
    const store = makeStore({
      unitIdForChild: (childId) => (childId === 'child_1' ? 'attempt_1' : undefined)
    })
    store.register({
      unitId: 'attempt_1',
      kind: 'graph-attempt',
      threadId: 'child_1',
      parentThreadId: 'parent_1',
      harnessId: 'claude-code',
      title: 'Research',
      workspace: { path: '/ws/worktrees/a1', kind: 'worktree' }
    })
    store.record(ev('turn_started', 'parent_1', {
      child: {
        childId: 'child_1',
        parentThreadId: 'parent_1',
        childStatus: 'running'
      }
    }))
    expect(store.get('attempt_1')).toMatchObject({ mainState: 'working' })
    expect(store.get('child_1')).toBeUndefined()
  })

  it('ignores writes for unregistered units', () => {
    const store = makeStore()
    store.apply('missing', { mainState: 'done' }, 'runtime')
    expect(store.get('missing')).toBeUndefined()
    store.record(ev('turn_completed', 'missing'))
    expect(store.get('missing')).toBeUndefined()
  })

  it('does not recreate timers or timestamps for late events after removal', () => {
    const store = makeStore({ nowMs: () => 10_000, previewThrottleMs: 2_000 })
    const delta = ev('assistant_text_delta', 't1', { item: { kind: 'assistant_text', text: 'late' } })
    registerThread(store, 't1')
    store.record(delta)
    expect(store.lastEventAt('t1')).toBe(10_000)
    store.clearThread('t1')
    store.record(delta)
    store.record(delta)
    store.record(ev('turn_completed', 'missing'))
    expect(store.memoryStats()).toMatchObject({
      rows: 0, trackedUnits: 0, pendingPreviews: 0, previewTimers: 0
    })
  })

  it('enforces producer authority on mainState', () => {
    const store = makeStore()
    store.register({
      unitId: 'w1',
      kind: 'worker',
      threadId: 'w1',
      harnessId: 'kun',
      title: 'worker',
      workspace: { path: '/w', kind: 'worktree' }
    })
    // A worker callback cannot mark itself done.
    store.apply('w1', { mainState: 'done' }, 'callback')
    expect(store.get('w1')?.mainState).toBe('initializing')
    // But a question wait is allowed through.
    store.apply('w1', { mainState: 'waiting', waitingReason: 'question' }, 'callback')
    expect(store.get('w1')).toMatchObject({ mainState: 'waiting', waitingReason: 'question' })
    // Supplementary fields are always allowed.
    store.apply('w1', { phase: 'verifying', progressNote: 'checking' }, 'callback')
    expect(store.get('w1')).toMatchObject({ phase: 'verifying', progressNote: 'checking' })
  })

  it('rolls children counts into the parent state', () => {
    const store = makeStore()
    registerThread(store, 'p1')
    store.apply('p1', { mainState: 'working' }, 'runtime')
    for (const id of ['c1', 'c2']) {
      store.register({
        unitId: id,
        kind: 'worker',
        threadId: id,
        parentThreadId: 'p1',
        harnessId: 'kun',
        title: id,
        workspace: { path: '/w', kind: 'worktree' }
      })
      store.apply(id, { mainState: 'working' }, 'runtime')
    }
    expect(store.get('p1')?.children).toEqual({ working: 2, waiting: 0, done: 0, failed: 0 })
    // Parent finishes its own turn but children still run: stays working.
    store.apply('p1', { mainState: 'done', lastOutcome: 'completed' }, 'runtime')
    expect(store.get('p1')).toMatchObject({ mainState: 'done', state: 'working' })
    store.apply('c1', { mainState: 'done', lastOutcome: 'completed' }, 'runtime')
    expect(store.get('p1')?.children).toEqual({ working: 1, waiting: 0, done: 1, failed: 0 })
    store.apply('c2', { mainState: 'done', lastOutcome: 'completed' }, 'runtime')
    expect(store.get('p1')?.state).toBe('done')
  })

  it('surfaces a waiting child on the parent', () => {
    const store = makeStore()
    registerThread(store, 'p1')
    store.register({
      unitId: 'c1',
      kind: 'worker',
      threadId: 'c1',
      parentThreadId: 'p1',
      harnessId: 'kun',
      title: 'c1',
      workspace: { path: '/w', kind: 'worktree' }
    })
    store.apply('c1', { mainState: 'waiting', waitingReason: 'question' }, 'callback')
    expect(store.get('p1')?.state).toBe('waiting')
    expect(store.get('p1')?.children.waiting).toBe(1)
  })

  it('throttles assistant deltas to one bump per window and keeps the last text', () => {
    const store = makeStore({ previewThrottleMs: 2_000 })
    let bumps = 0
    registerThread(store, 't1')
    store.subscribe(() => { bumps += 1 })
    for (let i = 0; i < 100; i += 1) {
      vi.setSystemTime(Date.parse(NOW) + i * 10)
      store.record(
        ev('assistant_text_delta', 't1', { item: { kind: 'assistant_text', text: `frag-${i}` } })
      )
    }
    // First delta flushed immediately; the rest coalesce into the timer flush.
    expect(bumps).toBe(1)
    vi.advanceTimersByTime(2_000)
    expect(bumps).toBe(2)
    expect(store.get('t1')?.lastMessagePreview).toBe('frag-99')
  })

  it('preserves normalized heads and exact streaming tails at UTF-16 boundaries', () => {
    for (const text of [' \t\n', '  Kun\n\t 好\u00a0🙂  ', 'x'.repeat(199) + '   next',
      '文'.repeat(199) + '🙌', '🙌' + '文'.repeat(199), ' \n'.repeat(4096) + 'ok']) {
      const item = { kind: 'assistant_text', text }
      const head = text.replace(/\s+/g, ' ').trim().slice(0, 200)
      expect(projectRuntimeEvent(ev('item_completed', 't1', { item }))[0]?.patch.lastMessagePreview)
        .toBe(head || undefined)
      expect(projectRuntimeEvent(ev('assistant_text_delta', 't1', { item }))[0]?.patch.lastMessagePreview)
        .toBe(text.slice(-200))
    }
  })

  it('clears the previous answer when the next turn starts', () => {
    const store = makeStore({ previewThrottleMs: 2_000 })
    registerThread(store, 't1')
    store.record(ev('item_created', 't1', { item: { kind: 'assistant_text', text: '你好，我在。' } }))
    store.record(ev('assistant_text_delta', 't1', { item: { kind: 'assistant_text', text: '旧片段' } }))
    store.record(ev('turn_started', 't1', { turnId: 'turn-2' }))
    expect(store.get('t1')).toMatchObject({ state: 'working', turnId: 'turn-2', lastMessagePreview: '' })
    vi.advanceTimersByTime(2_000)
    expect(store.get('t1')?.lastMessagePreview).toBe('')
    store.record(ev('assistant_text_delta', 't1', { item: { kind: 'assistant_text', text: '新的回答' } }))
    expect(store.get('t1')?.lastMessagePreview).toBe('新的回答')
  })

  it('replaces a pending fragment with the finished assistant message immediately', () => {
    const store = makeStore({ previewThrottleMs: 2_000 })
    registerThread(store, 't1')
    store.record(ev('assistant_text_delta', 't1', { item: { kind: 'assistant_text', text: '你好' } }))
    store.record(ev('assistant_text_delta', 't1', { item: { kind: 'assistant_text', text: '，' } }))
    store.record(ev('item_created', 't1', { item: { kind: 'assistant_text', text: '你好，我在。' } }))
    expect(store.get('t1')?.lastMessagePreview).toBe('你好，我在。')
    vi.advanceTimersByTime(2_000)
    expect(store.get('t1')?.lastMessagePreview).toBe('你好，我在。')
  })

  it('processes a hot delta stream within a generous bound', () => {
    vi.useRealTimers()
    const store = makeStore()
    registerThread(store, 't1')
    const started = Date.now()
    for (let i = 0; i < 10_000; i += 1) {
      store.record(
        ev('assistant_text_delta', 't1', { item: { kind: 'assistant_text', text: `x${i}` } })
      )
    }
    expect(Date.now() - started).toBeLessThan(1_000)
  })

  it('reports resetRequired on epoch mismatch and expired cursors', () => {
    const store = makeStore({ changesCapacity: 4 })
    registerThread(store, 't1')
    const early = store.cursor()
    for (let i = 0; i < 6; i += 1) {
      store.apply('t1', { progressNote: `n${i}` }, 'runtime')
    }
    expect(store.changesSince(early)).toMatchObject({ resetRequired: true, reason: 'cursor_expired' })
    expect(store.changesSince('bogus-cursor')).toMatchObject({
      resetRequired: true,
      reason: 'runtime_epoch_changed'
    })
  })

  it('returns only the latest change per unit', () => {
    const store = makeStore()
    registerThread(store, 't1')
    const cursor = store.cursor()
    store.apply('t1', { mainState: 'working' }, 'runtime')
    store.apply('t1', { mainState: 'done' }, 'runtime')
    const result = store.changesSince(cursor)
    expect(result.resetRequired).toBe(false)
    if (result.resetRequired) return
    expect(result.batch.changes).toHaveLength(1)
    expect(result.batch.changes[0].row).toMatchObject({ mainState: 'done' })
  })

  it('clearThread removes the parent row and its children', () => {
    const store = makeStore()
    registerThread(store, 'p1')
    store.register({
      unitId: 'c1',
      kind: 'worker',
      threadId: 'c1',
      parentThreadId: 'p1',
      harnessId: 'kun',
      title: 'c1',
      workspace: { path: '/w', kind: 'worktree' }
    })
    const cursor = store.cursor()
    store.clearThread('p1')
    expect(store.get('p1')).toBeUndefined()
    expect(store.get('c1')).toBeUndefined()
    const result = store.changesSince(cursor)
    expect(result.resetRequired).toBe(false)
    if (result.resetRequired) return
    expect(result.batch.changes).toEqual([
      { unitId: 'p1', removed: true },
      { unitId: 'c1', removed: true }
    ])
  })

  it('registers child units from child lifecycle events and counts them', () => {
    const store = makeStore()
    registerThread(store, 'p1')
    store.apply('p1', { mainState: 'done' }, 'runtime')
    store.record(
      ev('turn_started', 'p1', {
        child: {
          parentThreadId: 'p1',
          parentTurnId: 'pt-1',
          childId: 'child-1',
          childStatus: 'running',
          childSeq: 1
        }
      })
    )
    expect(store.get('child-1')).toMatchObject({
      kind: 'worker',
      parentThreadId: 'p1',
      state: 'working'
    })
    expect(store.get('p1')?.state).toBe('working')
  })

  it('rebuilds rows from durable thread state on hydrate', async () => {
    const recent = new Date(Date.parse(NOW) - 60_000).toISOString()
    const store = makeStore()
    await store.hydrate({
      list: async () => [{ id: 't-done' }, { id: 't-run' }, { id: 't-old' }, { id: 't-none' }],
      getMetadata: async (id) =>
        (({
          't-done': {
            id: 't-done', title: 'd', workspace: '/w', status: 'idle', updatedAt: recent,
            turns: [{ id: 'turn-1', status: 'completed' }]
          },
          't-run': {
            id: 't-run', title: 'r', workspace: '/w', status: 'running', updatedAt: recent,
            turns: [{ id: 'turn-2', status: 'running' }]
          },
          't-old': {
            id: 't-old', title: 'o', workspace: '/w', status: 'idle',
            updatedAt: '2020-01-01T00:00:00.000Z',
            turns: [{ id: 'turn-3', status: 'completed' }]
          },
          't-none': {
            id: 't-none', title: 'n', workspace: '/w', status: 'idle', updatedAt: recent, turns: []
          }
        })[id] ?? null) as never
    })
    expect(store.get('t-done')).toMatchObject({ mainState: 'done', provenance: 'restored' })
    expect(store.get('t-run')).toMatchObject({ mainState: 'working', provenance: 'restored' })
    expect(store.get('t-old')).toBeUndefined()
    expect(store.get('t-none')).toBeUndefined()
  })

  it('skips summaries older than the hydrate window without reading metadata', async () => {
    const recent = new Date(Date.parse(NOW) - 60_000).toISOString()
    const getMetadata = vi.fn(async (id: string) => ({
      id, title: id, workspace: '/w', status: 'running', updatedAt: recent,
      turns: [{ id: `${id}-turn`, status: 'running' }]
    }) as never)
    const store = makeStore()
    await store.hydrate({
      list: async () => [
        { id: 't-recent', updatedAt: recent },
        { id: 't-stale', updatedAt: '2020-01-01T00:00:00.000Z' }
      ],
      getMetadata
    })
    expect(getMetadata.mock.calls.map(([id]) => id)).toEqual(['t-recent'])
    expect(store.get('t-recent')).toMatchObject({ mainState: 'working' })
  })

  it('clears stalled on the next runtime event', () => {
    const store = makeStore()
    registerThread(store, 't1')
    store.apply('t1', { mainState: 'working' }, 'runtime')
    store.apply('t1', { stalled: true }, 'inferred')
    expect(store.get('t1')?.stalled).toBe(true)
    store.record(ev('tool_call_started', 't1', { item: { kind: 'tool_call', toolName: 'read' } }))
    expect(store.get('t1')?.stalled).toBe(false)
  })

  it('waitForChange resolves early when a change lands', async () => {
    const store = makeStore()
    registerThread(store, 't1')
    const controller = new AbortController()
    const waited = store.waitForChange(controller.signal, 30_000)
    store.apply('t1', { mainState: 'working' }, 'runtime')
    await expect(waited).resolves.toBeUndefined()
  })
})

describe('fast context child source', () => {
  const childEvent = (extra: Record<string, unknown> = {}) =>
    ev('turn_started', 'p1', {
      child: {
        parentThreadId: 'p1',
        parentTurnId: 'pt-1',
        childId: 'child-1',
        childStatus: 'running',
        childSeq: 1,
        ...extra
      }
    })

  it('projects the child launcher onto the child unit patch', () => {
    const [projection] = projectRuntimeEvent(childEvent({ childLauncher: 'fast_context' }))
    expect(projection).toMatchObject({
      unitId: 'child-1',
      patch: { parentThreadId: 'p1', childLauncher: 'fast_context', mainState: 'working' }
    })
  })

  it('omits an absent launcher so a known source survives later events', () => {
    const [projection] = projectRuntimeEvent(childEvent())
    expect(projection?.patch).not.toHaveProperty('childLauncher')
  })

  it('registers a fast context child with its source and keeps it through later events', () => {
    const store = makeStore()
    registerThread(store, 'p1')
    store.record(childEvent({ childLauncher: 'fast_context' }))
    expect(store.get('child-1')).toMatchObject({
      kind: 'worker',
      parentThreadId: 'p1',
      childLauncher: 'fast_context'
    })
    store.record(childEvent({ childStatus: 'completed' }))
    expect(store.get('child-1')).toMatchObject({ childLauncher: 'fast_context', state: 'done' })
  })

  it('leaves ordinary children without a source', () => {
    const store = makeStore()
    registerThread(store, 'p1')
    store.record(childEvent())
    expect(store.get('child-1')?.childLauncher).toBeUndefined()
  })

  it('normalizes the retired explore_agent launcher', () => {
    expect(ChildLauncherSchema.parse('explore_agent')).toBe('fast_context')
    expect(ChildLauncherSchema.parse('delegate_task')).toBe('delegate_task')
  })
})
