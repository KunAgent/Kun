// @vitest-environment jsdom
import { createElement } from 'react'
import { act, type ReactTestInstance } from 'react-test-renderer'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import '../../i18n'
import { useActivityStore } from '../../store/activity-store'
import { useChatStore } from '../../store/chat-store'
import { useWorkerViewStore } from '../workers/worker-view-store'
import { MGR, buttons, byData, byLabel, mountTracker, teamOverview, textOf, workerRow } from '../workers/worker-test-fixtures'
import { CanvasTeam, type CanvasTeamProps } from './CanvasTeam'

const provider = vi.hoisted(() => ({
  getThreadSummary: vi.fn(), getTeamOverview: vi.fn(), getThreadDetail: vi.fn(), subscribeThreadEvents: vi.fn(),
  controlTeamWorker: vi.fn(), sendUserMessage: vi.fn(), answerTeamQuestion: vi.fn(), submitApprovalDecision: vi.fn()
}))
vi.mock('../../agent/registry', () => ({ getProvider: () => provider }))

const { render, unmountAll } = mountTracker()
const workerId = 'wrk_1'
const permissions = { approvalPolicy: 'on-request', sandboxMode: 'read-only', approvalReviewer: 'user' }
const manager = { id: MGR, workspace: '/project/', title: 'Manager', agentSurface: 'code', mode: 'agent', ...permissions }
const worker = { ...manager, id: workerId, parentThreadId: MGR, relation: 'side', workspace: '/worktree',
  executionUnit: { kind: 'worker', teamId: 'team_1', managerThreadId: MGR } }
let team: ReturnType<typeof teamOverview>
let props: CanvasTeamProps
const card = (overrides: Partial<CanvasTeamProps> = {}) => createElement(CanvasTeam, { ...props, ...overrides })
const click = async (button: ReactTestInstance) => { await act(async () => { button.props.onClick() }) }
const send = async (renderer: Awaited<ReturnType<typeof render>>) => {
  await act(async () => byData(renderer, 'data-worker-draft')[0].props.onChange({ target: { value: 'check' } }))
  await click(byData(renderer, 'data-worker-send')[0])
}

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.resetAllMocks()
  props = { managerId: MGR, draftScope: 'design', root: '/project', zh: false, active: true, onShowWorkers: vi.fn(), onPhase: vi.fn() }
  team = teamOverview()
  team.questions = []
  provider.getThreadSummary.mockImplementation(async (id: string) => id === MGR ? manager : worker)
  provider.getTeamOverview.mockImplementation(async () => team)
  provider.getThreadDetail.mockResolvedValue({ blocks: [], latestSeq: 1 })
  provider.subscribeThreadEvents.mockResolvedValue(undefined)
  provider.controlTeamWorker.mockImplementation(async () => {
    team = { ...team, team: { ...team.team, workers: team.team.workers.map(member =>
      member.workerId === workerId ? { ...member, control: 'user' } : member) } }
  })
  provider.answerTeamQuestion.mockResolvedValue(undefined)
  provider.sendUserMessage.mockResolvedValue({ threadId: workerId, turnId: 'turn' })
  useChatStore.setState({ activeThreadId: 'unrelated', runtimeConnection: 'ready', selectThread: vi.fn() })
  useWorkerViewStore.setState({ drafts: {} })
  useActivityStore.setState({ rows: { [workerId]: workerRow({ turnId: 'live', progressNote: 'Reading source' }),
    fake: workerRow({ threadId: 'fake', unitId: 'fake', childLauncher: 'manager-worker', teamId: 'team_1' }) } })
})
afterEach(async () => { await unmountAll(); vi.unstubAllGlobals() })

describe('CanvasTeam', () => {
  it('shows actual roster, tasks, changes and activity without opening transcripts or adopting provisional workers', async () => {
    const renderer = await render(card())
    expect(provider.getTeamOverview).toHaveBeenCalledWith(MGR)
    expect(provider.getThreadDetail).not.toHaveBeenCalled()
    expect(textOf(renderer.root)).toContain('Reading source')
    expect(textOf(renderer.root)).toContain('api')
    expect(textOf(renderer.root)).toContain('+90')
    expect(props.onPhase).toHaveBeenLastCalledWith('running', expect.any(Number), 'live')
    await click(byLabel(renderer, 'Show backend')!)
    const one = { id: workerId, label: 'backend' }
    expect(props.onShowWorkers).toHaveBeenLastCalledWith([one])
    await click(buttons(renderer).find(button => textOf(button).startsWith('Show all'))!)
    expect(props.onShowWorkers).toHaveBeenLastCalledWith([one, { id: 'wrk_2', label: 'docs' }])
    await act(async () => useActivityStore.setState({ rows: { [workerId]: workerRow({ state: 'waiting', waitingReason: 'approval' }) } }))
    expect(props.onPhase).toHaveBeenLastCalledWith('waiting', expect.any(Number), 'dsp_1')
    await act(async () => renderer.update(card({ zh: true })))
    expect(textOf(renderer.root)).toContain('待审批')
  })

  it('does not use stale manager validation or request a roster outside the root', async () => {
    let resolve!: (value: typeof manager) => void
    provider.getThreadSummary.mockReturnValueOnce(new Promise(done => { resolve = done }))
    const renderer = await render(card({ workerId }))
    await act(async () => renderer.update(card({ root: '/other', workerId })))
    await act(async () => resolve(manager))
    expect(provider.getTeamOverview).not.toHaveBeenCalled()
    expect(provider.getThreadDetail).not.toHaveBeenCalled()
    expect(textOf(renderer.root)).toContain('outside this folder')
  })

  it('rejects activity-only membership and an overview for another manager', async () => {
    const renderer = await render(card({ workerId: 'fake' }))
    expect(textOf(renderer.root)).toContain('not on this team')
    team.team.managerThreadId = 'another'
    await act(async () => renderer.update(card({ workerId })))
    expect(textOf(renderer.root)).toContain('Cannot verify')
    expect(provider.getThreadDetail).not.toHaveBeenCalled()
  })

  it('takes over then sends to the assigned worker with its own permissions and exposes changes', async () => {
    const renderer = await render(card({ workerId }))
    expect(provider.getThreadDetail).toHaveBeenCalledWith(workerId, expect.anything())
    await click(buttons(renderer).find(button => textOf(button) === 'Changes')!)
    expect(textOf(renderer.root)).toContain('No file changes to show')
    await send(renderer)
    expect(provider.controlTeamWorker).toHaveBeenCalledWith(workerId, 'take-over')
    expect(provider.sendUserMessage).toHaveBeenCalledWith(workerId, 'check', expect.objectContaining({ ...permissions, enqueueIfBusy: true }))
    expect(useChatStore.getState().selectThread).not.toHaveBeenCalled()
    expect(useChatStore.getState().activeThreadId).toBe('unrelated')
  })

  it('isolates unsent drafts for the same worker in different spaces, including after reactivation', async () => {
    const renderer = await render(card({ workerId }))
    const input = () => byData(renderer, 'data-worker-draft')[0].props
    await act(async () => input().onChange({ target: { value: 'design draft' } }))
    await act(async () => renderer.update(card({ workerId, active: false })))
    await act(async () => renderer.update(card({ workerId, draftScope: 'review' })))
    expect(input().value).toBe('')
    await act(async () => input().onChange({ target: { value: 'review draft' } }))
    await act(async () => renderer.update(card({ workerId })))
    expect(input().value).toBe('design draft')
    expect(provider.controlTeamWorker).not.toHaveBeenCalled()
    expect(provider.sendUserMessage).not.toHaveBeenCalled()
  })

  it('keeps the draft when takeover races a newly pending approval', async () => {
    const renderer = await render(card({ workerId }))
    provider.getThreadDetail.mockResolvedValue({ activeTurn: { id: 'live' }, latestSeq: 2,
      blocks: [{ id: 'approval', kind: 'approval', turnId: 'live', status: 'pending', summary: 'Approval' }] })
    await send(renderer)
    expect(provider.controlTeamWorker).toHaveBeenCalledWith(workerId, 'take-over')
    expect(provider.sendUserMessage).not.toHaveBeenCalled()
    expect(provider.submitApprovalDecision).not.toHaveBeenCalled()
    expect(byData(renderer, 'data-worker-draft')[0].props.value).toBe('check')
  })

  it('does not admit a message after deactivation during takeover', async () => {
    let resolve!: () => void
    provider.controlTeamWorker.mockReturnValueOnce(new Promise<void>(done => { resolve = done }))
    const renderer = await render(card({ workerId }))
    await send(renderer)
    expect(provider.controlTeamWorker).toHaveBeenCalledOnce()
    await act(async () => renderer.update(card({ workerId, active: false })))
    expect(props.onPhase).toHaveBeenLastCalledWith()
    await act(async () => resolve())
    expect(provider.sendUserMessage).not.toHaveBeenCalled()
    expect(byData(renderer, 'data-worker-inspector')).toHaveLength(0)
  })

  it.each(['membership', 'permission', 'manager', 'unit'])('rechecks %s before taking control', async reason => {
    const renderer = await render(card({ workerId }))
    if (reason === 'membership') provider.getTeamOverview.mockResolvedValue(null)
    if (reason === 'manager') provider.getThreadSummary.mockResolvedValue({ ...manager, workspace: '/elsewhere' })
    if (reason === 'permission' || reason === 'unit') provider.getThreadSummary.mockResolvedValueOnce(manager)
      .mockResolvedValueOnce({ ...worker, [reason === 'unit' ? 'executionUnit' : 'sandboxMode']: undefined })
    await send(renderer)
    expect(provider.controlTeamWorker).not.toHaveBeenCalled()
    expect(provider.sendUserMessage).not.toHaveBeenCalled()
    expect(byData(renderer, 'data-worker-draft')[0].props.value).toBe('check')
  })

  it('answers the exact open team question without taking over or sending a turn', async () => {
    team.questions = teamOverview().questions
    const renderer = await render(card({ workerId }))
    expect(props.onPhase).toHaveBeenLastCalledWith('waiting', expect.any(Number), 'live')
    await click(byData(renderer, 'data-worker-question-option', 'Yes')[0])
    expect(provider.answerTeamQuestion).toHaveBeenCalledWith('q_1', 'Yes')
    expect(provider.controlTeamWorker).not.toHaveBeenCalled()
    expect(provider.sendUserMessage).not.toHaveBeenCalled()
  })

  it('surfaces pending approvals without worker input or approval actions', async () => {
    provider.getThreadDetail.mockResolvedValue({ activeTurn: { id: 'live' }, latestSeq: 2,
      blocks: [{ id: 'approval', kind: 'approval', turnId: 'live', status: 'pending', summary: 'Approval' }] })
    const renderer = await render(card({ workerId }))
    expect(props.onPhase).toHaveBeenLastCalledWith('waiting', expect.any(Number), 'live')
    expect(byData(renderer, 'data-worker-draft')).toHaveLength(0)
    expect(textOf(renderer.root)).toContain('Review the pending request in Code')
    expect(provider.submitApprovalDecision).not.toHaveBeenCalled()
  })

  it('keeps released transcripts read-only even without activity', async () => {
    team.team.workers[0].state = 'released'
    team.dispatches[0].state = 'completed'
    team.dispatches[0].startedAt = '2026-01-01T00:00:00Z'
    team.dispatches[0].finishedAt = '2026-01-01T00:02:10Z'
    useActivityStore.setState({ rows: {} })
    const renderer = await render(card({ workerId }))
    expect(textOf(renderer.root)).toContain('2:10')
    expect(props.onPhase).toHaveBeenLastCalledWith('completed', undefined, 'dsp_1')
    expect(byData(renderer, 'data-worker-composer-locked')).toHaveLength(1)
    expect(byData(renderer, 'data-worker-draft')).toHaveLength(0)
  })
})
