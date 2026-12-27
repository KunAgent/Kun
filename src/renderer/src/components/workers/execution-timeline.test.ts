import { describe, expect, it } from 'vitest'
import type { AdeDispatchRecord, AdeTeamOverview } from '@shared/ade-teams'
import type { ToolBlock } from '../../agent/types'
import { childRuns } from './child-timeline'
import { dispatchRuns, laneLayout, type DispatchTarget } from './execution-timeline'
import { MGR, teamOverview, workerRow } from './worker-test-fixtures'

const at = (s: number) => new Date(s * 1000).toISOString()
const record = (id: string, extra?: Partial<AdeDispatchRecord>): AdeDispatchRecord => ({
  dispatchIntentId: 'batch', dispatchId: `d${id}`, teamId: 'team_1', workerId: `wrk_${id}`,
  title: `Task ${id}`, state: 'completed', createdAt: at(0), updatedAt: at(70),
  startedAt: at(1), finishedAt: at(11), ...extra
})
const team = (...dispatches: AdeDispatchRecord[]): AdeTeamOverview => ({ ...teamOverview(), dispatches })
const target: DispatchTarget = { threadId: MGR, kind: 'dispatch', intentId: 'batch', title: 'Investigation',
  members: ['2', '1'].map(i => ({ dispatchId: `d${i}`, workerId: `wrk_${i}`, label: `Job ${i}` })) }

describe('collaboration timeline', () => {
  it('uses wall time and live turn identity, never labels or coincident timestamps for handoffs', () => {
    const overview = team(record('1'), record('2', { state: 'accepted', turnId: 't', startedAt: at(6), finishedAt: undefined }),
      record('3', { dispatchIntentId: undefined }), record('4', { dispatchIntentId: undefined }))
    const runs = dispatchRuns(overview, { wrk_2: workerRow({ turnId: 'other', state: 'waiting' }) })
    expect(runs).toHaveLength(1)
    const { lanes } = runs[0]
    expect(lanes.map(l => l.progress.state)).toEqual(['done', 'working'])
    expect(laneLayout(lanes, 21000)).toEqual({ duration: 20000, live: true, links: [], bars: [
      { left: 0, width: 50, ms: 10000 }, { left: 25, width: 75, ms: 15000 }] })
  })

  it('only connects recorded consecutive reviews and freezes settled intervals', () => {
    const overview = team(record('1'), record('2', { dispatchIntentId: undefined, startedAt: at(16), finishedAt: at(21) }))
    overview.team.workers[1].reviewOf = 'd1'
    const { lanes } = dispatchRuns(overview, {})[0]
    expect(laneLayout(lanes, 50000)).toEqual(laneLayout(lanes, 99000))
    expect(laneLayout(lanes, 50000).links).toEqual([{ from: 0, to: 1, x1: 50, x2: 75 }])
    lanes[1].progress.startedAt = at(10)
    expect(laneLayout(lanes, 50000).links).toEqual([])
  })

  it('repairs only the requested history, in card order, without reusing a worker’s newer assignment', () => {
    const latest = team(record('1', { dispatchId: 'later', dispatchIntentId: 'another' }))
    const history = team(record('1'), record('2'), record('3'))
    const [run] = dispatchRuns(latest, {}, target, history)
    expect(run.title).toBe('Investigation')
    expect(run.lanes.map(l => [l.task, l.id])).toEqual([['Job 2', 'd2'], ['Job 1', 'd1']])
    history.dispatches[1].workerId = 'wrk_1'
    expect(dispatchRuns(latest, {}, target, history)[0].lanes[0].session).toBeUndefined()
    history.team.managerThreadId = 'other'
    const missing = dispatchRuns(latest, {}, target, history)[0].lanes
    expect(missing.map(l => l.progress.state)).toEqual(['unknown', 'unknown'])
    expect(dispatchRuns(latest, {}, { ...target, threadId: 'other' })).toEqual([])
  })

  it('does not draw queued, refused, incomplete, reversed or malformed intervals', () => {
    const overview = team(record('1', { state: 'pending' }), record('2', { prelaunchDisposition: 'refused' }),
      record('3', { finishedAt: undefined }), record('4', { startedAt: at(20) }), record('5', { finishedAt: 'oops' }))
    const { lanes } = dispatchRuns(overview, {})[0]
    expect(laneLayout(lanes, 30000)).toEqual({ bars: Array(5).fill(null), links: [], duration: null, live: false })
    expect(lanes[1].session).toBeUndefined()
  })

  it('mirrors actual sibling cards, not retrievals, unrelated turns, or an external parent route', () => {
    const child = (id: string, turnId = 't'): ToolBlock => ({ kind: 'tool', id, turnId, toolKind: 'tool_call',
      createdAt: at(0), status: 'running', summary: 'Task', meta: { toolName: 'delegate_task',
        child: { childId: id, parentThreadId: MGR, childStatus: 'running', childLabel: `Task ${id}`, attemptStartedAt: at(5) } } })
    const external = child('external')
    external.meta = { ...external.meta, externalSubagent: { source: 'claude-code', label: 'Review', status: 'awaiting' } }
    const search = { ...child('search'), meta: { toolName: 'fast_context' } }
    const blocks = [child('a'), external, search, child('b'), child('c', 'other')]
    const runs = childRuns(blocks, MGR)
    expect(runs).toHaveLength(1)
    expect(runs[0].lanes.map(l => l.session?.id)).toEqual(['a', undefined])
    expect(runs[0].lanes[1].progress.state).toBe('waiting')
    expect(laneLayout(runs[0].lanes, 10000).bars).toEqual([{ left: 0, width: 100, ms: 5000 }, null])
    expect(childRuns(blocks, 'other')).toEqual([])
  })
})
