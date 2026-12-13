import { describe, expect, it, vi } from 'vitest'
import { contextCapacity } from './context-capacity.js'
import { applyRuntimeEvent } from './state-events.js'
import { TuiControllerTurns } from './controller-turns.js'
import type { ContextSnapshotEvent } from '../contracts/events.js'
import type { ThreadProjection } from './state-types.js'

function snapshot(overrides: Partial<ContextSnapshotEvent> = {}): ContextSnapshotEvent {
  return {
    kind: 'context_snapshot',
    seq: 1,
    timestamp: '2026-12-07T00:00:00.000Z',
    threadId: 't1',
    turnId: 'turn_1',
    model: 'swe-2-1-medium',
    stepIndex: 0,
    contextWindowTokens: 262_144,
    softThresholdTokens: 262_144,
    hardThresholdTokens: 262_144,
    estimatedInputTokens: 100_000,
    breakdown: { tools: 0, system: 0, skills: 0, messages: 100_000, other: 0 },
    toolCount: 0,
    activeSkillIds: [],
    contextManagement: 'sdk-managed',
    nativeHistory: 'known',
    occupancySource: 'agent',
    ...overrides
  }
}

describe('TUI contextCapacity threshold and external-agent /compact', () => {
  it('omits compactRatio when an sdk-managed snapshot uses the full window as a placeholder threshold', () => {
    expect(contextCapacity(snapshot())?.compactRatio).toBeUndefined()
    // Codex reports a real auto-compact threshold below the window (~90/95).
    expect(contextCapacity(snapshot({ softThresholdTokens: 248_000 }))?.compactRatio).toBeCloseTo(248_000 / 262_144)
    // Kun-managed snapshots keep their ratio.
    expect(contextCapacity(snapshot({ contextManagement: 'kun-managed', softThresholdTokens: 200_000 }))?.compactRatio).toBeCloseTo(200_000 / 262_144)
  })

  it('merges same-harness harness_session_state and clears stale commands when switching harness', () => {
    const base: ThreadProjection = {
      thread: { id: 't1', turns: [] } as never,
      items: [],
      lastSeq: 0,
      childRuns: [],
      approvalReviews: []
    }
    const afterDevin = applyRuntimeEvent(base, {
      kind: 'harness_session_state', seq: 1, timestamp: '2026-12-07T00:00:00.000Z', threadId: 't1',
      harnessId: 'devin', commands: [{ name: 'compact' }]
    })
    const afterDevinMode = applyRuntimeEvent(afterDevin, {
      kind: 'harness_session_state', seq: 2, timestamp: '2026-12-07T00:00:01.000Z', threadId: 't1',
      harnessId: 'devin', currentModeId: 'smart'
    })
    expect(afterDevinMode.harnessSessionState?.commands).toEqual([{ name: 'compact' }])
    expect(afterDevinMode.harnessSessionState?.currentModeId).toBe('smart')

    const afterCursor = applyRuntimeEvent(afterDevinMode, {
      kind: 'harness_session_state', seq: 3, timestamp: '2026-12-07T00:00:02.000Z', threadId: 't1',
      harnessId: 'cursor', currentModeId: 'agent'
    })
    expect(afterCursor.harnessSessionState?.harnessId).toBe('cursor')
    expect(afterCursor.harnessSessionState?.commands).toBeUndefined()
  })

  it('forwards /compact as a turn for supported external agents and reports unsupported ones cleanly', async () => {
    const makeController = (projection: ThreadProjection) => {
      const compactThread = vi.fn(async () => ({}))
      const submit = vi.fn(async () => {})
      const notify = vi.fn()
      const fake = Object.create(TuiControllerTurns.prototype) as {
        compact(): Promise<void>
        requireProjection: () => ThreadProjection
        client: { compactThread: typeof compactThread }
        submit: typeof submit
        notify: typeof notify
        patch: ReturnType<typeof vi.fn>
        reloadActiveThread: ReturnType<typeof vi.fn>
        fail: ReturnType<typeof vi.fn>
      }
      fake.requireProjection = () => projection
      fake.client = { compactThread }
      fake.submit = submit
      fake.notify = notify
      fake.patch = vi.fn()
      fake.reloadActiveThread = vi.fn(async () => {})
      fake.fail = vi.fn()
      return { fake, compactThread, submit, notify }
    }

    // Devin without hydrated commands yet -> submits /compact
    const devin = makeController({ thread: { id: 't1', harnessId: 'devin', turns: [] } as never, items: [], lastSeq: 0, childRuns: [], approvalReviews: [] })
    await devin.fake.compact()
    expect(devin.submit).toHaveBeenCalledWith('/compact')
    expect(devin.compactThread).not.toHaveBeenCalled()

    // Devin explicitly advertising commands without compact -> refuses cleanly
    const devinNoCompact = makeController({
      thread: { id: 't1', harnessId: 'devin', turns: [] } as never,
      harnessSessionState: { kind: 'harness_session_state', seq: 1, timestamp: '2026-12-07T00:00:00.000Z', threadId: 't1', harnessId: 'devin', commands: [{ name: 'context' }] },
      items: [], lastSeq: 1, childRuns: [], approvalReviews: []
    })
    await devinNoCompact.fake.compact()
    expect(devinNoCompact.submit).not.toHaveBeenCalled()
    expect(devinNoCompact.notify).toHaveBeenCalledWith(expect.stringContaining('does not expose manual /compact'), 'error')

    // Cursor -> refuses cleanly without hitting HTTP 409
    const cursor = makeController({ thread: { id: 't1', harnessId: 'cursor', turns: [] } as never, items: [], lastSeq: 0, childRuns: [], approvalReviews: [] })
    await cursor.fake.compact()
    expect(cursor.compactThread).not.toHaveBeenCalled()
    expect(cursor.submit).not.toHaveBeenCalled()
    expect(cursor.notify).toHaveBeenCalledWith(expect.stringContaining('cursor'), 'error')

    // OpenCode with hydrated compact command -> submits /compact
    const opencode = makeController({
      thread: { id: 't1', harnessId: 'opencode', turns: [] } as never,
      harnessSessionState: { kind: 'harness_session_state', seq: 2, timestamp: '2026-12-07T00:00:00.000Z', threadId: 't1', harnessId: 'opencode', commands: [{ name: 'compact' }] },
      items: [], lastSeq: 2, childRuns: [], approvalReviews: []
    })
    await opencode.fake.compact()
    expect(opencode.submit).toHaveBeenCalledWith('/compact')

    // Codex -> always routes via native RPC turn even when commands list omits compact
    const codex = makeController({ thread: { id: 't1', harnessId: 'codex', turns: [] } as never, items: [], lastSeq: 0, childRuns: [], approvalReviews: [] })
    await codex.fake.compact()
    expect(codex.submit).toHaveBeenCalledWith('/compact')

    // Kun native -> calls compactThread
    const kun = makeController({ thread: { id: 't1', harnessId: 'kun', turns: [] } as never, items: [], lastSeq: 0, childRuns: [], approvalReviews: [] })
    await kun.fake.compact()
    expect(kun.compactThread).toHaveBeenCalledWith('t1')
  })
})
