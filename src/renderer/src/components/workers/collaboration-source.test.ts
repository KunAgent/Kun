import { describe, expect, it } from 'vitest'
import { selectBuckets, selectNeedsYouCount, selectWorkerRowsForParent } from '../../store/activity-selectors'
import { selectBackgroundActivityByThread, selectSessionExecutionSummary } from '../../store/session-execution-summary'
import { selectSidebarWorkerRows } from '../chat/sidebar-worker-rows'
import { buildWorkersTrayRows } from '../chat/composer-tray/workers-tray-model'
import { childAgentRows, mergeWorkerRows } from './worker-row-data'
import { workerStatus } from './worker-presentation'
import { MGR, teamOverview, workerRow } from './worker-test-fixtures'

const options = { now: Date.now(), feedError: false }
const team = workerRow({ childLauncher: 'manager-worker' })
const child = workerRow({ unitId: 'child', threadId: 'child', childLauncher: 'delegate_task', turnId: 'turn', reviewRequired: false })
const search = workerRow({ unitId: 'search', threadId: 'search', childLauncher: 'fast_context' })

describe('collaboration sources', () => {
  it('keeps one worker and one child across surfaces and merges roster IDs once', () => {
    const feed = { team, child, search }
    const rows = selectWorkerRowsForParent(feed, MGR)
    expect(rows).toHaveLength(2)
    const sidebar = selectSidebarWorkerRows(feed).get(MGR)!
    const tray = buildWorkersTrayRows(Object.values(feed), options)
    expect(sidebar.map(row => row.origin).sort()).toEqual(['subagent', 'team'])
    expect(tray.map(row => row.origin).sort()).toEqual(['subagent', 'team'])
    const overview = teamOverview()
    overview.team.workers = overview.team.workers.slice(0, 1)
    const roster = mergeWorkerRows(overview, rows)
    const extras = childAgentRows(Object.values(feed), new Set(roster.map(row => row.workerId)))
    expect([...roster, ...extras].map(row => row.origin)).toEqual(['team', 'subagent'])
    expect(extras[0]?.child).toEqual({ threadId: 'child', turnId: 'turn' })
  })

  it('distinguishes recovered team IDs from legacy records before the roster loads', () => {
    const restored = workerRow({ teamId: 't', provenance: 'restored' })
    const legacy = workerRow({ unitId: 'old', title: 'Fast Context' })
    const rows = [restored, legacy]
    const panel = childAgentRows(rows, new Set())
    expect(panel.map(row => row.origin)).toEqual(['team', 'unknown'])
    expect(panel[0]?.child).toBeUndefined()
    expect(buildWorkersTrayRows(rows, options)[0]?.stop).toEqual({ kind: 'team', workerId: restored.unitId })
    expect(selectSidebarWorkerRows({ restored, legacy }).get(MGR)?.map(row => row.origin).sort()).toEqual(['team', 'unknown'])
  })

  it('does not raise activity or attention for retrieval', () => {
    const feed = { search: { ...search, state: 'failed' as const } }
    expect(selectBackgroundActivityByThread(feed)).toEqual({})
    expect(selectNeedsYouCount(feed)).toBe(0)
    expect(selectBuckets(feed)['needs-you']).toEqual([])
    expect(selectSessionExecutionSummary([search]).kind).toBe('none')
  })

  it.each([
    ['done', 'completed', 'read', 'done'],
    ['waiting', 'waiting-user', 'awaiting-input', 'waiting'],
    ['failed', 'failed', 'failed', 'failed']
  ] as const)('preserves %s despite active retrieval', (state, summary, sidebar, status) => {
    const row = { ...child, state }
    expect(selectSessionExecutionSummary([search, row]).kind).toBe(summary)
    expect(selectSidebarWorkerRows({ search, row }).get(MGR)?.[0]?.activity).toBe(sidebar)
    expect(buildWorkersTrayRows([search, row], options)[0]?.status).toBe(status)
    expect(workerStatus(childAgentRows([search, row], new Set())[0]!).kind).toBe(status)
  })
})
