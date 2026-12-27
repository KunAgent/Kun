import { createElement } from 'react'
import { act, create, type ReactTestInstance, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { kunDelegationAbortPath } from '@shared/kun-endpoints'
import type { ChatBlock, ToolBlock } from '../../agent/types'
import { conversationRows, executionMs } from './conversation-subagent-rows'
import { ConversationRuns } from './ConversationSubagentList'
import { ConversationQueue, ConversationSubagentEmpty } from './ConversationSubagentControls'

const api = vi.hoisted(() => ({ selectThread: vi.fn(), getThreadDetail: vi.fn(), runtimeRequest: vi.fn() }))
vi.mock('../../store/chat-store', () => ({ useChatStore: (select: (s: typeof api) => unknown) => select(api) }))
vi.mock('../../agent/registry', () => ({ getProvider: () => api }))
vi.mock('../../agent/runtime-client', () => ({ rendererRuntimeClient: api }))
vi.mock('react-i18next', () => ({
  initReactI18next: { type: '3rdParty', init: () => undefined },
  useTranslation: () => ({ t: (key: string) => key })
}))

function run(id: string, child: Record<string, unknown> = {}): ToolBlock {
  return { id, kind: 'tool', summary: id, status: 'running', meta: {
    toolName: 'delegate_task', child: { childId: id, childStatus: 'running', ...child }
  } }
}

function text(node: ReactTestInstance): string {
  return node.children.map((child) => typeof child === 'string' ? child : text(child)).join('')
}

describe('conversation run projection', () => {
  it('keeps a terminal legacy result over a stale duplicate but accepts a resumed attempt', () => {
    const old: ToolBlock = { ...run('old'), meta: { toolName: 'delegate_task' },
      detail: JSON.stringify({ childId: 'a', status: 'completed', durationMs: 3200, usage: { totalTokens: 22 } }) }
    const rows = conversationRows([old, run('a')])
    expect(rows).toHaveLength(1)
    expect(rows[0]).toMatchObject({ status: 'done', tokens: 22 })
    expect(executionMs(rows[0]!, Date.now())).toBe(3200)
    expect(conversationRows([old, run('a', { resumeCount: 1 })])[0]?.status).toBe('running')
  })

  it('excludes worker and internal lookup rows but recognizes an explicit Ultra delegation', () => {
    const ultra = run('ultra', { childProfile: 'explore' })
    ultra.meta = { ...ultra.meta, ultraStage: 'Ultra · Explore', callId: 'call_kun_ultra_explore_1' }
    const rows = conversationRows([run('worker', { childLauncher: 'manager-worker' }),
      run('fast', { childLauncher: 'fast_context' }), { ...run('early'), meta: { toolName: 'fast_context' } }, ultra])
    expect(rows.map((row) => row.ultra)).toEqual(['ultraExplore'])
  })

  it('keeps ordinary explore delegations and excludes actual fast_context calls with the same profile', () => {
    const explore = { childProfile: 'explore' }
    const legacy = { ...run('old'), meta: { toolName: ' delegate_task ' },
      detail: JSON.stringify({ childId: 'old', profile: 'explore', status: 'completed' }) }
    const rows = conversationRows([run('regular', explore), legacy,
      run('internal', { ...explore, childLauncher: 'fast_context' }),
      { ...run('lookup'), meta: { toolName: 'fast_context', child: { ...explore, childId: 'lookup' } } }])
    expect(rows.map((row) => row.childId)).toEqual(['old', 'regular'])
  })

  it('does not turn unknown timing, invalid metrics or queue wait into execution time', () => {
    const rows = conversationRows([run('a', { durationMs: -10, totalTokens: NaN }),
      { ...run('q', { childStatus: 'queued', durationMs: 2500, detached: true }), status: 'success' }])
    expect(rows[0]?.status).toBe('queued')
    expect(rows.map((row) => executionMs(row, Date.now()))).toEqual([undefined, undefined])
    expect(rows[1]?.tokens).toBeUndefined()
  })
})

describe('conversation run controls', () => {
  let renderer: ReactTestRenderer | undefined
  beforeEach(() => {
    ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
    vi.resetAllMocks()
  })
  afterEach(async () => {
    await act(async () => renderer?.unmount())
    vi.useRealTimers()
    renderer = undefined
  })
  async function renderRuns(blocks: ChatBlock[]): Promise<ReactTestInstance> {
    await act(async () => { renderer = create(createElement(ConversationRuns, { rows: conversationRows(blocks) })) })
    return renderer!.root
  }

  it('orders groups, aggregates once per child and sends pending review to the child only', async () => {
    const approval: ChatBlock = { kind: 'approval', id: 'pending', status: 'pending', summary: 'review', approvalId: 'p',
      meta: { child: { childId: 'review', parentThreadId: 'parent', parentTurnId: 'turn', childSeq: 1, childStatus: 'running' } } }
    const done = run('done', { childStatus: 'completed', totalTokens: 23, durationMs: 2000 })
    const root = await renderRuns([run('live', { totalTokens: 12, durationMs: 1000 }), run('review'), approval,
      run('queued', { childStatus: 'queued' }), done, done])
    expect(root.findAllByType('section').map((s) => s.props['aria-label'])).toEqual([
      'conversationRunsAttention', 'subagentStatusRunning', 'subagentStatusQueued', 'conversationRunsEnded'
    ])
    expect(text(root)).toContain('35 tokens')
    expect(text(root)).toContain('conversationSubagentsTime 0:03')
    await act(async () => root.findAllByProps({ 'data-testid': 'conversation-subagent-row' })[0]!.props.onClick())
    expect(api.selectThread).toHaveBeenCalledWith('review')
    expect(api.runtimeRequest).not.toHaveBeenCalled()
    expect(api.getThreadDetail).not.toHaveBeenCalled()
  })

  it('ticks recorded queue wait separately without inventing times or fetching steps', async () => {
    vi.useFakeTimers({ toFake: ['Date', 'setInterval', 'clearInterval'] })
    vi.setSystemTime(new Date('2026-01-01T00:01:05Z'))
    const root = await renderRuns([
      run('done', { childStatus: 'completed', durationMs: 4000 }),
      run('unknown', { childStatus: 'queued' }),
      { ...run('waiting', { childStatus: 'queued' }), createdAt: '2026-01-01T00:00:00Z' }
    ])
    const [waiting, unknown] = root.findAllByProps({ 'data-testid': 'conversation-subagent-row' })
    expect(text(waiting!)).toContain('1:05')
    expect(text(unknown!)).not.toMatch(/\d+:\d\d/)
    await act(async () => { vi.advanceTimersByTime(1000) })
    expect(text(waiting!)).toContain('1:06')
    expect(text(root)).toContain('conversationSubagentsTime 0:04')
    await act(async () => waiting!.props.onClick())
    expect(api.getThreadDetail).not.toHaveBeenCalled()
    expect(root.findAllByType('ol')).toHaveLength(0)
  })

  it('offers a separate native stop action while awaiting permission, never for external review', async () => {
    api.runtimeRequest.mockResolvedValue({ ok: true, body: '{"aborted":true}' })
    const external = { source: 'codex', status: 'awaiting', childThreadId: 'xsub_review' }
    const root = await renderRuns([
      { kind: 'approval', id: 'pending', status: 'pending', summary: 'review', approvalId: 'p',
        meta: { child: { childId: 'native', parentThreadId: 'parent', parentTurnId: 'turn', childSeq: 1, childStatus: 'running' } } },
      { ...run('external'), meta: { externalSubagent: external } }
    ])
    const rows = root.findAllByProps({ 'data-testid': 'conversation-subagent-row' })
    expect(rows).toHaveLength(2)
    for (const row of rows) expect(row.findAllByProps({ 'data-testid': 'subagent-stop-button' })).toHaveLength(0)
    const stop = root.findByProps({ 'data-testid': 'subagent-stop-button' })
    await act(async () => stop.props.onClick({ stopPropagation: vi.fn() }))
    expect(api.runtimeRequest).toHaveBeenCalledTimes(1)
    expect(api.runtimeRequest).toHaveBeenCalledWith(kunDelegationAbortPath('native'), 'POST')
    expect(api.selectThread).not.toHaveBeenCalled()
  })

  it('does not use a native fallback child ID or expose Kun stop for external runs', async () => {
    const external = { version: 1, source: 'codex', status: 'running', profile: 'explorer' }
    const root = await renderRuns([{ ...run('external'), meta: { ...run('fake').meta, externalSubagent: external } }])
    expect(root.findByProps({ 'data-testid': 'conversation-subagent-row' }).props.disabled).toBe(true)
    expect(root.findAllByProps({ 'data-testid': 'subagent-stop-button' })).toHaveLength(0)
  })

  it('loads only the expanded child and opens or stops that same child', async () => {
    api.getThreadDetail.mockResolvedValue({ blocks: [{ kind: 'tool', id: 'step', summary: 'Inspect manifest', status: 'success' }] })
    api.runtimeRequest.mockResolvedValue({ ok: true, body: '{"aborted":true}' })
    const root = await renderRuns([run('other'), run('target')])
    expect(api.getThreadDetail).not.toHaveBeenCalled()
    await act(async () => root.findAllByProps({ 'data-testid': 'conversation-subagent-row' })[0]!.props.onClick())
    expect(api.getThreadDetail).toHaveBeenCalledTimes(1)
    expect(api.getThreadDetail).toHaveBeenCalledWith('target', expect.objectContaining({ priority: 'background' }))
    expect(text(root)).toContain('Inspect manifest')
    const open = root.findAllByType('button').find((node) => text(node) === 'subagentOpenSession')!
    await act(async () => open.props.onClick())
    expect(api.selectThread).toHaveBeenCalledWith('target')
    await act(async () => root.findByProps({ 'data-testid': 'subagent-stop-button' }).props.onClick({ stopPropagation: vi.fn() }))
    expect(api.runtimeRequest).toHaveBeenCalledWith(kunDelegationAbortPath('target'), 'POST')
  })

  it('offers the roles switch from the empty state', async () => {
    const onRoles = vi.fn()
    await act(async () => { renderer = create(createElement(ConversationSubagentEmpty, { onRoles })) })
    await act(async () => renderer!.root.findByType('button').props.onClick())
    expect(onRoles).toHaveBeenCalledOnce()
  })

  it('only submits changed integer concurrency limits within the IPC range', async () => {
    const onSave = vi.fn()
    await act(async () => { renderer = create(createElement(ConversationQueue, { onSave, limit: 3 })) })
    for (const value of ['', '0', '3', '3.5', '257', '1', '256']) {
      await act(async () => renderer!.root.findByType('input').props.onChange({ target: { value } }))
      await act(async () => renderer!.root.findByType('form').props.onSubmit({ preventDefault: vi.fn() }))
    }
    expect(onSave.mock.calls).toEqual([[1], [256]])
  })
})
