// @vitest-environment jsdom
import { act, createElement, Fragment, type ComponentProps } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import i18n from '../../i18n'
import { useCodexReferenceState } from '../../history-reference/codex-reference-state'
import { useChatStore } from '../../store/chat-store'
import * as registry from '../../agent/registry'
import { useSddDraftStore } from '../../sdd/sdd-draft-store'
import { activeComposerDraft } from '../../store/composer-draft-store'
import { forgetThreadComposerDraft } from '../../store/composer-drafts'
import { Sidebar } from './Sidebar'
import { ProjectPreviewPane } from '../../history-reference/ProjectPreviewPane'
import { selectProjectPreview } from '../../history-reference/project-preview-state'

vi.mock('./SidebarKunRow', () => ({ SidebarKunRow: () => null }))
vi.mock('../../history-reference/codex-reference-watcher', () => ({ ensureCodexReferenceWatcher: vi.fn() }))

const initial = useChatStore.getState()
const settings = useCodexReferenceState.getState()
const initialSdd = useSddDraftStore.getState()
const workspace = '/projects/My app'
const other = '/projects/Other'
const session = { path: '/source.jsonl', workspace, title: 'Terminal work', sessionId: 'same',
  archived: false, updatedAt: '2026-12-01T00:00:00Z' }
const ok = (value: unknown) => ({ ok: true, status: 200, body: JSON.stringify(value) })
const noop = vi.fn()
const runtimeRequest = vi.fn()
const cancelRuntimeRequest = vi.fn(async () => true)
const onSelectThread = vi.fn()
let host: HTMLDivElement, root: Root
const advance = async (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms) })
const render = async (overrides: Partial<ComponentProps<typeof Sidebar>> = {}) => {
  await act(async () => root.render(createElement(Fragment, null, createElement(Sidebar, {
    activeView: 'chat', threads: [], activeThreadId: null, connectPhoneSidebarOpen: false,
    connectPhoneInitialTarget: 'feishu', pluginsActive: false, extensionsActive: false, runtimeReady: true,
    threadSearch: '', showArchivedThreads: false, onThreadSearchChange: noop, onSelectThread,
    onRenameThread: noop, onPinThread: noop, onArchiveThread: noop, onDeleteThread: noop,
    onRestoreThread: noop, onNewChat: noop, onNewChatInWorkspace: noop, onOpenSettings: noop,
    onOpenPlugins: noop, onOpenExtensions: noop, onScheduleOpen: noop, onWorkflowOpen: noop,
    onToggleTheme: noop, onToggleConnectPhone: noop, onCodeOpen: noop, onWriteOpen: noop,
    onNewConversation: noop, ...overrides
  }), createElement('main', null, createElement(ProjectPreviewPane, { onOpenThread: onSelectThread })))))
}
const labels = () => Array.from(host.querySelectorAll('.sidebar-project-thread'), button => button.textContent)
const openSummary = async () => act(async () => {
  host.querySelector<HTMLButtonElement>('.sidebar-project-thread')!.click()
  await import('../../history-reference/CodexReferenceDialog')
})
const preview = (source: typeof session, hasMore = false) => ok({
  session: source, previewId: 'preview', cutoffs: [{ turnId: 't', version: 'pin', workspace }], warnings: [],
  page: { turns: [], hasMore, nextCursor: hasMore ? 'earlier' : undefined, warnings: [], status: 'available' }
})

beforeEach(async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  await i18n.changeLanguage('en')
  vi.stubGlobal('kunGui', { runtimeRequest, cancelRuntimeRequest, getSettings: async () => ({}) })
  vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] })
  useChatStore.setState({ route: 'chat', threadListStatus: 'ready', workspaceRoot: workspace,
    codeWorkspaceRoots: [workspace, other], threads: [], activeThreadId: null, refreshThreads: vi.fn(async () => {}) })
  useCodexReferenceState.setState({ enabled: true })
  runtimeRequest.mockReset().mockResolvedValue(ok({ sessions: [session] }))
  host = document.body.appendChild(document.createElement('div'))
  root = createRoot(host)
})
afterEach(async () => {
  await act(async () => root.unmount())
  host.remove()
  selectProjectPreview()
  useChatStore.setState(initial)
  useCodexReferenceState.setState(settings)
  useSddDraftStore.setState(initialSdd)
  forgetThreadComposerDraft('original')
  forgetThreadComposerDraft('chosen')
  vi.clearAllMocks(); vi.restoreAllMocks(); vi.useRealTimers(); vi.unstubAllGlobals()
})

describe('Code project history', () => {
  it('automatically shows source-labelled summaries and previews only a clicked row, without creating a chat', async () => {
    runtimeRequest.mockResolvedValueOnce(ok({ sessions: [session, { ...session, title: 'Duplicate' },
      { ...session, sessionId: 'x', title: 'Wrong root', workspace: workspace.toLowerCase() },
      { ...session, sessionId: 'y', title: 'Archived', archived: true }] }))
    await render()
    expect(host.textContent).not.toContain('Chat ↔ CLI')
    await advance(250)
    expect(runtimeRequest).toHaveBeenCalledExactlyOnceWith('/v1/history-sources/codex/sessions?cwd=%2Fprojects%2FMy+app&recent=true&limit=20',
      'GET', undefined, expect.objectContaining({ priority: 'background' }))
    expect(labels()).toEqual(['Terminal workCodex'])
    // Only the other project is empty; it has no Kun threads or local summaries.
    expect(host.querySelectorAll('.sidebar-project-empty')).toHaveLength(1)
    expect(host.querySelector('.sidebar-project-empty')?.parentElement?.parentElement?.textContent).toContain('Other')
    await render({ threadSearch: 'no-match' })
    expect(labels()).toEqual([])
    await render({ threadSearch: 'codex' })
    expect(runtimeRequest).toHaveBeenCalledOnce()
    runtimeRequest.mockResolvedValueOnce(preview(session))
    await openSummary()
    await advance(500)
    expect(runtimeRequest).toHaveBeenCalledTimes(2)
    expect(runtimeRequest.mock.calls[1].slice(0, 3)).toEqual(['/v1/history-sources/codex/preview', 'POST',
      JSON.stringify({ path: session.path, limit: 12 })])
    expect(document.querySelector('[role="dialog"]')).toBeNull()
    const pane = document.querySelector('main [data-project-history-preview]')!
    expect(pane.textContent).toContain('Codex · Read-only history')
    expect(pane.textContent).toContain('Continue in Kun')
    expect(document.querySelector('main [data-project-history-preview] input[type="checkbox"]')).toBeNull()
    expect(onSelectThread).not.toHaveBeenCalled()
    expect(useChatStore.getState().threads).toHaveLength(0)
    await act(async () => { useCodexReferenceState.setState({ enabled: false }) })
    expect(labels()).toEqual([])
    expect(document.querySelector('main [data-project-history-preview]')).toBeNull()
  })

  it.each([{ sessionId: 'replaced' }, { workspace: other }, { archived: true }])('rejects a changed preview before displaying it or allowing creation: %j', async change => {
    await render(); await advance(250)
    runtimeRequest.mockResolvedValueOnce(preview({ ...session, title: 'Unrelated title', ...change }))
    await openSummary()
    const dialog = document.querySelector('main [data-project-history-preview]')!
    expect(dialog.querySelector('[role="alert"]')?.textContent).toContain('project list')
    expect(dialog.textContent).not.toContain('Unrelated title')
    expect(Array.from(dialog.querySelectorAll('button')).find(button => button.textContent === 'Continue in Kun')?.disabled).toBe(true)
    expect(runtimeRequest).toHaveBeenCalledTimes(2)
    expect(onSelectThread).not.toHaveBeenCalled()
  })

  it('continues at the chosen turn with a fresh composer and preserves the original draft and attachments', async () => {
    vi.spyOn(registry, 'getProvider').mockReturnValue({
      getThreadDetail: async () => ({ blocks: [], latestSeq: 0 }),
      subscribeThreadEvents: async () => {}
    } as unknown as ReturnType<typeof registry.getProvider>)
    useChatStore.setState({ activeThreadId: 'original', runtimeConnection: 'ready' })
    const original = activeComposerDraft()
    original.setState({ text: 'Unsent idea', attachments: { ...original.getState().attachments,
      chat: [{ id: 'private-attachment', name: 'notes.txt' }] } })
    onSelectThread.mockImplementationOnce((id: string) => useChatStore.getState().selectThread(id))
    await render({ activeThreadId: 'original' }); await advance(250)
    const createdAt = '2026-01-01T00:00:00Z'
    const turns = ['first', 'last'].map(name => {
      const turnId = `codex:same:${name}`
      const common = { turnId, threadId: 'preview:same', createdAt, status: 'completed' }
      return { ...common, id: turnId, prompt: name, items: [
        { ...common, id: `${turnId}:item:1`, role: 'user', kind: 'user_message', text: `Question ${name}` },
        { ...common, id: `${turnId}:item:2`, role: 'assistant', kind: 'assistant_text', text: `Answer ${name}` }
      ] }
    })
    runtimeRequest.mockResolvedValueOnce(ok({ session, warnings: [],
      previewId: 'preview', cutoffs: turns.map(turn => ({ turnId: turn.id, version: `v:${turn.prompt}`, createdAt, label: turn.prompt, workspace })),
      page: { turns, hasMore: false, status: 'available', warnings: [] } }))
    await openSummary()
    const pane = host.querySelector('main [data-project-history-preview]')!
    expect(pane.textContent).toContain('Question first')
    expect(pane.textContent).toContain('Answer last')
    expect(pane.querySelector('textarea,[contenteditable="true"]')).toBeNull()
    const select = pane.querySelector('select')!
    await act(async () => {
      select.value = turns[0]!.id
      select.dispatchEvent(new Event('change', { bubbles: true }))
    })
    expect(runtimeRequest).toHaveBeenCalledTimes(2)
    runtimeRequest.mockResolvedValueOnce(ok({ thread: { id: 'chosen' } }))
    await act(async () => pane.querySelector<HTMLButtonElement>('footer button')!.click())
    expect(JSON.parse(runtimeRequest.mock.calls[2][2])).toMatchObject({ cutoffTurnId: turns[0]!.id, cutoffVersion: 'v:first', workspace })
    expect(runtimeRequest.mock.calls[2][2]).not.toMatch(/Answer|Unsent idea|private-attachment/)
    expect(onSelectThread).toHaveBeenCalledExactlyOnceWith('chosen')
    await act(async () => { await onSelectThread.mock.results[0]!.value })
    expect(useChatStore.getState()).toMatchObject({ activeThreadId: 'chosen', threadLoadingId: null, error: null })
    expect(activeComposerDraft().getState()).toMatchObject({ text: '', attachments: { chat: [] } })
    await act(async () => useChatStore.getState().selectThread('original'))
    expect(activeComposerDraft()).toBe(original)
    expect(original.getState()).toMatchObject({ text: 'Unsent idea', attachments: { chat: [{ id: 'private-attachment' }] } })
  })

  it('cancels a pending preview page on project change and discards its late result', async () => {
    await render(); await advance(250)
    runtimeRequest.mockResolvedValueOnce(preview(session, true))
    await openSummary()
    let finish!: (value: unknown) => void
    runtimeRequest.mockImplementationOnce(() => new Promise(resolve => { finish = resolve }))
    const more = Array.from(document.querySelectorAll<HTMLButtonElement>('main [data-project-history-preview] button'))
      .find(button => button.textContent === 'Show earlier history')!
    await act(async () => more.click())
    expect(JSON.parse(runtimeRequest.mock.calls[2][2])).toMatchObject({ path: session.path, cursor: 'earlier' })
    await act(async () => { useChatStore.setState({ workspaceRoot: other }) })
    expect(cancelRuntimeRequest).toHaveBeenCalledOnce()
    await act(async () => finish(preview(session)))
    expect(document.querySelector('main [data-project-history-preview]')).toBeNull()
    expect(labels()).toEqual([])
    expect(onSelectThread).not.toHaveBeenCalled()
  })

  it('uses the selected OpenCode session identity and creates a branch only on confirmation', async () => {
    useCodexReferenceState.setState({ enabled: false, opencodeEnabled: true })
    const source = { ...session, path: '/opencode.db', sourceKind: 'sqlite', sessionId: 'ses_work' }
    runtimeRequest.mockResolvedValueOnce(ok({ sessions: [source] })).mockResolvedValueOnce(preview(source))
    await render(); await advance(250)
    await openSummary()
    const identity = { path: source.path, sessionId: source.sessionId, sourceKind: 'sqlite' }
    expect(runtimeRequest.mock.calls[1][0]).toBe('/v1/history-sources/opencode/preview')
    expect(JSON.parse(runtimeRequest.mock.calls[1][2])).toMatchObject(identity)
    expect(runtimeRequest).toHaveBeenCalledTimes(2)
    runtimeRequest.mockResolvedValueOnce(ok({ thread: { id: 'new-branch' } }))
    await act(async () => document.querySelector<HTMLButtonElement>('main [data-project-history-preview] footer button')!.click())
    expect(runtimeRequest.mock.calls[2][0]).toBe('/v1/threads/reference-branches')
    expect(JSON.parse(runtimeRequest.mock.calls[2][2])).toMatchObject({ ...identity, sourceProvider: 'opencode', workspace, cutoffTurnId: 't', cutoffVersion: 'pin' })
    expect(onSelectThread).toHaveBeenCalledExactlyOnceWith('new-branch')
    expect(document.querySelector('main [data-project-history-preview]')).toBeNull()
  })

  it('keeps a changed branch read-only until the user reloads the preview', async () => {
    await render(); await advance(250)
    runtimeRequest.mockResolvedValueOnce(preview(session))
    await openSummary()
    runtimeRequest.mockResolvedValueOnce({ ok: false, status: 409, body: JSON.stringify({ code: 'history_source_changed' }) })
    const cont = host.querySelector<HTMLButtonElement>('main footer button')!
    await act(async () => cont.click())
    expect(cont.disabled).toBe(true)
    expect(onSelectThread).not.toHaveBeenCalled()
    runtimeRequest.mockResolvedValueOnce(preview(session))
    await act(async () => host.querySelector<HTMLButtonElement>('main [role="alert"] button')!.click())
    expect(runtimeRequest.mock.calls[3][0]).toBe('/v1/history-sources/codex/preview')
    expect(cont.disabled).toBe(false)
  })

  it('cancels the prior read on a same-project switch, then closes on Escape without switching Kun threads', async () => {
    const second = { ...session, path: '/second.jsonl', sessionId: 'second', title: 'Second' }
    runtimeRequest.mockResolvedValueOnce(ok({ sessions: [session, second] }))
    await render(); await advance(250)
    let finish!: (value: unknown) => void
    runtimeRequest.mockImplementationOnce(() => new Promise(resolve => { finish = resolve }))
    await openSummary()
    runtimeRequest.mockResolvedValueOnce(preview(second))
    await act(async () => host.querySelectorAll<HTMLButtonElement>('.sidebar-project-thread')[1]!.click())
    expect(cancelRuntimeRequest).toHaveBeenCalledOnce()
    await act(async () => finish(preview(session)))
    const pane = host.querySelector('[data-project-history-preview]')!
    expect(pane.querySelector('select')).not.toBeNull()
    expect(pane.querySelector('[role="alert"]')).toBeNull()
    await act(async () => { pane.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })) })
    expect(host.querySelector('[data-project-history-preview]')).toBeNull()
    expect(onSelectThread).not.toHaveBeenCalled()
    expect(runtimeRequest).toHaveBeenCalledTimes(3)
  })

  it('retains pinned priority and the five-row expansion window; one failing provider does not hide the others', async () => {
    useCodexReferenceState.setState({ claudeEnabled: true, opencodeEnabled: true })
    runtimeRequest.mockImplementation(async (url: string) => {
      if (url.includes('opencode')) throw new Error('Database unavailable')
      return ok({ sessions: [session] })
    })
    const threads = Array.from({ length: 4 }, (_, i) => ({ id: `t${i}`, title: `Chat ${i}`, workspace,
      mode: 'agent', model: 'test', pinned: i === 0, updatedAt: `2026-01-0${i + 1}T00:00:00Z` }))
    await render({ threads })
    await advance(250)
    expect(labels()).toHaveLength(5)
    expect(labels()[0]).toContain('Chat 0')
    expect(labels().slice(1, 3)).toEqual(['Terminal workCodex', 'Terminal workClaude Code'])
    expect(runtimeRequest).toHaveBeenCalledTimes(3)
    await render({ threads, showArchivedThreads: true })
    await advance(61000)
    expect(runtimeRequest).toHaveBeenCalledTimes(3)
    expect(labels()).toEqual([])
  })

  it('keeps only the failed source during a transient failure, accepting recovery, empty and revoked results', async () => {
    useCodexReferenceState.setState({ claudeEnabled: true })
    await render(); await advance(250)
    expect(labels()).toEqual(['Terminal workCodex', 'Terminal workClaude Code'])
    runtimeRequest.mockRejectedValueOnce(new Error('temporarily busy')).mockResolvedValueOnce(ok({ sessions: [] }))
    await advance(60000)
    expect(labels()).toEqual(['Terminal workCodex'])
    runtimeRequest.mockResolvedValueOnce(ok({ sessions: [{ ...session, title: 'Recovered' }] }))
    await advance(60000)
    expect(labels()).toEqual(['RecoveredCodex', 'Terminal workClaude Code'])
    runtimeRequest.mockResolvedValueOnce(ok({ sessions: [] })).mockResolvedValueOnce({ ok: false, status: 403, body: '{}' })
    await advance(60000)
    expect(labels()).toEqual([])
    runtimeRequest.mockRejectedValue(new Error('busy'))
    await advance(60000)
    expect(labels()).toEqual([])
  })

  it('coalesces focus events, pauses while hidden and picks up integrated terminal changes while visible', async () => {
    await render(); await advance(250)
    runtimeRequest.mockResolvedValue(ok({ sessions: [{ ...session, title: 'Renamed' }] }))
    window.dispatchEvent(new Event('focus')); window.dispatchEvent(new Event('focus'))
    await advance(5000)
    expect(runtimeRequest).toHaveBeenCalledTimes(2)
    expect(labels()).toEqual(['RenamedCodex'])
    const hidden = vi.spyOn(document, 'hidden', 'get').mockReturnValue(true)
    await advance(61000)
    expect(runtimeRequest).toHaveBeenCalledTimes(2)
    hidden.mockReturnValue(false)
    document.dispatchEvent(new Event('visibilitychange'))
    await advance(250)
    expect(runtimeRequest).toHaveBeenCalledTimes(3)
    runtimeRequest.mockResolvedValue(ok({ sessions: [] }))
    await advance(60000)
    expect(labels()).toEqual([])
  })

  it('cancels pending reads and drops late responses on workspace switch and opt-out', async () => {
    let finish!: (value: unknown) => void
    runtimeRequest.mockImplementationOnce(() => new Promise(resolve => { finish = resolve }))
    await render(); await advance(250)
    await act(async () => { useChatStore.setState({ workspaceRoot: other }) })
    expect(cancelRuntimeRequest).toHaveBeenCalledOnce()
    runtimeRequest.mockResolvedValue(ok({ sessions: [{ ...session, workspace: other, title: 'Other work' }] }))
    await advance(250)
    expect(runtimeRequest.mock.calls[1][0]).toContain('cwd=%2Fprojects%2FOther')
    await act(async () => finish(ok({ sessions: [session] })))
    expect(labels()).toEqual(['Other workCodex'])
    await act(async () => { useCodexReferenceState.setState({ enabled: false }) })
    expect(labels()).toEqual([])
    await advance(61000)
    expect(runtimeRequest).toHaveBeenCalledTimes(2)
  })

  it('does not offer a preview behind an ADE or requirements draft, or reopen it after returning', async () => {
    useChatStore.setState({ adeDraftOpen: true })
    await render(); await advance(500)
    expect(runtimeRequest).not.toHaveBeenCalled()
    await act(async () => { useChatStore.setState({ adeDraftOpen: false }) })
    await advance(250)
    runtimeRequest.mockResolvedValueOnce(preview(session))
    await openSummary()
    expect(host.querySelector('[data-project-history-preview]')).not.toBeNull()
    await act(async () => { useSddDraftStore.setState({ activeDraft: { id: 'spec', workspaceRoot: workspace,
      relativePath: 'spec.md', createdAt: session.updatedAt, updatedAt: session.updatedAt } }) })
    expect(host.querySelector('[data-project-history-preview]')).toBeNull()
    expect(labels()).toEqual([])
    await advance(61000)
    expect(runtimeRequest).toHaveBeenCalledTimes(2)
    await act(async () => { useSddDraftStore.setState({ activeDraft: null }) })
    await advance(250)
    expect(labels()).toEqual(['Terminal workCodex'])
    expect(host.querySelector('[data-project-history-preview]')).toBeNull()
  })

  it('never scans when disabled, on Remote, offline or without an active project', async () => {
    useCodexReferenceState.setState({ enabled: false })
    await render(); await advance(500)
    Object.assign(window.kunGui, { isRemoteWeb: true })
    await act(async () => { useCodexReferenceState.setState({ enabled: true }) })
    await advance(500)
    Object.assign(window.kunGui, { isRemoteWeb: false })
    await render({ runtimeReady: false }); await advance(500)
    await act(async () => { useChatStore.setState({ workspaceRoot: '' }) })
    await render(); await advance(61000)
    expect(runtimeRequest).not.toHaveBeenCalled()
  })
})
