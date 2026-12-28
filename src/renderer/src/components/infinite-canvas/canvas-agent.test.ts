// @vitest-environment jsdom
import { act, createElement, type ComponentProps } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { NormalizedThread, ThreadEventSink } from '../../agent/types'
import { CanvasAgent } from './CanvasAgent'
import { AttentionContext } from './canvas-attention'
import { ConnectionContext } from './canvas-connections'
import { canvasEditReview, type ApprovalBlock } from './canvas-edit-review'

const provider = vi.hoisted(() => ({
  listThreads: vi.fn(), getThreadSummary: vi.fn(), getThreadDetail: vi.fn(),
  subscribeThreadEvents: vi.fn(), createThread: vi.fn(), sendUserMessage: vi.fn(), interruptTurn: vi.fn(), submitApprovalDecision: vi.fn(), submitUserInputResponse: vi.fn()
}))
const state = vi.hoisted(() => ({
  activeThreadId: 'global', runtimeConnection: 'ready', threads: [] as NormalizedThread[], clawChannels: [],
  selectThread: vi.fn(), sendMessage: vi.fn(), interrupt: vi.fn(), refreshThreads: vi.fn()
}))
vi.mock('../../agent/registry', () => ({ getProvider: () => provider }))
vi.mock('../../store/chat-store', () => ({ useChatStore: Object.assign(
  (select: (s: typeof state) => unknown) => select(state), {
    getState: () => state,
    setState: (update: (s: typeof state) => Partial<typeof state>) => Object.assign(state, update(state))
  }) }))
vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key, i18n: { language: 'en' } }) }))
vi.mock('../../i18n', () => ({ default: { t: (key: string) => key, language: 'en' } }))

type Props = ComponentProps<typeof CanvasAgent>
const thread = (id: string): NormalizedThread => ({
  id, workspace: '/project/', title: `Session ${id}`, updatedAt: '2026-10-10', model: 'model',
  mode: 'agent', agentSurface: 'code', approvalPolicy: 'on-request', sandboxMode: 'read-only', approvalReviewer: 'user'
})
const card = (id: string, props: Partial<Props> = {}) => ({
  id, active: true, root: '/project', threadId: id, draft: `draft ${id}`,
  onDraft: vi.fn(), onThread: vi.fn(), onOpen: vi.fn(), ...props
})
function deferred<T>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>(done => { resolve = done })
  return { promise, resolve }
}
let host: HTMLDivElement
let renderer: Root
async function render(...cards: Props[]): Promise<void> {
  await act(async () => renderer.render(cards.map(props => createElement(CanvasAgent, { ...props, key: props.id }))))
}
function click(selector: string, index = 0): void {
  host.querySelectorAll<HTMLButtonElement>(selector)[index].click()
}
const send = '[aria-label="Send"]'
it('opens a lab draft without sending or binding the current conversation', async () => {
  provider.createThread.mockResolvedValueOnce(thread('lab-only'))
  const branch = card('lab', { threadId: undefined, branch: true, draft: 'Why does the light bend?' })
  await render(branch)
  expect(host.querySelector('textarea')?.value).toBe(branch.draft)
  expect(provider.createThread).not.toHaveBeenCalled()
  await act(async () => click('.canvas-agent-new'))
  expect(branch.onThread).toHaveBeenCalledWith('lab-only', 'Session lab-only')
  expect(provider.sendUserMessage).not.toHaveBeenCalled()
})
beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  host = document.createElement('div')
  document.body.append(host)
  renderer = createRoot(host)
  state.threads = [thread('global')]
  provider.listThreads.mockResolvedValue([])
  provider.getThreadSummary.mockImplementation(async (id: string) => thread(id))
  provider.getThreadDetail.mockImplementation(async (id: string) => ({ latestSeq: 7,
    blocks: [{ id: 'msg', kind: 'assistant', text: `Reply ${id}` }] }))
  provider.subscribeThreadEvents.mockImplementation((_id, _seq, _sink, signal: AbortSignal) =>
    new Promise<void>(done => signal.addEventListener('abort', () => done(), { once: true })))
  provider.sendUserMessage.mockImplementation(async (id: string) => ({ threadId: id, turnId: `turn-${id}` }))
})
afterEach(() => {
  act(() => renderer.unmount())
  host.remove()
  vi.useRealTimers()
  vi.unstubAllGlobals()
  expect(state.activeThreadId).toBe('global')
  for (const action of [state.selectThread, state.sendMessage, state.interrupt, state.refreshThreads]) {
    expect(action).not.toHaveBeenCalled()
  }
  vi.resetAllMocks()
})

describe('CanvasAgent activity', () => {
  const ask = { id: 'input', turnId: 'turn', requestId: 'gate', kind: 'user_input', live: true, status: 'pending',
    questions: [{ id: 'theme', question: 'Choose a theme', header: 'Theme', options: [{ label: 'Dark', description: 'Low light' }] }] }
  const running = { latestSeq: 8, activeTurn: { id: 'turn' }, latestTurnId: 'turn', latestTurnStartedAtMs: 1798233000000, blocks: [ask] }
  const view = (index: number) => act(async () => click('.ic-activity-bar button', index))

  it('reports the real turn without clearing on phase changes, and opens the verified manager', async () => {
    vi.useFakeTimers()
    const report = vi.fn(), onTeam = vi.fn()
    const c = card('window', { threadId: 'manager', onTeam })
    provider.getThreadDetail.mockResolvedValue(running)
    await act(async () => renderer.render(createElement(AttentionContext.Provider, { value: report }, createElement(CanvasAgent, c))))
    expect(report).toHaveBeenLastCalledWith('window', 'waiting', running.latestTurnStartedAtMs, 'turn')
    await act(async () => click('.canvas-agent-bar button'))
    expect(onTeam).toHaveBeenCalledWith('manager')
    report.mockClear()
    const sink: ThreadEventSink = provider.subscribeThreadEvents.mock.calls[0][2]
    provider.getThreadDetail.mockResolvedValue({ ...running, latestTurnId: 'queued', blocks: [] })
    await act(async () => { sink.onDeltas([]); await vi.advanceTimersByTimeAsync(650) })
    provider.getThreadDetail.mockResolvedValue({ ...running, latestSeq: 9, activeTurn: null, latestTurnStatus: 'completed' })
    await act(async () => { sink.onTurnComplete({ threadId: 'manager', turnId: 'turn', status: 'completed', seq: 9 }); await vi.advanceTimersByTimeAsync(40) })
    expect(report.mock.calls).toEqual([['window', 'running', undefined, 'turn'], ['window', 'completed', undefined, 'turn']])
    await render()
    expect(report).toHaveBeenLastCalledWith('window')
  })

  it('counts background envelopes separately from live gates without exposing their contents', async () => {
    provider.getThreadDetail.mockResolvedValue({ ...running, blocks: [ask, { ...ask, id: 'old', live: false },
      { kind: 'user', id: 'graph', text: 'private control', meta: { messageSource: 'graph_runtime' } },
      { kind: 'user', id: 'sub', text: '<background_subagent_completed><label>private</label><child_id>private</child_id><status>failed</status><error>private</error></background_subagent_completed>' },
      { kind: 'user', id: 'shell', text: '<background_shell_completed><session_id>private</session_id><command>private</command><exit_code>7</exit_code><output_preview>private</output_preview><hint>private</hint></background_shell_completed>' },
      { kind: 'user', id: 'team', text: '<kun_worker_updates>private</kun_worker_updates>' },
      { kind: 'reasoning', id: 'think', text: 'private' }] })
    await render(card('a'))
    expect(host.querySelector('.ic-notifications')?.textContent).toContain('Updates · 4')
    expect(host.textContent).toContain('Needs you · 1')
    expect(host.querySelector('.ic-activity-notices')).toBeNull()
    await act(async () => click('.ic-notifications'))
    expect(host.textContent).toContain('Background command · Exit 7')
    expect(host.textContent).toContain('Subtask · Failed')
    expect(host.textContent).toContain('Team progress update')
    expect(host.innerHTML).not.toMatch(/private|kun_worker_updates|background_subagent_completed/)
  })

  it('expands only structured sanitized command results, never arguments, terminal IDs or internal notices', async () => {
    const result = (id: string, output: string, extra = {}) => ({ kind: 'tool', id, status: 'success',
      toolKind: 'command_execution', summary: 'private command', meta: { toolName: 'bash',
        toolPresentation: { version: 1, source: 'native', kind: 'execute',
          terminals: [{ terminalId: 'private', command: 'private', output }] }, ...extra } })
    provider.getThreadDetail.mockResolvedValue({ latestSeq: 7, blocks: [
      result('valid', '\x1b[32mChecks passed\x1b[0m\ntoken=private\nhttps://example.org/?query=private'),
      result('ask', 'private', { sourceItemKind: 'tool_call' }),
      result('child', 'private', { child: true }), result('split', 'PASSWORD=\nprivate'),
      result('control', '<background_shell_completed>private</background_shell_completed>'),
      result('browser', 'private', { toolName: 'browser_use' }), result('suppressed', 'private', { toolCallSuppressed: true })
    ] })
    await render(card('a', { focusWindow: vi.fn(), detailLevel: 'full' }))
    await view(1)
    const rows = host.querySelectorAll<HTMLDetailsElement>('.ic-activity-row details')
    expect(rows).toHaveLength(1)
    expect(host.textContent).not.toContain('Checks passed')
    act(() => { rows[0].open = true; rows[0].dispatchEvent(new Event('toggle')) })
    expect(host.textContent).toContain('Checks passed')
    expect(host.innerHTML).not.toContain('private')
    expect(host.querySelector('.ic-activity-row [data-message-id]')).toBeNull()
  })

  it('only renders real, scoped activity on demand and restores the same reader and draft', async () => {
    const c = card('a', { focusWindow: vi.fn(), detailLevel: 'full' })
    const edit = { kind: 'tool', toolKind: 'file_change', status: 'success', summary: 'edit' }
    provider.getThreadDetail.mockResolvedValue({ latestSeq: 5, blocks: [
      { kind: 'assistant', id: 'msg', text: 'Reading here' },
      { kind: 'tool', id: 'cmd', status: 'error', toolKind: 'command_execution', summary: 'private command',
        detail: 'private stderr', meta: { toolName: 'bash', exit_code: 2, session_id: 'private', command: 'private',
          toolPresentation: { error: 'Missing file token=private', durationMs: 37, input: 'private', output: 'private' } } },
      { kind: 'tool', id: 'browser', status: 'error', summary: 'browser_use', detail: '{"error":"private page"}' },
      { ...edit, id: 'good', filePath: '/project/app.ts', detail: '--- a/app.ts\n+++ b/app.ts\n@@ -1 +1,2 @@\n-before\n+after\n+password=private' },
      { ...edit, id: 'structured', meta: { toolPresentation: { diffs: [{ path: 'test.css', oldText: 'old', newText: 'new' }] } } },
      { ...edit, id: 'path', filePath: 'name-only.txt' }, { ...edit, id: 'denied', filePath: '/Project/private' },
      { ...edit, id: 'env', filePath: '.env' }, { ...edit, id: 'failed', filePath: 'failed.js', status: 'error' },
      { ...edit, id: 'read', filePath: 'read-only.txt', meta: { toolName: 'read' } }
    ] })
    await render(c)
    const log = host.querySelector<HTMLElement>('[role=log]')!, input = host.querySelector('textarea')!
    Object.defineProperty(log, 'scrollHeight', { value: 600 })
    log.scrollTop = 73
    log.dispatchEvent(new Event('scroll'))
    await view(1)
    expect(log.hidden).toBe(true)
    expect(host.textContent).toContain('Missing file')
    expect(host.textContent).toContain('Exit 2 · 37 ms')
    expect(host.innerHTML).not.toContain('private')
    await view(2)
    expect(host.textContent).toContain('app.ts')
    expect(host.querySelector('.ic-activity-row pre')).toBeNull()
    await act(async () => {
      for (const item of host.querySelectorAll<HTMLDetailsElement>('details.ic-activity-row')) {
        item.open = true
        item.dispatchEvent(new Event('toggle'))
      }
    })
    expect(host.textContent).toContain('+after')
    expect(host.textContent).toContain('-old')
    expect(host.textContent).toContain('name-only.txt')
    expect(host.innerHTML).not.toMatch(/private|failed.js|read-only.txt|\.env/)
    act(() => host.querySelectorAll<HTMLButtonElement>('.ic-activity-bar button')[2].focus())
    await render({ ...c, detailLevel: 'far' })
    expect(host.querySelector('.ic-activity-panel')).toBeNull()
    await render({ ...c, hidden: true })
    expect(host.querySelector('.ic-activity-panel')).toBeNull()
    await render(c)
    expect(host.textContent).toContain('app.ts')
    log.scrollTop = 0
    log.dispatchEvent(new Event('scroll'))
    await view(0)
    expect(host.querySelector('[role=log]')).toBe(log)
    expect(log.scrollTop).toBe(73)
    expect(host.querySelector('textarea')).toBe(input)
    expect(input.value).toBe(c.draft)
    expect(provider.subscribeThreadEvents).toHaveBeenCalledTimes(1)
    expect(c.onOpen).not.toHaveBeenCalled()
  })

  it('reuses question selection without auto-answering or touching the composer', async () => {
    const c = card('a')
    provider.getThreadDetail.mockResolvedValue(running)
    await render(c)
    await act(async () => click('.ic-activity-option'))
    await view(1)
    expect(provider.submitUserInputResponse).not.toHaveBeenCalled()
    expect(host.textContent).toContain('No tool activity recorded')
    await act(async () => { click('.ic-activity-submit'); click('.ic-activity-submit') })
    expect(provider.submitUserInputResponse).toHaveBeenCalledExactlyOnceWith('gate', [{ id: 'theme', label: 'Dark', value: 'Dark' }])
    expect(provider.getThreadSummary).toHaveBeenCalledTimes(2)
    expect(c.onDraft).not.toHaveBeenCalled()
    expect(provider.sendUserMessage).not.toHaveBeenCalled()
    expect(provider.submitApprovalDecision).not.toHaveBeenCalled()
  })

  it('keeps free text and multi-select picks across background snapshots, then submits in question order', async () => {
    vi.useFakeTimers()
    const c = card('a')
    const gate = { ...ask, answers: [], questions: [
      { id: 'name', header: 'Name', question: 'What name?', options: [] },
      { ...ask.questions[0], selectionMode: 'multiple', minSelections: 2, maxSelections: 2,
        options: [...ask.questions[0].options, { label: 'Light', description: '' }] }
    ] }
    provider.getThreadDetail.mockImplementation(async () => ({ ...running, blocks: [{ ...gate, answers: [] }] }))
    await render(c)
    const input = host.querySelector<HTMLTextAreaElement>('.ic-activity-answer textarea')!
    act(() => {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(input, 'Sky')
      input.dispatchEvent(new Event('input', { bubbles: true }))
    })
    await act(async () => click('.ic-activity-submit'))
    await act(async () => click('.ic-activity-option', 1))
    expect(host.querySelector<HTMLButtonElement>('.ic-activity-submit')?.disabled).toBe(true)
    await render({ ...c, hidden: true })
    expect(host.querySelector('.ic-activity-answer')).toBeNull()
    const sink: ThreadEventSink = provider.subscribeThreadEvents.mock.calls[0][2]
    await act(async () => { sink.onDeltas([]); await vi.advanceTimersByTimeAsync(2500) })
    await render(c)
    await act(async () => click('.ic-activity-option'))
    await act(async () => click('.ic-activity-submit'))
    expect(provider.submitUserInputResponse).toHaveBeenCalledWith('gate', [
      { id: 'name', label: 'Answer', value: 'Sky' },
      expect.objectContaining({ id: 'theme', values: ['Dark', 'Light'] })
    ])
  })

  it('hides serialized runtime errors, mismatched patches and multiline secrets', async () => {
    const edit = { kind: 'tool', toolKind: 'file_change', status: 'success', summary: 'edit' }
    provider.getThreadDetail.mockResolvedValue({ latestSeq: 8, blocks: [
      { kind: 'system', id: 'fatal', runtimeError: true, text: '{"payload":"private"}' },
      { kind: 'system', id: 'safe', runtimeError: true, text: 'Connection lost' },
      { ...edit, id: 'wrong', filePath: 'one.ts', detail: '--- a/two.ts\n+++ b/two.ts\n@@ -1 +1 @@\n-before\n+private' },
      { ...edit, id: 'secret', filePath: 'cfg.ts', detail: '@@ -1 +1,2 @@\n-before\n+const token =\n+  "private"' },
      { ...edit, id: 'call', filePath: 'private.ts', meta: { sourceItemKind: 'tool_call' } }
    ] })
    await render(card('a'))
    await view(1)
    expect(host.querySelector('.ic-activity-panel')?.textContent).toContain('Connection lost')
    expect(host.innerHTML).not.toContain('private')
    await view(2)
    expect(host.querySelectorAll('.ic-activity-row')).toHaveLength(2)
    expect(host.querySelector('.ic-activity-panel details')).toBeNull()
    expect(host.innerHTML).not.toContain('private')
  })

  it('rejects changed questions, moved sessions and stale answers, preserving Code fallback', async () => {
    const c = card('a')
    provider.getThreadDetail.mockResolvedValue(running)
    await render(c)
    await act(async () => click('.ic-activity-option'))
    provider.getThreadDetail.mockResolvedValueOnce({ ...running, blocks: [{ ...ask, questions: [] }] })
    await act(async () => click('.ic-activity-submit'))
    expect(host.querySelector('[role=alert]')).toBeTruthy()
    provider.getThreadDetail.mockResolvedValueOnce({ ...running, blocks: [ask, { ...ask, id: 'second', requestId: 'another' }] })
    await act(async () => click('.ic-activity-submit'))
    provider.getThreadSummary.mockResolvedValueOnce({ ...thread('a'), workspace: '/different' })
    await act(async () => click('.ic-activity-submit'))
    await act(async () => click('.canvas-agent-wait'))
    expect(c.onOpen).toHaveBeenCalledWith('a')
    const preflight = deferred<NormalizedThread>()
    provider.getThreadSummary.mockReturnValueOnce(preflight.promise)
    await act(async () => click('.ic-activity-submit'))
    await render({ ...c, active: false })
    await act(async () => preflight.resolve(thread('a')))
    expect(provider.submitUserInputResponse).not.toHaveBeenCalled()
  })

  it('defers unsafe, ambiguous and unscoped live requests to Code', async () => {
    for (const block of [{ ...ask, turnId: undefined }, { ...ask, questions: [ask.questions[0], ask.questions[0]] },
      { ...ask, createdAt: '2020-01-01T00:00:00Z', timeoutSeconds: 5 }, { ...ask, answeredBy: 'user' },
      { ...ask, questions: [{ ...ask.questions[0], question: 'password=private' }] }]) {
      provider.getThreadDetail.mockResolvedValue({ ...running, blocks: [block] })
      const c = card('a')
      await render(c)
      expect(host.querySelector('.ic-activity-answer')).toBeNull()
      expect(host.innerHTML).not.toContain('private')
      await act(async () => click('.canvas-agent-wait'))
      expect(c.onOpen).toHaveBeenCalledWith('a')
      await render()
    }
  })
})

describe('CanvasAgent', () => {
  it('lists only eligible Code threads in this exact directory and creates without activation', async () => {
    const unbound = card('x', { threadId: undefined })
    provider.listThreads.mockResolvedValue([
      thread('valid'), { ...thread('other'), workspace: '/Project' }, { ...thread('archived'), archived: true },
      { ...thread('design'), agentSurface: 'design' }, { ...thread('write'), agentSurface: 'write' },
      { ...thread('side'), relation: 'side' }, { ...thread('worker'), executionUnit: { kind: 'worker' } }
    ])
    await render(unbound)
    expect(host.querySelectorAll('.canvas-agent-choice')).toHaveLength(1)
    await act(async () => click('.canvas-agent-choice'))
    expect(unbound.onThread).toHaveBeenCalledWith('valid', 'Session valid')
    provider.createThread.mockResolvedValue(thread('new'))
    await act(async () => click('.canvas-agent-new'))
    expect(provider.createThread).toHaveBeenCalledWith(expect.objectContaining({ workspace: '/project', agentSurface: 'code' }))
    expect(unbound.onThread).toHaveBeenLastCalledWith('new', 'Session new')
    expect(unbound.onDraft).not.toHaveBeenCalled()
    expect(provider.sendUserMessage).not.toHaveBeenCalled()
  })

  it('runs two cards independently without taking focus or clearing a newer reference', async () => {
    const first = card('a'), second = card('b')
    host.tabIndex = 0
    host.focus()
    await render(first, second)
    expect(host.textContent).toContain('Reply a')
    expect(host.textContent).toContain('Reply b')
    const pending = deferred<{ threadId: string; turnId: string }>()
    provider.sendUserMessage.mockReturnValueOnce(pending.promise)
    await act(async () => { click(send); click(send); click(send, 1) })
    expect(provider.sendUserMessage).toHaveBeenCalledTimes(2)
    for (const id of ['a', 'b']) {
      expect(provider.sendUserMessage).toHaveBeenCalledWith(id, `draft ${id}`, expect.objectContaining({
        clientRequestId: expect.any(String), mode: 'agent', agentSurface: 'code',
        approvalPolicy: 'on-request', sandboxMode: 'read-only', approvalReviewer: 'user'
      }))
    }
    expect(second.onDraft).toHaveBeenCalledWith('')
    await render({ ...first, draft: 'draft a + reference' }, second)
    await act(async () => pending.resolve({ threadId: 'a', turnId: 'turn-a' }))
    expect(first.onDraft).not.toHaveBeenCalled()
    expect(document.activeElement).toBe(host)
  })

  it('blocks duplicate admission across two cards bound to a single session', async () => {
    const first = card('one', { threadId: 'shared' }), second = card('two', { threadId: 'shared' })
    await render(first, second)
    await act(async () => { click(send); click(send, 1) })
    expect(provider.sendUserMessage).toHaveBeenCalledTimes(1)
    expect(provider.sendUserMessage).toHaveBeenCalledWith('shared', 'draft one', expect.any(Object))
    expect(second.onDraft).not.toHaveBeenCalled()
    expect(host.querySelector('[role="alert"]')?.textContent).toContain('pending')
  })

  it('never falls back to global authority or an unisolated checkout', async () => {
    const a = card('a')
    await render(a)
    provider.getThreadSummary.mockResolvedValueOnce({ ...thread('a'), sandboxMode: undefined })
    await act(async () => click(send))
    expect(provider.sendUserMessage).not.toHaveBeenCalled()
    expect(host.querySelector('[role="alert"]')?.textContent).toContain('permissions')
    vi.stubGlobal('kunGui', { getAdeProjectDefaults: async () => ({ value: { isolation: 'worktree' } }) })
    await render({ ...a, threadId: undefined })
    await act(async () => click('.canvas-agent-new'))
    expect(provider.createThread).not.toHaveBeenCalled()
    expect(host.querySelector('[role="alert"]')?.textContent).toContain('worktree')
    expect(a.onDraft).not.toHaveBeenCalled()
  })

  const edit: ApprovalBlock = { kind: 'approval', approvalId: 'approve', id: 'request', turnId: 'turn',
    status: 'pending', toolName: 'edit', summary: 'Review file change', action: {
      workspace: '/project', kind: 'file', toolName: 'edit', targets: [{ kind: 'file', value: 'page.css' }],
      arguments: { path: 'page.css', oldText: 'width: 156px;', newText: 'width: 112px;' }
    } }

  it('only presents the complete scoped edit, never a partial or disguised operation', () => {
    const action = edit.action!
    expect(canvasEditReview(edit, '/project/')?.diffs).toEqual([action.arguments])
    const arguments_ = { path: 'page.css', edits: [{ oldText: 'a', newText: 'b' }, { oldText: 'c', newText: '' }] }
    expect(canvasEditReview({ ...edit, action: { ...action, arguments: arguments_ } }, '/project')?.diffs).toHaveLength(2)
    for (const change of [
      { workspace: '/Project' }, { cwd: '/elsewhere' }, { toolName: 'acp:edit' }, { kind: 'command' as const },
      { targets: [] }, { targets: [...action.targets!, { kind: 'file', value: 'second.css' }] },
      { arguments: { ...action.arguments, __truncated__: true } }, { arguments: { ...action.arguments, newText: '[redacted]' } },
      { arguments: { ...action.arguments, replaceAll: true } }, { arguments: { path: 'page.css' } },
      { arguments: { ...arguments_, edits: [{ oldText: 'a', newText: 'b', path: 'other' }] } },
      { permissionOptions: [{ optionId: 'all', kind: 'allow_always' as const, name: 'Remember' }] }
    ]) expect(canvasEditReview({ ...edit, action: { ...action, ...change } }, '/project')).toBeUndefined()
    for (const path of ['../file', './page.css', 'a/../../file', '/etc/passwd', 'C:/other', 'a\u202eb', '~/other']) {
      const next = { ...action, targets: [{ kind: 'file', value: path }], arguments: { ...action.arguments, path } }
      expect(canvasEditReview({ ...edit, action: next }, '/project')).toBeUndefined()
    }
    expect(canvasEditReview({ ...edit, status: 'expired' }, '/project')).toBeUndefined()
  })

  it('ties the file approval to a live turn; programmatic clicks and a stale receipt cannot authorize it', async () => {
    const a = card('a')
    provider.getThreadSummary.mockResolvedValue({ ...thread('a'), sandboxMode: 'workspace-write' })
    provider.getThreadDetail.mockResolvedValue({ latestSeq: 9, activeTurn: { id: 'turn' }, blocks: [edit] })
    const receipt = { instance: 'i', card: 'source', receiver: a.id, threadId: 'a', request: 'request',
      turnId: 'turn', packet: 'p', origin: 'https://example.test', phase: 'reading' as const }
    const show = (turnId: string, phase: 'reading' | 'ended' = 'reading') => act(async () => {
      renderer.render(createElement(ConnectionContext.Provider, { value: { sources: new Map(), states: [{ ...receipt, turnId, phase }] } },
        createElement('div', { className: 'ic-shell' }, createElement(CanvasAgent, a))))
    })
    await show('stale')
    expect(host.querySelector('[data-review-edit]')).toBeNull()
    await show('turn')
    await act(async () => click('[data-review-edit]'))
    expect(host.querySelector('.ic-edit-diff strong')?.textContent).toBe('page.css')
    expect(host.querySelector('[data-before]')?.textContent).toBe('width: 156px;')
    expect(host.querySelector('[data-after]')?.textContent).toBe('width: 112px;')
    await act(async () => click('[data-kun-allow]'))
    expect(provider.submitApprovalDecision).not.toHaveBeenCalled()
    await show('turn', 'ended')
    expect(host.querySelector('[data-kun-allow]')).toBeNull()
    expect(host.querySelector('[role=dialog]')).toBeNull()
    expect(a.onOpen).not.toHaveBeenCalled()
  })

  it('projects live output, stops only the active turn, and leaves unsupported approvals to full Code', async () => {
    vi.useFakeTimers()
    const a = card('a')
    await render(a)
    const [, cursor, sink, signal] = provider.subscribeThreadEvents.mock.calls[0] as [string, number, ThreadEventSink, AbortSignal]
    expect(cursor).toBe(7)
    provider.getThreadDetail.mockResolvedValue({ latestSeq: 8, latestTurnId: 'queued', activeTurn: { id: 'live' },
      blocks: [{ id: 'approval', kind: 'approval', status: 'pending', summary: 'Permission requested' }],
      liveProjection: { assistant: { text: 'Partial answer' } } })
    await act(async () => { sink.onDeltas([]); await vi.advanceTimersByTimeAsync(650) })
    expect(host.textContent).toContain('Partial answer')
    expect(host.textContent).toContain('Permission requested')
    await act(async () => click('[aria-label="Stop"]'))
    expect(provider.interruptTurn).toHaveBeenCalledWith('a', 'live', { discard: false })
    expect(a.onOpen).not.toHaveBeenCalled()
    await act(async () => click('.canvas-agent-wait'))
    expect(a.onOpen).toHaveBeenCalledWith('a')
    await render({ ...a, active: false })
    expect(signal.aborted).toBe(true)
    expect(provider.interruptTurn).toHaveBeenCalledTimes(1)
  })

  it('rejects moved threads before reading or sending, including during preflight', async () => {
    const a = card('a')
    const moved = { ...thread('a'), workspace: '/another' }
    provider.getThreadSummary.mockResolvedValueOnce(moved)
    await render(a)
    expect(provider.getThreadDetail).not.toHaveBeenCalled()
    await render({ ...a, active: false })
    await render(a)
    provider.getThreadSummary.mockResolvedValueOnce(moved)
    await act(async () => click(send))
    expect(provider.sendUserMessage).not.toHaveBeenCalled()
    expect(host.querySelector('[role="alert"]')).not.toBeNull()
    expect(a.onDraft).not.toHaveBeenCalled()
    const pending = deferred<NormalizedThread>()
    provider.getThreadSummary.mockReturnValueOnce(pending.promise)
    await act(async () => click(send))
    await render({ ...a, threadId: 'b' })
    await act(async () => pending.resolve(thread('a')))
    expect(provider.sendUserMessage).not.toHaveBeenCalled()
    expect(host.textContent).toContain('Reply b')
  })

  it('ignores IME enter and shift+enter, keeps failures and retries with the same request id', async () => {
    const a = card('a')
    await render(a)
    const input = host.querySelector('textarea')!
    function enter(options: KeyboardEventInit = {}): void {
      input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, ...options }))
    }
    await act(async () => { enter({ isComposing: true }); enter({ shiftKey: true }); enter({ repeat: true }) })
    expect(provider.sendUserMessage).not.toHaveBeenCalled()
    provider.sendUserMessage.mockRejectedValueOnce(new Error('Network failed'))
    await act(async () => enter())
    expect(host.querySelector('[role="alert"]')?.textContent).toBeTruthy()
    expect(input.value).toBe('draft a')
    expect(a.onDraft).not.toHaveBeenCalled()
    await act(async () => click(send))
    const [failed, retried] = provider.sendUserMessage.mock.calls
    expect(failed[2].clientRequestId).toBe(retried[2].clientRequestId)
    expect(a.onDraft).toHaveBeenCalledWith('')
  })
})

it('coalesces 20 concurrent streams, promotes a background completion and preserves the draft and reader position', async () => {
  vi.useFakeTimers()
  const cards = Array.from({ length: 20 }, (_, i) => card(`stream-${i}`, { hidden: i > 0, focused: i === 0 }))
  await render(...cards)
  const logs = host.querySelectorAll<HTMLElement>('[role=log]')
  const input = host.querySelectorAll('textarea')[1]
  const sinks = new Map(provider.subscribeThreadEvents.mock.calls.map(([id, , sink]) => [id, sink as ThreadEventSink]))
  expect(sinks.size).toBe(20)
  provider.getThreadDetail.mockClear().mockImplementation(async (id: string) => ({ latestSeq: 88,
    latestTurnId: 't', latestTurnStatus: 'completed', blocks: [{ id: 'msg', kind: 'assistant', text: `Latest ${id}` }] }))
  await act(async () => {
    for (let i = 0; i < 50; ++i) for (const sink of sinks.values()) sink.onDeltas([])
    await vi.advanceTimersByTimeAsync(650)
  })
  expect(provider.getThreadDetail).toHaveBeenCalledTimes(1)
  expect(logs[0].textContent).toContain('Latest stream-0')
  await act(async () => {
    sinks.get('stream-1')!.onTurnComplete({ threadId: 'stream-1', turnId: 't', status: 'completed', seq: 88 })
    await vi.advanceTimersByTimeAsync(40)
  })
  expect(provider.getThreadDetail.mock.calls[1][0]).toBe('stream-1')
  expect(logs[1].textContent).not.toContain('Latest')
  await render(...cards.map((c, i) => ({ ...c, hidden: i !== 1, focused: i === 1 })))
  expect(host.querySelectorAll('textarea')[1]).toBe(input)
  expect(input.value).toBe('draft stream-1')
  expect(logs[1].textContent).toContain('Latest stream-1')
  Object.defineProperty(logs[1], 'scrollHeight', { value: 500 })
  logs[1].scrollTop = 42
  logs[1].dispatchEvent(new Event('scroll'))
  await act(async () => { sinks.get('stream-1')!.onDeltas([]); await vi.advanceTimersByTimeAsync(2400) })
  expect(logs[1].scrollTop).toBe(42)
  expect(provider.getThreadDetail).toHaveBeenCalledTimes(21)
  expect(provider.subscribeThreadEvents).toHaveBeenCalledTimes(20)
})

it('shows redacted current-turn progress only at middle distance and preserves an active editor', async () => {
  provider.getThreadDetail.mockResolvedValue({ latestSeq: 8, latestTurnId: 't', activeTurn: { id: 't' },
    blocks: [{ id: 'old', kind: 'approval', turnId: 'old', status: 'pending', summary: 'Old approval' },
      { id: 'tool', kind: 'tool', turnId: 't', status: 'running', summary: 'Checking modules' }],
    liveProjection: { assistant: { text: 'Working now\npassword=example-private-value' } } })
  const c = card('a', { focusWindow: vi.fn(), detailLevel: 'near' })
  await render(c)
  const summary = () => host.querySelector('.ic-summary')?.textContent
  expect(summary()).toContain('Working now')
  expect(summary()).toContain('Checking modules')
  expect(summary()).not.toContain('example-private-value')
  expect(summary()).not.toContain('Old approval')
  await render({ ...c, detailLevel: 'far' })
  expect(summary()).not.toContain('Working now')
  await render({ ...c, detailLevel: 'full' })
  const input = host.querySelector('textarea')!
  act(() => input.focus())
  await render(c)
  expect(document.activeElement).toBe(input)
  expect(summary()).toBeUndefined()
  expect(provider.subscribeThreadEvents).toHaveBeenCalledTimes(1)
})

it('staggered overview returns do not compete with explicit focus or urgent completion', async () => {
  vi.useFakeTimers()
  const peers = Array.from({ length: 10 }, (_, i) => card(`peer-${i}`))
  await render(...peers.map(c => ({ ...c, hidden: true })))
  const sinks = new Map(provider.subscribeThreadEvents.mock.calls.map(([id, , sink]) => [id, sink as ThreadEventSink]))
  provider.getThreadDetail.mockClear()
  for (const sink of sinks.values()) sink.onDeltas([])
  await render(...peers)
  await act(async () => { await vi.advanceTimersByTimeAsync(50) })
  expect(provider.getThreadDetail).not.toHaveBeenCalled()
  await render(...peers.map((c, i) => ({ ...c, focused: i === 0 })))
  await act(async () => {
    sinks.get('peer-1')!.onTurnComplete({ threadId: 'peer-1', turnId: 't', status: 'completed', seq: 8 })
    await vi.advanceTimersByTimeAsync(40)
  })
  expect(provider.getThreadDetail.mock.calls.map(([id]) => id).sort()).toEqual(['peer-0', 'peer-1'])
  await act(async () => { await vi.advanceTimersByTimeAsync(600) })
  expect(provider.getThreadDetail).toHaveBeenCalledTimes(10)
  expect(provider.subscribeThreadEvents).toHaveBeenCalledTimes(10)
})

it('shares a viewport observer, evicts cold rows only and restores the latest snapshot without rebinding', async () => {
  vi.useFakeTimers()
  let notify!: (entries: Pick<IntersectionObserverEntry, 'target' | 'isIntersecting'>[]) => void
  const observe = vi.fn(), unobserve = vi.fn(), disconnect = vi.fn()
  const roots: Element[] = []
  vi.stubGlobal('IntersectionObserver', class {
    constructor(callback: typeof notify, options: { root: Element }) { roots.push(options.root); notify = callback }
    observe = observe
    unobserve = unobserve
    disconnect = disconnect
  })
  host.className = 'ic-space'
  const windows = [card('a'), card('b', { pinned: true })]
  await act(async () => renderer.render(windows.map(props => createElement('section', { className: 'ic-card', key: props.id },
    createElement(CanvasAgent, props)))))
  const [first, second] = host.querySelectorAll('section')
  expect(roots).toEqual([host])
  expect(observe.mock.calls.map(([el]) => el)).toEqual([first, second])
  expect(first.querySelector('[data-message-id]')).toBeNull()
  expect(second.querySelector('[data-message-id]')?.textContent).toBe('Reply b')
  const input = first.querySelector('textarea')!
  const visible = (isIntersecting: boolean) => act(() => notify([{ target: first, isIntersecting }]))
  visible(true)
  const row = first.querySelector('[data-message-id]')!
  expect(row.textContent).toBe('Reply a')
  visible(false)
  act(() => vi.advanceTimersByTime(1000))
  visible(true)
  expect(first.querySelector('[data-message-id]')).toBe(row)
  visible(false)
  provider.getThreadDetail.mockResolvedValue({ latestSeq: 9, blocks: [{ kind: 'assistant', id: 'msg', text: 'Changed' }] })
  const sink: ThreadEventSink = provider.subscribeThreadEvents.mock.calls.find(([id]) => id === 'a')![2]
  await act(async () => { sink.onDeltas([]); await vi.advanceTimersByTimeAsync(2600) })
  expect(first.querySelector('[data-message-id]')).toBeNull()
  visible(true)
  expect(first.querySelector('[data-message-id]')?.textContent).toBe('Changed')
  expect(first.querySelector('textarea')).toBe(input)
  expect(input.value).toBe('draft a')
  expect(provider.subscribeThreadEvents).toHaveBeenCalledTimes(2)
  await render()
  expect(unobserve).toHaveBeenCalledTimes(2)
  expect(disconnect).toHaveBeenCalledOnce()
})

it('does not evict a scrolled-back transcript or an expanded message during a long overview', async () => {
  vi.useFakeTimers()
  const cards = [card('reader'), card('expanded')]
  await render(...cards)
  const [reader, expanded] = host.querySelectorAll<HTMLElement>('[role=log]')
  Object.defineProperty(reader, 'scrollHeight', { value: 600 })
  reader.scrollTop = 60
  reader.dispatchEvent(new Event('scroll'))
  const details = document.createElement('details')
  details.open = true
  expanded.querySelector('.canvas-agent-message')!.append(details)
  await render(...cards.map(c => ({ ...c, hidden: true })))
  await act(async () => { await vi.advanceTimersByTimeAsync(3000) })
  expect(reader.textContent).toContain('Reply reader')
  expect(expanded.contains(details)).toBe(true)
  await render(...cards)
  expect(reader.scrollTop).toBe(60)
})

it('renders only verified, successful widget references, mounting the sandbox on explicit open', async () => {
  const widget = { widgetId: `gw_${'a'.repeat(64)}`, sha256: 'a'.repeat(64), title: 'Search', mode: 'inline', bytes: 400 }
  const block = { kind: 'tool', status: 'success', meta: { toolName: 'render_widget', genUi: widget } }
  provider.getThreadDetail.mockResolvedValueOnce({ latestSeq: 1, blocks: [
    { ...block, id: 'good' }, { ...block, id: 'failed', status: 'error' },
    { ...block, id: 'invalid', meta: { genUi: { ...widget, widgetId: '../bad' } } },
    { kind: 'assistant', id: 'raw', text: '<script>doNotRun()</script>' }
  ] })
  const runtimeRequest = vi.fn()
  vi.stubGlobal('kunGui', { runtimeRequest })
  const onDraft = vi.fn()
  await render(card('window', { threadId: 'session', onDraft }))
  expect(host.querySelectorAll('[data-gen-ui-widget]')).toHaveLength(1)
  expect(host.querySelector('script, [data-widget-learning]')).toBeNull()
  await act(async () => click('.ic-live-card > button'))
  expect(host.querySelector('.ic-live-card > button')?.getAttribute('aria-expanded')).toBe('true')
  expect(host.querySelector('[data-widget-learning], [data-capture-widget], [data-widget-study]')).toBeNull()
  expect(runtimeRequest).not.toHaveBeenCalled()
  expect(onDraft).not.toHaveBeenCalled()
  expect(provider.sendUserMessage).not.toHaveBeenCalled()
})
