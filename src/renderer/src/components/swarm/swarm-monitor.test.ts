import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { graphRuntimeClient } from '../../graph/graph-runtime-client'
import { receiveGraphRuntimeEvent, useGraphStore } from '../../graph/graph-store'
import { useActivityStore } from '../../store/activity-store'
import type { ActivityRow } from '@shared/activity-row'
import type { GraphRun } from '../../graph/graph-types'
import { graphTestCorrection, graphTestRun } from '../chat/composer-tray/graph-tray-test-fixtures'
import { createSwarmMonitor } from './swarm-monitor'
import { currentSwarm, swarmId } from './swarm-tree'

const original = useGraphStore.getState()
const originalActivity = useActivityStore.getState()
const tick = (ms = 0) => vi.advanceTimersByTimeAsync(ms)
function swarm(id = 'run_1', threadId = 'thread_1') {
  const run = graphTestRun({ id, threadId })
  run.plans[0]!.goal = '/swarm trace the render path'
  return run
}
function summary(run: GraphRun) {
  const { id, threadId, status, createdAt } = run
  return { id, threadId, status, createdAt, goal: run.plans[0]!.goal }
}

let monitor: ReturnType<typeof createSwarmMonitor>
let stop: () => void
function start(...ids: string[]) {
  monitor.list(ids)
  stop = monitor.start()
  return tick()
}

beforeEach(() => {
  vi.useFakeTimers()
  monitor = createSwarmMonitor()
  useGraphStore.setState({ threadId: 'other', threadEventSeq: 37, syncStatus: 'live', refreshThread: vi.fn() })
  vi.spyOn(graphRuntimeClient, 'listRunSummaries').mockResolvedValue([])
  vi.spyOn(graphRuntimeClient, 'listDrafts').mockResolvedValue([])
  vi.spyOn(graphRuntimeClient, 'getRun').mockResolvedValue(swarm())
  vi.spyOn(graphRuntimeClient, 'delegationDiagnostics').mockResolvedValue({ enabled: true, active: 0, childRuns: [] })
})

afterEach(() => {
  stop?.()
  useGraphStore.setState(original, true)
  useActivityStore.setState(originalActivity, true)
  vi.restoreAllMocks()
  vi.useRealTimers()
})

describe('Swarm sidebar monitor', () => {
  it('discovers a queued background start without an event, replacing the older delivery', async () => {
    const old = swarm('old')
    old.status = 'completed'
    const run = swarm('next')
    run.createdAt = '2026-10-01T00:00:00Z'
    vi.mocked(graphRuntimeClient.listRunSummaries).mockResolvedValueOnce([summary(old)])
      .mockResolvedValue([summary(old), summary(run)])
    vi.mocked(graphRuntimeClient.getRun).mockResolvedValueOnce(old).mockResolvedValue(run)
    await start('other', run.threadId)
    expect(monitor.store.getState().get(run.threadId)).toMatchObject({ run: { id: old.id } })
    await tick(30_000)
    expect(monitor.store.getState().get(run.threadId)).toMatchObject({ run: { id: run.id } })
    expect(graphRuntimeClient.getRun).toHaveBeenCalledTimes(2)
    expect(useGraphStore.getState()).toMatchObject({ threadId: 'other', threadEventSeq: 37 })
  })

  it('coalesces creation and start hints, then refreshes on terminal events without touching foreground SSE', async () => {
    const run = swarm()
    await start('other', run.threadId)
    vi.mocked(graphRuntimeClient.listRunSummaries).mockResolvedValue([summary(run)])
    const event = (type: string, graphSeq: number) => receiveGraphRuntimeEvent({
      version: 1, threadId: run.threadId, runId: run.id, graphSeq, event: { type, payload: {} }
    })
    event('run_created', 1)
    event('run_status_changed', 2)
    await tick(250)
    expect(graphRuntimeClient.listRunSummaries).toHaveBeenLastCalledWith(run.threadId)
    expect(graphRuntimeClient.getRun).toHaveBeenCalledOnce()
    const done = { ...run, status: 'completed' as const, lastEventSeq: 10 }
    vi.mocked(graphRuntimeClient.listRunSummaries).mockResolvedValue([summary(done)])
    vi.mocked(graphRuntimeClient.getRun).mockResolvedValue(done)
    event('run_status_changed', 10)
    await tick(250)
    expect(monitor.store.getState().get(run.threadId)).toMatchObject({ run: { status: 'completed' } })
    expect(useGraphStore.getState().refreshThread).not.toHaveBeenCalled()
    stop()
    event('run_created', 1)
    await tick(60_000)
    expect(graphRuntimeClient.listRunSummaries).toHaveBeenCalledTimes(3)
  })

  it('listens for new background graph attempts on the shared activity feed, not title changes', async () => {
    const run = swarm()
    await start(run.threadId)
    vi.mocked(graphRuntimeClient.listRunSummaries).mockResolvedValue([summary(run)])
    const row = { unitId: 'attempt', kind: 'graph-attempt', parentThreadId: run.threadId, mainState: 'working' } as ActivityRow
    useActivityStore.setState({ rows: { attempt: row } })
    await tick(250)
    expect(graphRuntimeClient.listRunSummaries).toHaveBeenLastCalledWith(run.threadId)
    expect(monitor.store.getState().get(run.threadId)).toMatchObject({ run: { id: run.id } })
    useActivityStore.setState({ rows: { attempt: { ...row, title: 'new title' } } })
    await tick(250)
    expect(graphRuntimeClient.listRunSummaries).toHaveBeenCalledTimes(2)
  })

  it('backs off initial hydration errors and stops retrying after recovery or disconnect', async () => {
    const run = swarm()
    run.status = 'completed'
    vi.mocked(graphRuntimeClient.listRunSummaries).mockResolvedValue([summary(run)])
    vi.mocked(graphRuntimeClient.getRun).mockRejectedValueOnce(new Error('offline'))
      .mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce(run).mockRejectedValue(new Error('offline'))
    await start(run.threadId)
    await tick(999)
    expect(graphRuntimeClient.getRun).toHaveBeenCalledOnce()
    await tick(2_000)
    expect(graphRuntimeClient.getRun).toHaveBeenCalledTimes(2)
    await tick(10_000)
    expect(monitor.store.getState().get(run.threadId)).toMatchObject({ run: { id: run.id } })
    expect(graphRuntimeClient.getRun).toHaveBeenCalledTimes(3)
    stop()
    await start(run.threadId)
    await tick(20_000)
    expect(graphRuntimeClient.getRun).toHaveBeenCalledTimes(7)
    stop()
    await tick(60_000)
    expect(graphRuntimeClient.getRun).toHaveBeenCalledTimes(7)
  })

  it('hydrates late sidebar pages from one discovery, ignoring unrelated graphs and title changes', async () => {
    const run = swarm()
    vi.mocked(graphRuntimeClient.listRunSummaries).mockResolvedValue([
      summary(graphTestRun({ id: 'plain', threadId: 'other' })), summary(run), summary(swarm('hidden', 'archived'))
    ])
    await start('other')
    expect(graphRuntimeClient.getRun).not.toHaveBeenCalled()
    monitor.list(['other', run.threadId])
    monitor.list([run.threadId, 'other'])
    await tick()
    expect(monitor.store.getState().get(run.threadId)).toMatchObject({ run: { id: run.id } })
    expect(graphRuntimeClient.listRunSummaries).toHaveBeenCalledOnce()
    expect(graphRuntimeClient.listDrafts).toHaveBeenCalledOnce()
    expect(graphRuntimeClient.getRun).toHaveBeenCalledOnce()
    monitor.list(['other'])
    await tick(10_000)
    expect(monitor.store.getState().size).toBe(0)
    expect(graphRuntimeClient.getRun).toHaveBeenCalledOnce()
  })

  it('follows a background draft into execution and delivery without rebinding the foreground stream', async () => {
    const view = graphTestCorrection()
    view.draft.goal = '/swarm test package'
    const run = swarm(view.draft.reservedRunId)
    vi.mocked(graphRuntimeClient.listDrafts).mockResolvedValue([view])
    vi.spyOn(graphRuntimeClient, 'getDraft').mockResolvedValue({ ...view, draft: {
      ...view.draft, status: 'committed', committedRunId: run.id, revision: 4
    } })
    vi.mocked(graphRuntimeClient.getRun).mockResolvedValueOnce(run)
      .mockRejectedValueOnce(new Error('offline'))
      .mockResolvedValueOnce({ ...run, status: 'completed', lastEventSeq: 9 })
    await start('other', run.threadId)
    const source = () => monitor.store.getState().get(run.threadId)
    expect(source()).toMatchObject({ draft: { draft: { status: 'needs_correction' } } })
    await tick(5_000)
    expect(source()).toMatchObject({ run: { id: run.id, status: 'running' } })
    await tick(5_000)
    expect(source()).toMatchObject({ run: { status: 'running' } })
    await tick(15_000)
    expect(source()).toMatchObject({ run: { status: 'completed' } })
    expect(graphRuntimeClient.getRun).toHaveBeenCalledTimes(3)
    expect(useGraphStore.getState()).toMatchObject({ threadId: 'other', threadEventSeq: 37, syncStatus: 'live' })
    expect(useGraphStore.getState().refreshThread).not.toHaveBeenCalled()
  })

  it('does not roll back a newer foreground snapshot or poll a dashboard with live SSE', async () => {
    const run = swarm()
    let resolve!: (run: GraphRun) => void
    vi.mocked(graphRuntimeClient.listRunSummaries).mockResolvedValue([summary(run)])
    vi.mocked(graphRuntimeClient.getRun).mockReturnValueOnce(new Promise(done => { resolve = done }))
    await start(run.threadId)
    useGraphStore.setState({ threadId: run.threadId, runs: [{ ...run, lastEventSeq: 9 }] })
    resolve(run)
    await tick(5_000)
    expect(monitor.store.getState().get(run.threadId)).toMatchObject({ run: { lastEventSeq: 9 } })
    expect(useGraphStore.getState().refreshThread).not.toHaveBeenCalled()
    useGraphStore.setState({ syncStatus: 'connecting', loading: false })
    await tick(5_000)
    expect(useGraphStore.getState().refreshThread).toHaveBeenCalledWith(run.threadId, { silent: true })
  })

  it('discards late results when the runtime disconnects, including after a restart', async () => {
    const run = swarm()
    let resolve!: (run: GraphRun) => void
    vi.mocked(graphRuntimeClient.listRunSummaries).mockResolvedValueOnce([summary(run)])
    vi.mocked(graphRuntimeClient.getRun).mockReturnValueOnce(new Promise(done => { resolve = done }))
    await start(run.threadId)
    stop()
    await start(run.threadId)
    resolve(run)
    await tick(5_000)
    expect(monitor.store.getState().size).toBe(0)
    expect(graphRuntimeClient.getRun).toHaveBeenCalledOnce()
  })

  it('picks the latest execution, not an older delivery touched by cleanup', async () => {
    const previous = swarm('old')
    previous.status = 'completed'
    previous.updatedAt = '2026-08-05T00:00:00Z'
    const latest = swarm('new')
    latest.status = 'completed'
    latest.createdAt = '2026-08-01T00:00:00Z'
    const source = currentSwarm(latest.threadId, [previous, latest], [], {})
    expect(swarmId(source!)).toBe(latest.id)
  })
})
