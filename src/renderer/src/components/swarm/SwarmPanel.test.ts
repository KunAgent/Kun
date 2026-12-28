// @vitest-environment jsdom
import { act, createElement as h } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ActivityRow } from '@shared/activity-row'
import { useActivityStore } from '../../store/activity-store'
import type { ThreadDetail } from '../../agent/provider-types'
import type { NormalizedThread } from '../../agent/types'
import { BUILTIN_RIGHT_PANEL_IDS } from '../../extensions/contribution-ids'
import { graphRuntimeClient } from '../../graph/graph-runtime-client'
import { useGraphStore } from '../../graph/graph-store'
import type { GraphArtifactPage, GraphArtifactReference, GraphRun } from '../../graph/graph-types'
import i18n from '../../i18n'
import { useChatStore } from '../../store/chat-store'
import { graphTestCorrection, graphTestRunWithChild } from '../chat/composer-tray/graph-tray-test-fixtures'
import { ThreadRow } from '../chat/SidebarProjectRows'
import { SidebarTaskThreadsProvider } from '../chat/SidebarTaskThreads'
import { GraphModePanel } from '../graph/GraphModePanel'
import { SwarmProvider } from './SwarmProvider'

const getDetail = vi.hoisted(() => vi.fn<() => Promise<ThreadDetail>>())
vi.mock('../../agent/registry', () => ({ getProvider: () => ({ getThreadDetail: getDetail }) }))
vi.mock('../../graph/use-graph-thread-observer', () => ({ useGraphThreadObserver: vi.fn() }))
vi.mock('../graph/GraphRunView', () => ({ GraphRunView: () => 'Full graph' }))
vi.mock('../../store/thread-detail-prewarm', () => ({ requestThreadPrewarm: vi.fn() }))

const originalGraph = useGraphStore.getState()
const originalChat = useChatStore.getState()
const parent: NormalizedThread = { id: 'thread_1', title: 'Performance', model: 'kun', mode: 'agent', status: 'idle', updatedAt: '2026-07-28T00:00:05Z' }
const ref: GraphArtifactReference = {
  artifactId: 'trace', summary: 'samples.json', mimeType: 'application/json', byteLength: 15,
  producerNodeId: 'implement', producerAttemptId: 'attempt_implement'
}
const page: GraphArtifactPage = {
  reference: ref, meta: { byteSize: 15, lineCount: 1, mimeType: ref.mimeType }, range: {}, truncated: false, content: 'first chunk'
}
const openThread = vi.fn(async (_id: string) => {})
const openTab = vi.fn()
const close = vi.fn()
let host: HTMLElement
let root: Root
let run: GraphRun

function mount(enabled = true, active = parent.id, props: Partial<Parameters<typeof ThreadRow>[0]> = {}) {
  const noop = vi.fn()
  return act(async () => root.render(h(SwarmProvider, {
    enabled, threads: [parent], inChat: true, graphVisible: true, openThread, openTab,
    children: [h(SidebarTaskThreadsProvider, { key: 'sidebar', value: {
      childrenByParent: new Map([[parent.id, [{ ...parent, id: 'child_implement', title: 'Do not duplicate' }]]]),
      activeThreadId: active, activityOf: () => 'read' as const, onSelect: noop, onContextMenu: noop, onArchive: noop, onDelete: noop
    }, children: h(ThreadRow, {
      thread: parent, active: active === parent.id, deleting: false, layout: 'project', locale: 'en', showRunning: false,
      showUnread: false, onSelect: noop, onContextMenu: noop, onPreviewOpen: noop, onPreviewClose: noop, onPin: noop,
      onRename: noop, onArchive: noop, onDelete: noop, onRestore: noop, ...props
    }) }), h(GraphModePanel, { key: 'panel', onCollapse: close })]
  })))
}

const find = (selector: string) => host.querySelector<HTMLElement>(selector)
const click = (selector: string) => act(async () => {
  const node = find(selector)
  expect(node, selector).not.toBeNull()
  node!.click()
})
const row = '[data-swarm-node="implement"]'
const toggle = '[data-task-group-toggle]'

beforeEach(async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  await i18n.changeLanguage('en')
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
  const initial = graphTestRunWithChild(parent.updatedAt)
  run = initial.run
  run.plans[0]!.goal = '/swarm trace interaction latency'
  run.nodes.implement!.lastProgress = {
    percent: 45, summary: 'Capturing frames', phase: 'Sampling', attemptId: 'attempt_implement', createdAt: parent.updatedAt
  }
  run.artifacts = [ref]
  useChatStore.setState({ activeThreadId: parent.id })
  useGraphStore.setState({ ...initial, threadId: parent.id, selectedRunId: run.id, runs: [run], refreshProject: vi.fn() })
  vi.spyOn(graphRuntimeClient, 'listRunSummaries').mockResolvedValue([])
  vi.spyOn(graphRuntimeClient, 'listDrafts').mockResolvedValue([])
  vi.spyOn(graphRuntimeClient, 'listRuns').mockImplementation(async id => id === parent.id ? [run] : [])
  vi.spyOn(graphRuntimeClient, 'delegationDiagnostics').mockResolvedValue({ enabled: true, active: 0, childRuns: [] })
  vi.spyOn(graphRuntimeClient, 'listEvents').mockResolvedValue([])
  vi.spyOn(graphRuntimeClient, 'readArtifact').mockResolvedValue(page)
  getDetail.mockResolvedValue({ parentThreadId: parent.id, latestSeq: 3, blocks: [
    { id: 'tool', kind: 'tool', status: 'success', summary: 'Read sidebar', meta: { toolName: 'read', args: 'private args' }, detail: 'private body' },
    { id: 'reason', kind: 'reasoning', text: 'private notes' }
  ] })
})

afterEach(async () => {
  await act(async () => root.unmount())
  host.remove()
  useGraphStore.setState(originalGraph, true)
  useChatStore.setState(originalChat, true)
  useActivityStore.setState({ rows: {} })
  vi.restoreAllMocks()
  vi.clearAllMocks()
  vi.unstubAllGlobals()
})

describe('Swarm in the conversation sidebar', () => {
  it('expands only the active run, reuses the actual tab and opens live work without switching conversations', async () => {
    await mount()
    expect(host.querySelectorAll('[data-swarm-node]')).toHaveLength(3)
    expect(host.textContent).not.toContain('Do not duplicate')
    expect(find('.swarm-summary')?.textContent).toContain('1 running · 1/3 accepted')
    expect(find(row)?.textContent).toContain('45% · Capturing frames')
    expect(getDetail).not.toHaveBeenCalled()
    await click(`${row} .swarm-node`)
    expect(openThread).not.toHaveBeenCalled()
    expect(openTab).toHaveBeenCalledWith(BUILTIN_RIGHT_PANEL_IDS.graph)
    expect(useChatStore.getState().activeThreadId).toBe(parent.id)
    expect(find(`${row} .swarm-node`)?.getAttribute('aria-pressed')).toBe('true')
    expect(find('.swarm-panel progress')?.getAttribute('value')).toBe('45')
    expect(find('.swarm-timeline')?.textContent).toContain('Read sidebar')
    expect(host.textContent).not.toContain('private')
    await click('.swarm-tabs button:last-child')
    expect(find('[data-swarm-detail="outputs"]')?.textContent).toContain(page.content)
    await act(async () => useGraphStore.getState().refreshThread(parent.id, { silent: true }))
    expect(find('.swarm-code')?.textContent).toBe(page.content)
    expect(graphRuntimeClient.readArtifact).toHaveBeenCalledTimes(1)
    await click('.swarm-tabs button:first-child')
    await click('.swarm-body .swarm-list-item')
    expect(find('.swarm-panel h3')?.textContent).toBe('Node audit')
    await click('.swarm-panel header button:first-of-type')
    expect(find('.swarm-panel')).toBeNull()
    expect(useGraphStore.getState().selectedNodeId).toBe('audit')
    expect(host.textContent).toContain('Full graph')
  })

  it('keeps confirmation, retry and failure visible while collapsed; a fresh run resets disclosure', async () => {
    await mount()
    await click(toggle)
    expect(find(row)).toBeNull()
    const child = useGraphStore.getState().childRuns.child_implement!
    for (const [phase, text] of [['waiting', 'Awaiting input: 1'], ['retrying', '1 retrying']] as const) {
      await act(async () => useGraphStore.setState({ childRuns: { child_implement: {
        ...child, activity: { phase, label: phase, updatedAt: parent.updatedAt, startedAt: parent.updatedAt }
      } } }))
      expect(find('[data-swarm-chip]')?.textContent).toBe(text)
      expect(find(row)).toBeNull()
    }
    await act(async () => useGraphStore.setState({ runs: [{ ...run, status: 'failed' }] }))
    expect(find('[data-swarm-chip]')?.textContent).toBe('1 failed')
    await act(async () => useGraphStore.setState({ runs: [{ ...run, id: 'new', createdAt: parent.updatedAt }] }))
    expect(find('[data-swarm-tree="new"]')).not.toBeNull()
  })

  it.each([
    [{ showRunning: true }, 'active', 'sidebarThreadRunning'],
    [{ showRunning: true, showAwaitingInput: true }, 'warning', 'sidebarThreadAwaitingInput'],
    [{ showFailed: true }, 'failure', 'sidebarThreadFailed'],
    [{ thread: { ...parent, latestTurnStatus: 'queued' } }, 'muted', 'sidebarThreadScheduledQueued']
  ] as const)('prioritizes parent %j over a finished swarm without hiding its outputs', async (props, tone, key) => {
    run.status = 'completed'
    for (const node of Object.values(run.nodes)) node.status = 'accepted'
    await mount(true, parent.id, props)
    const chip = find('[data-task-group-chip]')!
    expect(chip.dataset.tone).toBe(tone)
    expect(chip.textContent).toBe(i18n.t(key, { ns: 'common' }))
    const name = chip.closest('.sidebar-project-thread')?.getAttribute('aria-label')
    expect(name).toContain(chip.textContent)
    expect(name).not.toContain('Delivered')
    expect(find(toggle)?.getAttribute('aria-expanded')).toBe('false')
    await click(toggle)
    expect(find('.swarm-summary')).not.toBeNull()
    expect(chip.dataset.tone).toBe(tone)
  })

  it.each([
    ['working', 'active'], ['waiting', 'warning'], ['failed', 'failure']
  ] as const)('prioritizes a %s worker over a past delivery, keeping the report accessible', async (state, tone) => {
    run.status = 'completed'
    for (const node of Object.values(run.nodes)) node.status = 'accepted'
    const worker = {
      kind: 'worker', unitId: 'worker', parentThreadId: parent.id, threadId: 'new-child', harnessId: 'kun',
      title: 'Latest assignment', state, mainState: state, updatedAt: new Date().toISOString(), visibility: 'active',
      residency: 'live', children: { working: 0, waiting: 0, done: 0, failed: 0 }
    } as ActivityRow
    useActivityStore.setState({ rows: { worker, duplicate: { ...worker, unitId: 'duplicate', threadId: 'child_implement' } } })
    await mount()
    if (find(toggle)?.getAttribute('aria-expanded') === 'true') await click(toggle)
    const chip = find('[data-task-group-chip]')!
    expect(chip.dataset.tone).toBe(tone)
    expect(chip.textContent).not.toContain('Delivered')
    expect(chip.title).not.toContain('Delivered')
    await click(toggle)
    expect(host.querySelectorAll('[data-worker-row]')).toHaveLength(1)
    expect(find('[data-worker-row]')?.textContent).toContain('Latest assignment')
    expect(find('.swarm-summary')).not.toBeNull()
    expect(find('[data-worker-row]')!.compareDocumentPosition(find('.swarm-summary')!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    await click('.swarm-summary')
    expect(openTab).toHaveBeenCalledWith(BUILTIN_RIGHT_PANEL_IDS.graph)
  })

  it('auto-collapses on delivery, reopens reports and pages through only the selected artifact', async () => {
    await mount()
    const done = structuredClone(run)
    done.status = 'completed'
    done.lastEventSeq++
    for (const item of Object.values(done.nodes)) item.status = 'accepted'
    done.nodes.implement!.attempts[0]!.result = {
      summary: 'Frame **report**', artifactRefs: [ref], changedFiles: ['view.ts'], evidence: [], risks: []
    }
    done.summary = { finalAnswer: 'Remove duplicate reads', totalElapsedMs: 102000, completedAt: parent.updatedAt,
      totalTokens: 10, changedFiles: [], unresolvedRisks: ['Recheck on Windows'] }
    run = done
    await act(async () => useGraphStore.setState({ runs: [done] }))
    expect(find(row)).toBeNull()
    expect(find('[data-swarm-chip]')?.textContent).toBe('Delivered · Outputs: 3')
    await click(toggle)
    expect(find('.swarm-summary')?.textContent).toContain('01:42')
    vi.mocked(graphRuntimeClient.readArtifact).mockResolvedValueOnce({ ...page, truncated: true, nextOffset: 11 })
      .mockResolvedValueOnce({ ...page, content: 'end' })
    await click(`${row} .swarm-output-link`)
    expect(getDetail).not.toHaveBeenCalled()
    await click('.swarm-body .swarm-inline-link')
    expect(graphRuntimeClient.readArtifact).toHaveBeenLastCalledWith(run.id, ref.artifactId, { offset: 11 })
    expect(find('.swarm-code')?.textContent).toBe('end')
    await click('.swarm-body .swarm-list-item:nth-child(2)')
    expect(find('.ds-passive-markdown strong')?.textContent).toBe('report')
    expect(find('.swarm-body')?.textContent).toContain('view.ts')
    await click('.swarm-final')
    expect(find('[data-swarm-detail="final"]')?.textContent).toContain('Recheck on Windows')
    await click('.swarm-panel header button:last-child')
    expect(close).toHaveBeenCalledOnce()
    expect(useGraphStore.getState().swarmDetail).toBeNull()
  })

  it('does not paint stale tool or preview responses after selection or thread changes', async () => {
    let finishTool!: (value: ThreadDetail) => void
    let finishPage!: (value: GraphArtifactPage) => void
    getDetail.mockReturnValueOnce(new Promise(resolve => { finishTool = resolve }))
    vi.mocked(graphRuntimeClient.readArtifact).mockReturnValueOnce(new Promise(resolve => { finishPage = resolve }))
    await mount()
    await click(`${row} .swarm-node`)
    await click(`${row} .swarm-output-link`)
    await click('[data-swarm-node="review"] .swarm-node')
    await act(async () => {
      finishTool({ latestSeq: 1, blocks: [{ kind: 'tool', id: 'late', summary: 'late response', status: 'success' }] })
      finishPage({ ...page, content: 'late preview' })
    })
    expect(find('.swarm-panel h3')?.textContent).toBe('Node review')
    expect(host.textContent).not.toMatch(/late response|late preview/)
    await act(async () => useChatStore.setState({ activeThreadId: 'elsewhere' }))
    expect(find('.swarm-panel')).toBeNull()
    expect(useGraphStore.getState().swarmDetail).toBeNull()
  })

  it('never opens an old inspector if switching to the parent loses a navigation race', async () => {
    useChatStore.setState({ activeThreadId: 'elsewhere' })
    vi.mocked(graphRuntimeClient.listRunSummaries).mockResolvedValue([{ ...run, goal: run.plans[0]!.goal }])
    vi.spyOn(graphRuntimeClient, 'getRun').mockResolvedValue(run)
    await mount(true, 'elsewhere')
    expect(find(row)).toBeNull()
    await click(toggle)
    await click(`${row} .swarm-node`)
    expect(openThread).toHaveBeenCalledWith(parent.id)
    expect(openTab).not.toHaveBeenCalled()
    expect(useGraphStore.getState().threadId).toBe('elsewhere')
  })

  it('shows the actual draft before any agent exists, without any discovery while disabled', async () => {
    const view = graphTestCorrection()
    view.draft.goal = '/swarm check reports'
    vi.mocked(graphRuntimeClient.listDrafts).mockResolvedValue([view])
    vi.mocked(graphRuntimeClient.listRuns).mockResolvedValue([])
    await mount(false)
    expect(graphRuntimeClient.listRunSummaries).not.toHaveBeenCalled()
    expect(find('[data-swarm-chip]')).toBeNull()
    await mount()
    expect(find('.swarm-plan')?.textContent).toContain(view.draft.issues[0]!.message)
    expect(find('[data-swarm-node]')).toBeNull()
  })
})
