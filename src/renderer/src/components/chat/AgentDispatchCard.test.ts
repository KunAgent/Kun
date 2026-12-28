import { UltraTurn } from './UltraRunStatus'
import { createElement } from 'react'
import { act, create, type ReactTestInstance, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { AgentDispatchIntentPublicSchema, type AgentDispatchIntentView } from '@shared/agent-dispatch'
import type { AdeDispatchRecord, AdeQuestionRecord, AdeTeamUsage } from '@shared/ade-teams'
import type { ChatBlock } from '../../agent/types'
import { AgentDispatchGroup } from './AgentDispatchCard'
import { AssistantMarkdown } from './AssistantMarkdown'
import { Split } from 'lucide-react'
import { AgentDispatchIntentControls } from './AgentDispatchIntentControls'
import { rememberAgentIconAliases } from '../../lib/agent-icon-aliases'

const state = vi.hoisted(() => ({ intent: undefined as AgentDispatchIntentView | undefined,
  act: vi.fn(), refresh: vi.fn(), loadError: '', busy: false, error: '', activeThreadId: 'parent', rows: {} as Record<string, unknown>,
  questions: [] as AdeQuestionRecord[], usage: undefined as AdeTeamUsage | undefined,
  dispatches: [] as AdeDispatchRecord[], loadFailed: false, reload: vi.fn() }))
const preview = vi.hoisted(() => vi.fn())
vi.mock('./use-agent-dispatch-intent', () => ({ useAgentDispatchIntent: () => state }))
vi.mock('react-i18next', async (importOriginal) => ({
  ...await importOriginal<typeof import('react-i18next')>(),
  useTranslation: () => ({
  t: (key: string, values?: Record<string, unknown>) => values ? `${key}:${JSON.stringify(values)}` : key
}) }))
vi.mock('../../store/chat-store', () => ({ useChatStore: (select: (value: unknown) => unknown) =>
  select({ activeThreadId: state.activeThreadId }) }))
vi.mock('../../store/activity-store', () => ({ useActivityStore: (select: (value: unknown) => unknown) =>
  select({ rows: state.rows }) }))
vi.mock('../workers/worker-view-store', () => ({ openWorkerSession: preview }))
vi.mock('../workers/use-team-workers', () => ({ useTeamWorkers: () => ({ overview: { dispatches: state.dispatches, questions: state.questions, usage: state.usage }, loadFailed: state.loadFailed, reload: state.reload }) }))
vi.mock('./FloatingComposerWorkersPill', () => ({ OPEN_WORKERS_PANEL_EVENT: 'open-workers-panel' }))
vi.mock('./AgentDispatchIntentControls', () => ({ AgentDispatchIntentControls: (props: { readOnly: boolean }) =>
  createElement('div', { 'data-controls': props.readOnly ? 'read-only' : 'interactive' }) }))
vi.mock('./AgentDispatchRoutePicker', () => ({
  AgentDispatchRoutePicker: (props: { route: { agentId: string }; disabled: boolean; onChange: (route: unknown) => void
    onPendingChange?: (pending: boolean) => void }) =>
    createElement('span', null,
      createElement('button', { 'data-route-picker': props.route.agentId, disabled: props.disabled,
        onClick: () => props.onChange({ agentId: 'codex', model: 'gpt-5', credentialMode: 'native-login' }) }),
      createElement('i', { 'data-route-pending': true, onClick: (pending: boolean) => props.onPendingChange?.(pending) })),
  AgentDispatchRouteLabel: (props: { route: { agentId: string } }) => createElement('span', { 'data-route-label': props.route.agentId })
}))

let renderer: ReactTestRenderer | undefined
beforeEach(() => {
  vi.useFakeTimers()
  vi.setSystemTime('2026-10-22T02:00:18.000Z')
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  state.act.mockReset().mockResolvedValue(undefined)
  state.activeThreadId = 'parent'
  state.rows = {}
  state.dispatches = []
  state.questions = []
  state.usage = undefined
  state.loadFailed = false
  state.loadError = ''
  state.refresh.mockReset()
  state.reload.mockReset()
  state.error = ''
  state.busy = false
  preview.mockReset()
})
afterEach(async () => {
  if (renderer) await act(async () => renderer?.unmount())
  renderer = undefined
  vi.useRealTimers()
})

const routes = [{ agentId: 'kun', model: 'deepseek-flash', providerId: 'deepseek', credentialMode: 'provider' as const },
  { agentId: 'kun', model: 'deepseek-flash', providerId: 'deepseek', credentialMode: 'provider' as const }]

function fixture(overrides: Partial<AgentDispatchIntentView> = {},
  permissionMode: AgentDispatchIntentView['recommendation']['permissionMode'] = 'full-access'): AgentDispatchIntentView {
  return AgentDispatchIntentPublicSchema.parse({ intentId: 'intent', kind: 'worker', state: 'countdown', revision: 2,
    source: { threadId: 'parent', turnId: 'turn', toolCallId: 'call', applicationSessionId: 'app' },
    policySnapshot: { approvalPolicy: 'never', sandboxMode: 'danger-full-access', approvalReviewer: 'user' },
    recommendation: { title: 'Cursor review / ACP review', task: 'Review both resume paths', agentId: 'kun',
      model: 'deepseek-flash', permissionMode, agentSelection: 'auto', workspace: '/repo/DeepSeek-GUI',
      assignments: [{ label: 'Cursor review', agentName: 'Kun', ...routes[0] }, { label: 'ACP review', agentName: 'Kun', ...routes[1] }] },
    startRequestId: 'intent:start', deadline: '2026-10-22T02:01:00.000Z',
    createdAt: '2026-10-22T02:00:00.000Z', updatedAt: '2026-10-22T02:00:00.000Z', ...overrides })
}

const block = { id: 'tool-1', kind: 'tool', status: 'success', meta: { dispatchIntentId: 'intent' } } as unknown as ChatBlock

async function render(): Promise<string> {
  await act(async () => { renderer = create(createElement(AgentDispatchGroup, { blocks: [block] })) })
  return JSON.stringify(renderer!.toJSON())
}

describe('Agent dispatch card', () => {
  it('keeps Ultra confirmation accessible and reports partial launches from the original dispatch records', async () => {
    const tree = () => createElement(UltraTurn.Provider, { value: true }, createElement(AgentDispatchGroup, { blocks: [block] }))
    state.intent = fixture()
    await act(async () => { renderer = create(tree()) })
    expect(renderer!.root.findAllByProps({ 'data-inline-agent-toggle': true })).toHaveLength(0)
    expect(renderer!.root.findByProps({ 'data-controls': 'interactive' })).toBeTruthy()
    for (const phase of ['queued', 'starting'] as const) {
      state.intent = fixture({ state: phase })
      await act(async () => renderer!.update(tree()))
      const summary = JSON.stringify(renderer!.toJSON())
      expect(summary).toContain(`dispatchIntent.status.${phase}`)
      expect(summary).not.toContain('group.working')
    }
    state.intent = fixture({ state: 'running', target: { workerIds: ['w1', 'w2'], dispatchIds: ['d1', 'd2'] } })
    state.dispatches = [{ dispatchId: 'd1', workerId: 'w1', teamId: 'parent', title: 'A', state: 'accepted', startedAt: '2026-10-22T02:00:00.000Z', createdAt: '', updatedAt: '' },
      { dispatchId: 'd2', workerId: 'w2', teamId: 'parent', title: 'B', state: 'failed', prelaunchDisposition: 'refused', createdAt: '', updatedAt: '' }]
    await act(async () => renderer!.update(tree()))
    const toggle = renderer!.root.findByProps({ 'data-inline-agent-toggle': true })
    expect(JSON.stringify(renderer!.toJSON())).toMatch(/group.working.*group.refused/)
    await act(async () => toggle.props.onClick())
    expect(renderer!.root.findByProps({ 'data-agent-dispatch-card': true })).toBeTruthy()
  })

  it('renders the same dispatch card after its intent arrives', async () => {
    state.intent = undefined
    expect(await render()).toContain('dispatchIntent.loading')

    state.intent = fixture({ state: 'running' })
    await act(async () => { renderer!.update(createElement(AgentDispatchGroup, { blocks: [block] })) })

    const card = renderer!.root.findByProps({ 'data-agent-dispatch-card': true })
    expect(card.props['data-state']).toBe('running')
    expect(card.findAllByProps({ 'data-dispatch-open-board': true })).toHaveLength(1)
  })

  it.each(['Team worker capacity limit is full (8/8); no worker was created.',
    '团队 worker 名额已满（8/8），未创建 worker。'])('shows prelaunch refusal without a running worker: %s', async error => {
    state.intent = fixture({ state: 'failed', error, target: { threadId: 'parent', workerIds: ['preallocated'], dispatchIds: ['refused'] } })
    const text = await render()
    expect(renderer!.root.findByType(AgentDispatchIntentControls).props.initial.error).toBe(error)
    expect(text).not.toContain('dispatchIntent.worker.running')
    expect(renderer!.root.findAllByType('button').filter((node) => node.props['aria-label']?.startsWith('dispatchIntent.viewProcess'))).toHaveLength(0)
    expect(renderer!.root.findAllByType('li').flatMap((node) => node.findAllByType('button'))).toHaveLength(0)
    expect(preview).not.toHaveBeenCalled()
  })

  const header = () => renderer!.root.findByType('header')
  const isAgentIcon = (node: ReactTestInstance) => typeof node.type === 'string' && Boolean(node.props['data-agent-icon'])
  const headerIcons = () => {
    const stack = header().findAllByProps({ 'data-crew-stack': true })[0]
    return (stack || header()).findAll(isAgentIcon)
  }
  const expectBatchIcons = (ids: string[]) => {
    expect(headerIcons().map(node => node.props['data-agent-icon'])).toEqual(ids.slice(0, 3))
    const rows = renderer!.root.findByType('ol').findAllByType('li')
    expect(rows.map(row => row.find(isAgentIcon).props['data-agent-icon'])).toEqual(ids)
  }

  it('renders a single live worker without a rollup, duplicate clock or repeated title', async () => {
    state.intent = fixture({ state: 'running', target: { workerIds: ['w1'], dispatchIds: ['d1'] } })
    state.intent.recommendation.title = 'Connect panels'
    state.intent.recommendation.assignments = [{ ...routes[0], label: 'Connect panels', workspaceIsolation: 'worktree' }]
    state.dispatches = [{ dispatchId: 'd1', workerId: 'w1', teamId: 'parent', title: 'Connect panels', state: 'accepted',
      startedAt: '2026-10-22T02:00:00.000Z', createdAt: '', updatedAt: '' }]
    const text = await render()
    const root = renderer!.root
    expect(header().find(isAgentIcon).props['data-agent-icon']).toBe('kun')
    expect(root.findAllByProps({ 'data-dispatch-group-elapsed': true })).toHaveLength(0)
    expect(root.findByProps({ 'data-dispatch-elapsed': true }).children).toEqual(['0:18'])
    expect(root.findAll((node) => node.children.includes('Connect panels'))).toHaveLength(1)
    expect(text).not.toContain('dispatchIntent.group.working')
    expect(text).not.toContain('dispatchIntent.status.running')
    expect(text).toContain('dispatchIntent.worker.working')
    const toggle = root.findAllByType('button').find((node) => node.children.includes('dispatchIntent.showDetails'))!
    const details = root.findByProps({ id: toggle.props['aria-controls'] })
    expect(details.props.hidden).toBe(true)
    await act(async () => toggle.props.onClick())
    expect(details.props.hidden).toBe(false)
    expect(details.findAll((node) => node.children.includes('dispatchIntent.isolatedWorkspaceHint'))).toHaveLength(1)
    await act(async () => root.findByProps({ 'aria-label': 'dispatchIntent.viewProgress' }).props.onClick())
    expect(preview).toHaveBeenCalledWith('w1', 'Connect panels')
  })

  it('shows the single-worker failure reason outside the details panel', async () => {
    state.intent = fixture({ state: 'failed', target: { workerIds: ['w1'], dispatchIds: ['d1'] } })
    state.intent.recommendation.assignments = [{ ...routes[0], label: 'Review' }]
    state.dispatches = [{ dispatchId: 'd1', workerId: 'w1', teamId: 'parent', title: 'Review', state: 'failed',
      failureReason: 'Layout check failed', createdAt: '', updatedAt: '' }]
    await render()
    expect(header().findByProps({ role: 'status' }).findByType('span').children).toContain('Layout check failed')
  })

  it.each(['pending', 'passed', 'waived', 'needs_changes'] as const)('separates completion from %s and keeps verdict notes in details', async (verdict) => {
    state.intent = fixture({ state: verdict === 'pending' ? 'awaiting_parent' : 'completed',
      target: { workerIds: ['w1', 'w2'], dispatchIds: ['d1', 'd2'] } })
    state.dispatches = [2, 1].map((index) => ({ dispatchId: `d${index}`, workerId: `w${index}`, teamId: 'parent',
      title: 'Task', state: 'completed', createdAt: '', updatedAt: '', resultExcerpt: 'Audit submitted',
      verdict: { status: index === 1 ? verdict : 'passed', decidedBy: 'manager', notes: `Review note ${index}` } }))
    const text = await render()
    expect(text.match(/dispatchIntent.worker.done/g)).toHaveLength(2)
    expect(text).toContain('dispatchIntent.group.done')
    expect(text).not.toContain('Review note')
    const review = verdict === 'pending' ? 'awaiting_review' : verdict
    expect(text).toContain(`dispatchIntent.worker.${review}`)
    expectBatchIcons(['kun', 'kun'])
    await act(async () => header().findByType('button').props.onClick())
    expect(JSON.stringify(renderer!.toJSON())).toContain('dispatchIntent.group.done')
    expect(renderer!.root.findAllByProps({ role: 'status' })).toHaveLength(0)
    const toggle = renderer!.root.findAllByType('button').find(b => b.children.includes('dispatchIntent.showDetails'))!
    await act(async () => toggle.props.onClick())
    expect(renderer!.root.findAllByProps({ 'data-dispatch-review': review })[0].children.join('')).toContain('Review note 1')
  })

  it('caps the stack at three and keeps the engine icon for refused and completed workers alike', async () => {
    const indices = [1, 2, 3, 4]
    state.intent = fixture({ state: 'failed', target: { workerIds: indices.map(i => `w${i}`), dispatchIds: indices.map(i => `d${i}`) } })
    state.intent.recommendation.assignments = indices.map(i => ({ agentId: i === 2 ? 'codex' : 'kun', label: `Job ${i}` }))
    state.dispatches = indices.map(i => ({ dispatchId: `d${i}`, workerId: `w${i}`, teamId: 'parent', title: `Job ${i}`,
      state: i === 2 ? 'failed' : 'completed', prelaunchDisposition: i === 2 ? 'refused' : undefined, createdAt: '', updatedAt: '' }))
    await render()
    expectBatchIcons(['kun', 'codex', 'kun', 'kun'])
  })

  it('shows the latest report, then scoped questions and replies with the same engine identities', async () => {
    const at = (n: number) => new Date(Date.now() + n * 1000).toISOString()
    state.intent = fixture({ state: 'running', target: { workerIds: ['w1', 'w2'], dispatchIds: ['d1', 'd2'] } })
    state.intent.recommendation.assignments = [{ label: 'Fix', agentId: 'codex' }, { label: 'Check', agentId: 'gemini' }]
    state.dispatches = [
      { teamId: 'parent', workerId: 'w2', dispatchId: 'd2', title: 'Check', createdAt: at(1), updatedAt: at(6),
        state: 'completed', workerReport: { outcome: 'succeeded', summary: 'Review passed', submittedAt: at(6) },
        capture: { changedFiles: 2, insertions: 21, deletions: 3 } },
      { teamId: 'parent', workerId: 'w1', dispatchId: 'd1', title: 'Fix', createdAt: at(0), updatedAt: at(4),
        state: 'accepted', turnId: 'turnA', startedAt: at(0) }
    ]
    state.rows = { w1: { turnId: 'turnA', state: 'working', currentTool: 'Read file', updatedAt: at(5) } }
    state.usage = { totalTokens: 1234, perWorker: [{ workerId: 'w2', label: 'Check', totalTokens: 1234 }],
      softExceeded: false, hardExceeded: false }
    const question: AdeQuestionRecord = { questionId: 'q', workerId: 'w1', dispatchId: 'd1', state: 'answered',
      question: 'Keep compatibility?', answer: 'Yes', answeredBy: 'user', createdAt: at(2), updatedAt: at(3) }
    state.questions = [question,
      { ...question, questionId: 'other', dispatchId: 'other', question: 'Other dispatch', state: 'open' },
      { ...question, questionId: 'wrong', workerId: 'w2', question: 'Wrong worker' }]
    const text = await render()
    expect(text).toContain('dispatchIntent.group.sessionUsage')
    expect(text).toContain('dispatchIntent.group.files')
    expect(text).not.toContain('Keep compatibility?')
    expectBatchIcons(['codex', 'gemini'])
    expect(header().findAll(isAgentIcon).map(node => node.props['data-agent-icon'])).toEqual(['kun', 'codex', 'gemini'])
    const activity = renderer!.root.findByProps({ 'data-crew-activity': true })
    const entries = () => activity.findAll(node => Boolean(node.props['data-crew-update']))
    expect(entries().map(row => row.props['data-crew-update'])).toEqual(['result'])
    expect(entries()[0].findAll(isAgentIcon).map(node => node.props['data-agent-icon'])).toEqual(['gemini', 'kun'])
    await act(async () => activity.findByType('button').props.onClick())
    expect(entries().map(row => row.props['data-crew-update'])).toEqual(['result', 'progress', 'reply', 'question', 'assigned', 'assigned'])
    expect(entries()[2].findAll(isAgentIcon).map(node => node.props['data-agent-icon'])).toEqual(['codex'])
    const all = JSON.stringify(renderer!.toJSON())
    expect(all).toContain('Keep compatibility?')
    expect(all).toContain('dispatchIntent.group.user')
    expect(all).not.toMatch(/Other dispatch|Wrong worker/)
    await act(async () => activity.findByType('button').props.onClick())
    expect(entries()).toHaveLength(1)
  })

  it('does not invent a lead reply or present a queued worker as waiting for an answer', async () => {
    state.intent = fixture({ state: 'running', target: { workerIds: ['w1', 'w2'], dispatchIds: ['d1', 'd2'] } })
    state.dispatches = [1, 2].map(i => ({ workerId: `w${i}`, dispatchId: `d${i}`, title: `Work ${i}`, teamId: 'parent',
      state: i === 1 ? 'accepted' : 'pending', createdAt: '', updatedAt: '' }))
    state.questions = [
      { workerId: 'w1', dispatchId: 'd1', questionId: 'legacy', state: 'answered', question: 'Original question',
        answer: 'Unknown author', createdAt: '', updatedAt: '' },
      { workerId: 'w2', dispatchId: 'd2', questionId: 'stale', state: 'open', question: 'Not delivered', createdAt: '', updatedAt: '' }
    ]
    await render()
    const activity = renderer!.root.findByProps({ 'data-crew-activity': true })
    await act(async () => activity.findByType('button').props.onClick())
    const history = JSON.stringify(renderer!.toJSON())
    expect(history).toContain('Original question')
    expect(history).not.toMatch(/Unknown author|Not delivered/)
    expect(activity.findAllByProps({ 'data-crew-update': 'reply' })).toHaveLength(0)
    await act(async () => header().findByType('button').props.onClick())
    expect(renderer!.root.findAllByProps({ role: 'status' })).toHaveLength(0)
  })

  it.each([false, true])('keeps the original question actionable when folded (waiting activity: %s)', async waiting => {
    state.intent = fixture({ state: 'running', target: { workerIds: ['w1', 'w2'], dispatchIds: ['d1', 'd2'] } })
    state.dispatches = [1, 2].map(i => ({ workerId: `w${i}`, dispatchId: `d${i}`, title: 'Review', teamId: 'parent',
      state: i === 1 ? 'completed' : 'accepted', turnId: `turn${i}`, createdAt: '', updatedAt: '' }))
    if (waiting) state.rows = { w2: { state: 'waiting', turnId: 'turn2', waitingReason: 'question', currentTool: 'ask_manager' } }
    state.questions = [1, 2].map(i => ({ workerId: `w${i}`, dispatchId: `d${i}`, questionId: `q${i}`,
      question: `Check ${i}?`, state: 'escalated', createdAt: '', updatedAt: '' }))
    await render()
    await act(async () => header().findByType('button').props.onClick())
    expect(header().findByProps({ 'data-crew-stack': true }).props.hidden).toBe(false)
    const notice = renderer!.root.findByProps({ role: 'status' })
    expect(notice.findByType('span').children.join('')).toContain('Check 2?')
    await act(async () => notice.findByType('button').props.onClick())
    expect(preview).toHaveBeenCalledWith('w2', 'ACP review')
  })

  it('shows a short safe Markdown result above task details without nested scrolling', async () => {
    state.intent = fixture({ state: 'completed', resultSummary: '## Findings\r\n- Fixed the preview\r\nTests passed' })
    const text = await render()
    const result = renderer!.root.findByProps({ 'data-dispatch-result': true })
    expect(text.indexOf('dispatchIntent.resultBatch')).toBeLessThan(text.indexOf('dispatchIntent.details'))
    expect(result.findByType('h5').props.id).toBe(result.props['aria-labelledby'])
    expect(result.findByType(AssistantMarkdown).props).toMatchObject({
      safeMarkdown: true, streaming: false, text: '## Findings\n- Fixed the preview\nTests passed'
    })
    expect(result.findAllByType('button')).toHaveLength(0)
    expect(result.findAll((node) => /overflow-y|max-h-/.test(node.props.className ?? ''))).toHaveLength(0)
    expect(result.findAllByType('details')).toHaveLength(0)
  })

  it.each([Array.from({ length: 40 }, (_, i) => `Finding ${i}`).join('\n'), 'Result '.repeat(200)])(
    'expands long results accessibly and keeps the full result in page flow', async (summary) => {
      state.intent = fixture({ state: 'completed', resultSummary: summary })
      await render()
      const result = renderer!.root.findByProps({ 'data-dispatch-result': true })
      const button = result.findByType('button')
      expect(button.props['aria-expanded']).toBe(false)
      expect(result.findByType(AssistantMarkdown).props.text.length).toBeLessThan(summary.length)
      expect(result.findByProps({ id: button.props['aria-controls'] })).toBeDefined()
      await act(async () => button.props.onClick())
      expect(button.props['aria-expanded']).toBe(true)
      expect(result.props['data-result-state']).toBe('expanded')
      expect(result.findByType(AssistantMarkdown).props.text).toBe(summary.trim())
      expect(result.findAll((node) => /overflow-y|max-h-/.test(node.props.className ?? ''))).toHaveLength(0)
      await act(async () => button.props.onClick())
      expect(button.props['aria-expanded']).toBe(false)
    })

  it.each([undefined, ' \r\n '])('explains an empty completed result without inventing success', async (summary) => {
    state.intent = fixture({ state: 'completed', resultSummary: summary })
    const text = await render()
    expect(text).toContain('dispatchIntent.resultMissing')
    expect(renderer!.root.findAllByType(AssistantMarkdown)).toHaveLength(0)
    expect(text).not.toContain('dispatchIntent.worker.passed')
  })

  it.each(['running', 'awaiting_parent', 'failed', 'cancelled'] as const)(
    'does not show an empty result section for %s', async (phase) => {
      state.intent = fixture({ state: phase })
      await render()
      expect(renderer!.root.findAllByProps({ 'data-dispatch-result': true })).toHaveLength(0)
    })

  it.each(['awaiting_parent', 'failed', 'cancelled'] as const)('preserves available findings in %s', async (phase) => {
    state.intent = fixture({ state: phase, resultSummary: 'Fixed the preview.\nCancelled: second task' })
    const text = await render()
    expect(text).toContain('Cancelled: second task')
    expect(renderer!.root.findAllByProps({ 'data-dispatch-result': true })).toHaveLength(1)
    expect(text).not.toContain('dispatchIntent.worker.passed')
  })


  it.each(['kun', 'codex', 'claude-code'])('shows the %s icon independently of the model', async (agentId) => {
    state.intent = fixture()
    state.intent.recommendation.assignments = [{ label: 'Task', agentId, model: 'gpt-5' }]
    await render()
    expect(headerIcons()).toHaveLength(1)
    expect(headerIcons()[0].props['data-agent-icon']).toBe(agentId)
    expect(headerIcons()[0].props['aria-hidden']).toBe(true)
    expect(headerIcons()[0].props.style).toMatchObject({ width: 15, height: 15 })
    expect(header().findAllByType(Split)).toHaveLength(0)
  })

  it('shows the common icon for a batch including derived agents', async () => {
    rememberAgentIconAliases([{ definition: { id: 'test-derived-kun', derivedFrom: 'kun' } }])
    try {
      state.intent = fixture()
      state.intent.recommendation.assignments![1].agentId = 'test-derived-kun'
      await render()
      expectBatchIcons(['kun', 'kun'])
    } finally {
      rememberAgentIconAliases([{ definition: { id: 'test-derived-kun' } }])
    }
  })

  it('keeps the same engine icons when live dispatch records arrive for a mixed batch', async () => {
    state.intent = fixture({ state: 'running', target: { workerIds: ['w1', 'w2'], dispatchIds: ['d1', 'd2'] } })
    state.intent.recommendation.assignments![1].agentId = 'codex'
    await render()
    expectBatchIcons(['kun', 'codex'])
    state.dispatches = [1, 2].map(i => ({ dispatchId: `d${i}`, workerId: `w${i}`, teamId: 'parent', title: 'Task',
      state: 'accepted', startedAt: '2026-10-22T02:00:00.000Z', createdAt: '', updatedAt: '' }))
    await act(async () => { renderer!.update(createElement(AgentDispatchGroup, { blocks: [block] })) })
    expectBatchIcons(['kun', 'codex'])
    expect(header().findAllByType(Split)).toHaveLength(0)
    expect(renderer!.root.findAll((node) => node.type === 'span' && node.props['data-route-label'])
      .map((node) => node.props['data-route-label'])).toEqual(['kun', 'codex'])
  })

  it('uses the legacy recommendation route when assignments are absent', async () => {
    state.intent = fixture()
    delete state.intent.recommendation.assignments
    state.intent.recommendation.agentId = 'claude-code'
    await render()
    expect(headerIcons()[0].props['data-agent-icon']).toBe('claude-code')
  })

  it('preserves the shared unknown-agent fallback', async () => {
    state.intent = fixture()
    state.intent.recommendation.assignments = [{ label: 'Custom', agentId: 'unknown-test-agent' }]
    await render()
    expect(headerIcons()[0].props['data-agent-icon']).toBe('unknown')
  })

  it('updates the header from draft routes before saving', async () => {
    state.intent = fixture({ state: 'paused' })
    await render()
    expect(headerIcons()[0].props['data-agent-icon']).toBe('kun')
    await act(async () => { renderer!.root.findByType(AgentDispatchIntentControls).props.onEdit(state.intent) })
    const pickers = () => renderer!.root.findAll((node) => node.type === 'button' && node.props['data-route-picker'])
    await act(async () => { pickers()[0].props.onClick() })
    expect(headerIcons().map((node) => node.props['data-agent-icon'])).toEqual(['codex', 'kun'])
    await act(async () => { pickers()[1].props.onClick() })
    expect(headerIcons()[0].props['data-agent-icon']).toBe('codex')
    expect(state.act).not.toHaveBeenCalled()
  })

  it('refreshes the header when the persisted route changes', async () => {
    state.intent = fixture()
    await render()
    expect(headerIcons()[0].props['data-agent-icon']).toBe('kun')
    state.intent.recommendation.assignments = [{ label: 'Task', agentId: 'codex' }]
    await act(async () => { renderer!.update(createElement(AgentDispatchGroup, { blocks: [block] })) })
    expect(headerIcons()[0].props['data-agent-icon']).toBe('codex')
  })

  it('shows the host-resolved worktree choice and clears its hint for an unvalidated draft route', async () => {
    state.intent = fixture({ state: 'paused' })
    state.intent.recommendation.assignments![0].workspaceIsolation = 'worktree'
    state.intent.recommendation.assignments![1].workspaceIsolation = 'local'
    const text = await render()
    expect(text).toContain('dispatchIntent.isolatedWorkspaceHint')
    const hints = () => renderer!.root.findAll((node) => node.type === 'p' &&
      node.props['data-dispatch-workspace-isolation'] === 'worktree')
    expect(hints()).toHaveLength(1)
    await act(async () => { renderer!.root.findByType(AgentDispatchIntentControls).props.onEdit(state.intent) })
    expect(hints()).toHaveLength(1)
    await act(async () => { renderer!.root.findAll((node) => node.type === 'button' && node.props['data-route-picker'])[0].props.onClick() })
    expect(hints()).toHaveLength(0)
    expect(state.act).not.toHaveBeenCalled()
  })

  it('confirms a held batch selection once without a later timer resume', async () => {
    state.intent = fixture()
    await render()
    state.act.mockImplementationOnce(async () => {
      state.intent = fixture({ state: 'paused', revision: 3, deadline: undefined })
      return state.intent
    })
    await act(async () => { renderer!.root.findAll(node => node.type === 'button' && node.props['data-route-picker'])[1].props.onClick() })
    await act(async () => { renderer!.update(createElement(AgentDispatchGroup, { blocks: [block] })) })
    await act(async () => { await renderer!.root.findByType(AgentDispatchIntentControls).props.onStart() })
    await act(async () => { vi.advanceTimersByTime(11_000) })
    expect(state.act).toHaveBeenCalledTimes(2)
    expect(state.act).toHaveBeenLastCalledWith('update', { recommendation: { assignments: [routes[0],
      { agentId: 'codex', model: 'gpt-5', credentialMode: 'native-login' }] } }, true)
  })

  it('switches one worker route from a counting-down batch card', async () => {
    state.intent = fixture()
    const text = await render()
    expect(text).toContain('dispatchIntent.group.title:{\\"count\\":2}')
    expect(text).toContain('dispatchIntent.autoIn:{\\"time\\":\\"0:42\\"}')
    const pickers = renderer!.root.findAll((node) => node.type === 'button' && node.props['data-route-picker'])
    expect(pickers).toHaveLength(2)
    state.act.mockImplementation(async (action: string) => {
      if (action !== 'pause') return undefined
      state.intent = fixture({ state: 'paused', revision: 3, deadline: undefined })
      return state.intent
    })
    await act(async () => { pickers[1].props.onClick() })
    // The pick pauses the countdown and stays local; nothing restarts the window yet.
    expect(state.act).toHaveBeenCalledTimes(1)
    expect(state.act).toHaveBeenCalledWith('pause')
    await act(async () => { renderer!.update(createElement(AgentDispatchGroup, { blocks: [block] })) })
    expect(JSON.stringify(renderer!.toJSON())).toContain('dispatchIntent.holdHint:{\\"seconds\\":10}')
    expect(renderer!.root.findAll((node) => node.type === 'button' && node.props['data-route-picker'] === 'codex')).toHaveLength(1)

    // Another touch inside the window pushes the restart out again.
    await act(async () => { vi.advanceTimersByTime(9_000) })
    await act(async () => { renderer!.root.findAll((node) => node.type === 'button' && node.props['data-route-picker'])[1].props.onClick() })
    await act(async () => { vi.advanceTimersByTime(9_000) })
    expect(state.act).toHaveBeenCalledTimes(1)

    await act(async () => { vi.advanceTimersByTime(1_000) })
    expect(state.act).toHaveBeenCalledTimes(2)
    expect(state.act).toHaveBeenLastCalledWith('update', { recommendation: { assignments: [routes[0],
      { agentId: 'codex', model: 'gpt-5', credentialMode: 'native-login' }] } })
  })

  it('keeps the pickers usable while the hold\'s own pause is in flight', async () => {
    state.intent = fixture()
    await render()
    let resolvePause!: (value: AgentDispatchIntentView) => void
    state.act.mockImplementation((action: string) => action === 'pause'
      ? new Promise<AgentDispatchIntentView>((resolve) => { resolvePause = resolve }) : Promise.resolve(undefined))
    const picker = () => renderer!.root.findAll((node) => node.type === 'button' && node.props['data-route-picker'])[0]
    await act(async () => { picker().props.onClick() })
    state.busy = true
    await act(async () => { renderer!.update(createElement(AgentDispatchGroup, { blocks: [block] })) })
    // A disabled chip would swallow the click that opened its menu.
    expect(picker().props.disabled).toBe(false)
    state.busy = false
    await act(async () => { resolvePause(fixture({ state: 'paused', revision: 3, deadline: undefined })) })
  })

  it('shows why Kun refused a held switch instead of silently reverting', async () => {
    state.intent = fixture()
    await render()
    state.act.mockImplementation(async (action: string) => {
      if (action === 'pause') {
        state.intent = fixture({ state: 'paused', revision: 3, deadline: undefined })
        return state.intent
      }
      state.error = 'Codex is signed out'
      return undefined
    })
    await act(async () => { renderer!.root.findAll((node) => node.type === 'button' && node.props['data-route-picker'])[0].props.onClick() })
    await act(async () => { vi.advanceTimersByTime(10_000) })
    expect(state.act).toHaveBeenLastCalledWith('update', expect.anything())
    await act(async () => { renderer!.update(createElement(AgentDispatchGroup, { blocks: [block] })) })
    expect(JSON.stringify(renderer!.toJSON())).toContain('dispatchIntent.routeUpdateFailed:{\\"message\\":\\"Codex is signed out\\"}')
  })

  it('keeps the hold open while a picked Agent still loads its models', async () => {
    state.intent = fixture()
    await render()
    state.act.mockImplementation(async (action: string) => {
      if (action !== 'pause') return undefined
      state.intent = fixture({ state: 'paused', revision: 3, deadline: undefined })
      return state.intent
    })
    await act(async () => { renderer!.root.findAll((node) => node.props['data-route-pending'])[0].props.onClick(true) })
    await act(async () => { renderer!.root.findAll((node) => node.type === 'button' && node.props['data-route-picker'])[1].props.onClick() })
    await act(async () => { renderer!.root.findAll((node) => node.props['data-route-pending'])[0].props.onClick(true) })
    await act(async () => { vi.advanceTimersByTime(30_000) })
    // Neither an update nor a resume while the pick is still loading.
    expect(state.act).toHaveBeenCalledTimes(1)
    await act(async () => { renderer!.root.findAll((node) => node.props['data-route-pending'])[0].props.onClick(false) })
    await act(async () => { vi.advanceTimersByTime(10_000) })
    expect(state.act).toHaveBeenLastCalledWith('update', expect.anything())
  })

  it('updates a waiting card at once when no countdown is running', async () => {
    state.intent = fixture({ state: 'pending_confirmation', deadline: undefined })
    await render()
    await act(async () => { renderer!.root.findAll((node) => node.type === 'button' && node.props['data-route-picker'])[0].props.onClick() })
    expect(state.act).toHaveBeenCalledWith('update', { recommendation: { assignments: [
      { agentId: 'codex', model: 'gpt-5', credentialMode: 'native-login' }, routes[1]] } })
    expect(state.act).not.toHaveBeenCalledWith('pause')
  })

  it('tells ask-for-approval users the card starts if nobody replies', async () => {
    state.intent = fixture({}, 'ask-for-approval')
    expect(await render()).toContain('dispatchIntent.autoIfNoReply:{\\"time\\":\\"0:42\\"}')
  })

  it('locks routes and shows live worker progress once admitted', async () => {
    state.intent = fixture({ state: 'running', deadline: undefined, target: { threadId: 'parent', workerIds: ['w1', 'w2'], dispatchIds: ['d1', 'd2'] } })
    state.dispatches = [1, 2].map((index) => ({ dispatchId: `d${index}`, workerId: `w${index}`, teamId: 'parent',
      title: 'work', state: 'accepted', turnId: `t${index}`, createdAt: '', updatedAt: '' }))
    state.rows = { w1: { unitId: 'w1', threadId: 'w1', turnId: 't1', state: 'working', currentTool: 'read_file' } }
    const text = await render()
    expect(renderer!.root.findAll((node) => node.props['data-route-picker'])).toHaveLength(0)
    expect(renderer!.root.findAll((node) => node.type === 'span' && node.props['data-route-label'])).toHaveLength(2)
    expect(text).toContain('read_file')
    const view = renderer!.root.findAll((node) => node.type === 'button' &&
      node.props['aria-label'] === 'dispatchIntent.viewProcess · Cursor review')[0]
    await act(async () => { view.props.onClick() })
    // The worker opens in its own right-panel tab, labelled like its card row.
    expect(preview).toHaveBeenCalledWith('w1', expect.any(String))
  })

  it('keeps another conversation\'s card read-only', async () => {
    state.intent = fixture()
    state.activeThreadId = 'other'
    await render()
    expect(renderer!.root.findAll((node) => node.props['data-route-picker'])).toHaveLength(0)
    expect(renderer!.root.findAll((node) => node.props['data-controls'] === 'read-only')).toHaveLength(1)
  })

  it('opens the requested worker from a cancelled historical card without live rows', async () => {
    state.intent = fixture({ state: 'cancelled', deadline: undefined, target: { threadId: 'parent', workerIds: ['w1', 'w2'] } })
    state.rows = {}
    await render()
    expectBatchIcons(['kun', 'kun'])
    const view = renderer!.root.findAll((node) => node.type === 'button' &&
      node.props['aria-label'] === 'dispatchIntent.viewProcess · Cursor review')[0]
    expect(view).toBeDefined()
    await act(async () => { view.props.onClick() })
    expect(preview).toHaveBeenCalledWith('w1', expect.any(String))
    expect(state.act).not.toHaveBeenCalled()
  })

  it('rolls up three workers, ticks one shared clock and freezes completion timing', async () => {
    state.intent = fixture({ state: 'running', deadline: undefined,
      target: { workerIds: ['w1', 'w2', 'w3'], dispatchIds: ['d1', 'd2', 'd3'] } })
    state.intent.recommendation.assignments!.push({ label: 'Third task', agentId: 'codex' })
    state.dispatches = [1, 2, 3].map((index) => ({ dispatchId: `d${index}`, workerId: `w${index}`, teamId: 'parent',
      title: 'Task', state: index === 3 ? 'completed' : 'accepted', turnId: `t${index}`,
      startedAt: '2026-10-22T02:00:00.000Z', ...(index === 3 ? { finishedAt: '2026-10-22T02:00:10.000Z', resultExcerpt: 'All tests passed' } : {}),
      createdAt: '', updatedAt: '' }))
    await render()
    const text = () => JSON.stringify(renderer!.toJSON())
    expect(text()).toContain('dispatchIntent.group.working:{\\"count\\":2}')
    expect(text()).toContain('dispatchIntent.group.done:{\\"count\\":1}')
    expect(text()).toContain('All tests passed')
    expect(text()).toContain('dispatchIntent.worker.done')
    expect(text()).not.toContain('dispatchIntent.worker.awaiting_review')
    expect(vi.getTimerCount()).toBe(1)
    await act(async () => { vi.advanceTimersByTime(2_000) })
    expect(renderer!.root.findAllByProps({ 'data-dispatch-elapsed': true }).map((node) => node.children[0])).toEqual(['0:20', '0:20', '0:10'])
    state.dispatches = state.dispatches.map((entry) => ({ ...entry, state: 'completed', finishedAt: '2026-10-22T02:00:20.000Z' }))
    await act(async () => { renderer!.update(createElement(AgentDispatchGroup, { blocks: [block] })) })
    expect(vi.getTimerCount()).toBe(0)
    await act(async () => { vi.advanceTimersByTime(60_000) })
    expect(renderer!.root.findAllByProps({ 'data-dispatch-elapsed': true }).map((node) => node.children[0])).toEqual(['0:20', '0:20', '0:20'])
  })

  it('discloses workers accessibly without hiding attention or the control footer', async () => {
    state.intent = fixture({ state: 'running', target: { workerIds: ['w1', 'w2'], dispatchIds: ['d1', 'd2'] } })
    state.dispatches = [1, 2].map((index) => ({ dispatchId: `d${index}`, workerId: `w${index}`, teamId: 'parent',
      title: 'Task', state: 'accepted', turnId: `t${index}`, createdAt: '', updatedAt: '' }))
    state.rows = { w1: { unitId: 'w1', threadId: 'w1', turnId: 't1', state: 'waiting', waitingReason: 'approval' } }
    await render()
    const trigger = header().findByType('button')
    expect(trigger.props['aria-expanded']).toBe(true)
    expect(trigger.props['aria-controls']).toBeTruthy()
    await act(async () => { trigger.props.onClick() })
    expect(trigger.props['aria-expanded']).toBe(false)
    expect(renderer!.root.findAll((node) => node.type === 'li' && node.props['data-dispatch-assignment'] !== undefined)).toHaveLength(0)
    expect(JSON.stringify(renderer!.toJSON())).toContain('dispatchIntent.waitingReason.approval')
    expect(renderer!.root.findAllByProps({ 'data-controls': 'interactive' })).toHaveLength(1)
    await act(async () => { renderer!.root.findAllByType('button').find((node) => node.children.includes('dispatchIntent.timeline.viewRequest'))!.props.onClick() })
    expect(preview).toHaveBeenCalledWith('w1', 'Cursor review')
    await act(async () => { trigger.props.onClick() })
    expect(renderer!.root.findAll((node) => node.type === 'li' && node.props['data-dispatch-assignment'] !== undefined)).toHaveLength(2)
  })

  it('shows stale status and retries the intent and task history rather than guessing completion', async () => {
    state.intent = fixture({ state: 'completed', target: { workerIds: ['w1', 'w2'], dispatchIds: ['d1', 'd2'] } })
    state.loadFailed = true
    const text = await render()
    expect(text).toContain('dispatchIntent.group.stale')
    expect(text).toContain('dispatchIntent.worker.unknown')
    const retry = renderer!.root.findAllByType('button').find((node) => node.children.includes('dispatchIntent.group.retry'))!
    await act(async () => { retry.props.onClick() })
    expect(state.refresh).toHaveBeenCalledTimes(1)
    expect(state.reload).toHaveBeenCalledTimes(1)
  })

  it.each(['review', 'report', 'partial'] as const)('keeps %s problems visible and navigable after folding a mixed batch', async (problem) => {
    state.intent = fixture({ state: 'running', target: { workerIds: ['w1', 'w2'], dispatchIds: ['d1', 'd2'] } })
    state.dispatches = [
      { dispatchId: 'd1', workerId: 'w1', teamId: 'parent', title: 'Task', state: 'completed', turnId: 't1',
        createdAt: '', updatedAt: '', verdict: { status: problem === 'review' ? 'rejected' : 'pending', checks: [], notes: 'Fix validation' },
        ...(problem !== 'review' ? { workerReport: { summary: 'Unresolved checks', outcome: problem === 'partial' ? 'partial' as const : 'failed' as const, submittedAt: '' } } : {}) },
      { dispatchId: 'd2', workerId: 'w2', teamId: 'parent', title: 'Task', state: 'accepted', turnId: 't2', createdAt: '', updatedAt: '' }
    ]
    await render()
    await act(async () => { header().findByType('button').props.onClick() })
    const text = JSON.stringify(renderer!.toJSON())
    expect(text).toContain(problem === 'review' ? 'dispatchIntent.worker.rejected'
      : `dispatchIntent.group.report.${problem === 'partial' ? 'partial' : 'failed'}`)
    expect(text).toContain(problem === 'review' ? 'Fix validation' : 'Unresolved checks')
    await act(async () => { renderer!.root.findAllByType('button').find((node) => node.children.includes('dispatchIntent.view'))!.props.onClick() })
    expect(preview).toHaveBeenCalledWith('w1', 'Cursor review')
  })

  it('renders nothing for a process run without dispatch cards', async () => {
    await act(async () => { renderer = create(createElement(AgentDispatchGroup, { blocks: [{ ...block, meta: {} } as ChatBlock] })) })
    expect(renderer!.toJSON()).toBeNull()
  })
})
