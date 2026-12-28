import { createElement } from 'react'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { CodexReferenceDialog } from './CodexReferenceDialog'
import type { HistoryPreview } from './history-reference-api'

const state = vi.hoisted(() => ({ request: vi.fn(), create: vi.fn(), updateHarness: vi.fn(), pickFiles: vi.fn(), pickDirectory: vi.fn(), refresh: vi.fn() }))
vi.mock('react-dom', () => ({ createPortal: (children: unknown) => children }))
vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }))
vi.mock('../store/chat-store', () => ({ useChatStore: { getState: () => ({ refreshThreads: state.refresh }) } }))
vi.mock('./use-codex-reference-enabled', () => ({ useCodexReferenceEnabled: () => true }))
vi.mock('./SourceHistoryPreview', () => ({ SourceHistoryPreview: (props: { onMore: () => void }) => createElement('button', { onClick: props.onMore }, 'more') }))
vi.mock('./history-reference-api', () => ({ historyRequest: state.request, createReferenceBranch: state.create, updateThreadHarness: state.updateHarness }))
let renderer: ReactTestRenderer | undefined
function preview(path = '/source.jsonl', cwd = '/project-b'): HistoryPreview {
  return { session: { path, sessionId: 'session', title: 'Session', workspace: cwd, archived: false, updatedAt: '2026-09-13T00:00:00Z' },
    previewId: 'snapshot', cutoffTotal: 2, cutoffStart: 0,
    cutoffs: [{ turnId: 'codex:a', label: 'A', version: 'first-version', createdAt: '', workspace: cwd ? '/project-a' : '' },
      { turnId: 'codex:b', label: 'B', version: 'last-version', createdAt: '', workspace: cwd }], warnings: [],
    page: { turns: [], hasMore: true, nextCursor: 'older', status: 'available', warnings: [] } }
}
const button = (label: string) => renderer!.root.findAllByType('button').find((node) => node.children.includes(label))!
const workspaceInput = () => renderer!.root.findAllByType('label').find((node) => node.children.includes('codexHistoryWorkspace'))!.findByType('input')
beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal('document', { activeElement: null, body: {} })
  vi.stubGlobal('window', { setTimeout: () => 1, kunGui: { pickLocalFiles: state.pickFiles, pickWorkspaceDirectory: state.pickDirectory } })
  state.request.mockReset(); state.create.mockReset(); state.updateHarness.mockReset(); state.pickFiles.mockReset(); state.pickDirectory.mockReset()
  state.refresh.mockResolvedValue(undefined)
  state.updateHarness.mockResolvedValue(undefined)
  state.create.mockResolvedValue({ thread: { id: 'branch' } })
  state.pickFiles.mockResolvedValue({ canceled: false, paths: ['/source.jsonl'] })
  state.request.mockResolvedValue(preview())
})
afterEach(async () => { if (renderer) await act(async () => renderer?.unmount()); renderer = undefined; vi.unstubAllGlobals() })
async function mount(props: { fixedProvider?: 'codex' | 'claude-code' | 'opencode'; harnessId?: string } = {}): Promise<void> {
  await act(async () => { renderer = create(createElement(CodexReferenceDialog, {
    workspaceRoot: '/global-project', onClose: vi.fn(), onCreated: vi.fn(), ...props
  })) })
  await act(async () => { button('codexHistoryChooseFiles').props.onClick() })
}
async function chooseCutoff(): Promise<void> {
  await act(async () => { renderer!.root.findAllByType('select').at(-1)!.props.onChange({ target: { value: 'codex:a' } }) })
}
async function submit(): Promise<void> {
  await act(async () => { button('codexHistoryCreate').props.onClick() })
}

describe('Codex branch workspace defaults', () => {
  it('selects two independent sessions from the same OpenCode database', async () => {
    const timers: Array<() => void> = []
    window.setTimeout = ((callback: () => void) => { timers.push(callback); return 1 }) as typeof window.setTimeout
    await mount()
    await act(async () => { renderer!.root.findAllByType('select')[0]!.props.onChange({ target: { value: 'opencode' } }) })
    state.request.mockResolvedValue({ sessions: ['a', 'b'].map((id) => ({ ...preview('/opencode.db').session, sessionId: id, sourceKind: 'sqlite', title: id })) })
    await act(async () => { timers.at(-1)!() })
    for (const id of ['a', 'b']) await act(async () => {
      renderer!.root.findAllByType('input').find((node) => node.props['aria-label'] === id)!.props.onChange()
    })
    await submit()
    expect(state.create.mock.calls.map(([input]) => [input.path, input.sessionId, input.sourceProvider, input.sourceKind])).toEqual([
      ['/opencode.db', 'a', 'opencode', 'sqlite'], ['/opencode.db', 'b', 'opencode', 'sqlite']
    ])
  })

  it('keeps each checked session pinned when previewing another session in the same database', async () => {
    const timers: Array<() => void> = []
    window.setTimeout = ((callback: () => void) => { timers.push(callback); return 1 }) as typeof window.setTimeout
    await mount()
    await act(async () => { renderer!.root.findAllByType('select')[0]!.props.onChange({ target: { value: 'opencode' } }) })
    const sessions = ['a', 'b'].map(id => ({ ...preview('/opencode.db').session, sessionId: id, sourceKind: 'sqlite', title: id }))
    state.request.mockResolvedValueOnce({ sessions })
    await act(async () => { timers.at(-1)!() })
    for (const session of sessions) {
      const checkbox = renderer!.root.findByProps({ 'aria-label': session.title })
      await act(async () => { checkbox.props.onChange() })
      state.request.mockResolvedValueOnce({ ...preview(), session })
      await act(async () => { checkbox.parent!.findByType('button').props.onClick() })
      if (session.sessionId === 'a') await chooseCutoff()
    }
    await submit()
    expect(state.create.mock.calls[0]![0]).toMatchObject({ sessionId: 'a', cutoffTurnId: 'codex:a', cutoffVersion: 'first-version' })
    expect(state.create.mock.calls[1]![0]).toMatchObject({ sessionId: 'b', cutoffTurnId: 'codex:b', cutoffVersion: 'last-version' })
  })

  it('never falls back to an unchecked latest turn on a failed file preview or a changed source', async () => {
    state.request.mockRejectedValueOnce(new Error('busy'))
    await mount()
    expect(button('codexHistoryCreate').props.disabled).toBe(true)
    await submit()
    expect(state.create).not.toHaveBeenCalled()
    await act(async () => { button('agentHistoryRefresh').props.onClick() })
    state.create.mockRejectedValueOnce({ code: 'history_source_changed' })
    await submit()
    expect(button('codexHistoryCreate').props.disabled).toBe(true)
    expect(renderer!.root.findByProps({ role: 'status' }).findAllByType('span').at(-1)?.children).toContain('projectHistoryStale')
    const refreshed = preview()
    refreshed.cutoffs[1]!.version = 'new-version'
    state.request.mockResolvedValueOnce(refreshed)
    await act(async () => { button('agentHistoryRefresh').props.onClick() })
    expect(state.create).toHaveBeenCalledTimes(1)
    await submit()
    expect(state.create.mock.calls[1]![0]).toMatchObject({ cutoffTurnId: 'codex:b', cutoffVersion: 'new-version' })
  })

  it('previews and selects a manually chosen OpenCode export', async () => {
    await mount()
    await act(async () => { renderer!.root.findAllByType('select')[0]!.props.onChange({ target: { value: 'opencode' } }) })
    state.pickFiles.mockResolvedValue({ canceled: false, paths: ['/export.json'] })
    state.request.mockResolvedValue({ ...preview('/export.json'), session: { ...preview('/export.json').session, sourceKind: 'export' } })
    await act(async () => { button('openCodeChooseFiles').props.onClick() })
    await submit()
    expect(state.create).toHaveBeenCalledWith(expect.objectContaining({ path: '/export.json', sessionId: 'session', sourceKind: 'export', sourceProvider: 'opencode' }))
  })

  it('disables creation when the selected preview has no completed cutoff', async () => {
    state.request.mockResolvedValue({ ...preview(), cutoffs: [] })
    await mount()
    expect(button('codexHistoryCreate').props.disabled).toBe(true)
  })

  it('shows the last completed cutoff workspace even if the preview has a newer unfinished tail', async () => {
    const value = preview()
    value.session.workspace = '/unfinished-workspace'
    state.request.mockResolvedValue(value)
    await mount()
    expect(workspaceInput().props.value).toBe('/project-b')
    await submit()
    expect(state.create.mock.calls[0]![0]).not.toHaveProperty('workspace')
  })

  it('clears the old selection when changing sources and creates a Claude branch explicitly', async () => {
    await mount()
    await act(async () => { renderer!.root.findAllByType('select')[0]!.props.onChange({ target: { value: 'claude-code' } }) })
    expect(button('codexHistoryCreate').props.disabled).toBe(true)
    await act(async () => { button('codexHistoryChooseFiles').props.onClick() })
    expect(state.request).toHaveBeenLastCalledWith('/v1/history-sources/claude-code/preview', expect.objectContaining({ path: '/source.jsonl' }), expect.any(AbortSignal))
    await submit()
    expect(state.create).toHaveBeenLastCalledWith(expect.objectContaining({ sourceProvider: 'claude-code' }))
  })

  it('shows the selected cutoff directory and leaves its authoritative default to the runtime', async () => {
    await mount()
    expect(workspaceInput().props.value).toBe('/project-b')
    await chooseCutoff()
    expect(workspaceInput().props.value).toBe('/project-a')
    await submit()
    expect(state.create.mock.calls[0]![0]).toMatchObject({ path: '/source.jsonl', cutoffTurnId: 'codex:a' })
    expect(state.create.mock.calls[0]![0]).not.toHaveProperty('workspace')
  })
  it('preserves an explicit workspace edit across cutoff selection and preview pagination', async () => {
    await mount()
    await act(async () => { workspaceInput().props.onChange({ target: { value: '/custom-project' } }) })
    await chooseCutoff()
    await act(async () => { button('more').props.onClick() })
    expect(workspaceInput().props.value).toBe('/custom-project')
    await submit()
    expect(state.create.mock.calls[0]![0]).toMatchObject({ workspace: '/custom-project', cutoffTurnId: 'codex:a' })
  })
  it('pages through branch points independently and keeps the chosen version across message pages', async () => {
    const range = (start: number) => ({ ...preview(), cutoffStart: start, cutoffTotal: 8000,
      cutoffs: Array.from({ length: 40 }, (_, i) => ({ turnId: `t${start + i}`, label: 'Turn', version: `v${start + i}` })) })
    state.request.mockResolvedValueOnce(range(7960)).mockResolvedValueOnce(range(0))
      .mockResolvedValueOnce(range(40)).mockResolvedValueOnce({ ...preview(), cutoffs: [] })
    await mount({ fixedProvider: 'codex' })
    const selector = () => renderer!.root.findByType('select')
    expect(selector().findAllByType('option')).toHaveLength(41)
    const jump = renderer!.root.findByProps({ 'aria-label': 'projectHistoryJump' })
    await act(async () => jump.props.onBlur({ currentTarget: { valueAsNumber: 1 } }))
    expect(state.request.mock.calls[1]![1]).toMatchObject({ cutoffStart: 0, previewId: 'snapshot' })
    await act(async () => selector().props.onChange({ target: { value: 't0' } }))
    await act(async () => renderer!.root.findByProps({ 'aria-label': 'projectHistoryLater' }).props.onClick())
    expect(state.request.mock.calls[2]![1]).toMatchObject({ cutoffStart: 40 })
    await act(async () => { button('more').props.onClick() })
    expect(state.request.mock.calls[3]![1]).toMatchObject({ cursor: 'older', previewId: 'snapshot' })
    expect(selector().findAllByType('option')).toHaveLength(42)
    expect(selector().props.value).toBe('t0')
    await submit()
    expect(state.create.mock.calls[0]![0]).toMatchObject({ cutoffTurnId: 't0', cutoffVersion: 'v0' })
    await act(async () => selector().props.onChange({ target: { value: '' } }))
    await submit()
    expect(state.create.mock.calls[1]![0]).toMatchObject({ cutoffTurnId: 't7999', cutoffVersion: 'v7999' })
  })
  it('clears a manual directory override when previewing another source', async () => {
    await mount()
    state.pickDirectory.mockResolvedValue({ canceled: false, path: '/picked-project' })
    await act(async () => { button('codexHistoryChoose').props.onClick() })
    expect(workspaceInput().props.value).toBe('/picked-project')
    state.pickFiles.mockResolvedValue({ canceled: false, paths: ['/other.jsonl'] })
    state.request.mockResolvedValue(preview('/other.jsonl', '/other-project'))
    await act(async () => { button('codexHistoryChooseFiles').props.onClick() })
    expect(workspaceInput().props.value).toBe('/other-project')
    await submit()
    expect(state.create.mock.calls[0]![0]).not.toHaveProperty('workspace')
  })
  it('pins the source and rebinds the created thread for ADE continuation', async () => {
    await mount({ fixedProvider: 'claude-code', harnessId: 'claude-code' })
    // The source picker is hidden — remaining selects belong to cutoff only.
    expect(renderer!.root.findAllByType('select').every((node) =>
      node.parent?.children.includes('historySourceLabel') !== true)).toBe(true)
    expect(state.request).toHaveBeenLastCalledWith(
      '/v1/history-sources/claude-code/preview', expect.objectContaining({ path: '/source.jsonl' }), expect.any(AbortSignal))
    await submit()
    expect(state.create).toHaveBeenCalledWith(expect.objectContaining({ sourceProvider: 'claude-code' }))
    expect(state.updateHarness).toHaveBeenCalledWith('branch', 'claude-code')
  })

  it('reports the rebind failure when the harness patch rejects', async () => {
    state.updateHarness.mockRejectedValue(new Error('conflict'))
    await mount({ harnessId: 'codex' })
    await submit()
    expect(state.updateHarness).toHaveBeenCalledWith('branch', 'codex')
    expect(renderer!.root.findAllByType('span').some((node) => node.children.includes('conflict'))).toBe(true)
  })

  it('sends the displayed global-directory fallback only when the source has no effective cwd', async () => {
    state.request.mockResolvedValue(preview('/source.jsonl', ''))
    await mount()
    expect(workspaceInput().props.value).toBe('/global-project')
    await chooseCutoff()
    await submit()
    expect(state.create.mock.calls[0]![0]).toMatchObject({ workspace: '/global-project', cutoffTurnId: 'codex:a' })
  })
})
