import { createElement } from 'react'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { DesignTaskProfile } from '../../agent/design-task-profile'
import type { NormalizedThread } from '../../agent/types'
import { useCodeCanvasDesignSurface } from '../../design/code-canvas-design-surface'
import { cloneDesignDocumentForFork } from '../../design/design-document-fork'
import { submitDesignTurn } from '../../design/design-turn-submit'
import { threadDocumentId } from '../../design/thread-whiteboard'
import { useDesignWorkspaceStore } from '../../design/design-workspace-store'
import { patternCatalog, selectPatterns } from '../../design/patterns'
import { useChatStore } from '../../store/chat-store'
import { readComposerDraft, setComposerDraft } from '../../store/composer-draft-store'
import { CanvasTweaksPanel } from './canvas/CanvasTweaksPanel'
import { DesignPatternControl } from './DesignPatternControl'
import { useDesignPromptController } from './useDesignPromptController'

vi.mock('react-i18next', () => ({
  initReactI18next: { type: '3rdParty', init: vi.fn() },
  useTranslation: () => ({ t: (key: string) => key })
}))
vi.mock('../../design/design-turn-submit', () => ({ submitDesignTurn: vi.fn() }))
vi.mock('../../design/design-document-fork', async (original) => ({
  ...await original<typeof import('../../design/design-document-fork')>(), cloneDesignDocumentForFork: vi.fn()
}))

const brief = '模型来源选择器，展示额度'
const board = { id: 'board', kind: 'canvas' as const, title: 'Board', relativePath: 'board.json', createdAt: '', updatedAt: '', versions: [] }
const doc = { id: threadDocumentId('code'), title: 'Design', order: 1, createdAt: '', updatedAt: '', artifacts: [board], activeArtifactId: board.id }
const thread: NormalizedThread = { id: 'code', title: 'Code', workspace: '/ws', agentSurface: 'code', model: '', mode: 'agent', updatedAt: '' }
const profile: DesignTaskProfile = {
  version: 1, target: 'app', outputMedium: 'html', preset: 'none', context: { tone: [] }, lockedAtTurnId: 'turn',
  documentTarget: { documentId: doc.id, boardArtifactId: board.id }
}
const snapshot = selectPatterns(brief, { mode: 'auto' })!
const initialDraft = readComposerDraft()
const initialChat = useChatStore.getState()
const initialDesign = useDesignWorkspaceStore.getState()
let view: ReactTestRenderer
const render = () => act(() => { view = create(createElement(DesignPatternControl, { brief })) })
const button = (key: string) => view.root.findAllByType('button').find((b) => b.children.includes(key))!
const click = (key: string) => act(() => { button(key).props.onClick() })
const context = () => useDesignWorkspaceStore.getState().designContext

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  useChatStore.setState({ activeThreadId: thread.id, threads: [thread], busy: false })
  useDesignWorkspaceStore.setState({ workspaceRoot: '/ws', activeDocumentId: doc.id, documents: [doc],
    artifacts: [board], activeArtifactId: board.id, designContext: { designTarget: 'app' } })
  useCodeCanvasDesignSurface.getState().showDesignDocument(thread.id, '/ws', doc.id)
})
afterEach(() => {
  act(() => view?.unmount())
  setComposerDraft(initialDraft)
  useChatStore.setState(initialChat, true)
  useDesignWorkspaceStore.setState(initialDesign, true)
  useCodeCanvasDesignSurface.getState().clearDesignSurface()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

function boardSender(threadId: string, documentId: string) {
    const ensure = vi.fn(async () => threadId)
    let controller!: ReturnType<typeof useDesignPromptController>
    function BoardSenderProbe() {
      controller = useDesignPromptController({
        route: 'chat', runtimeConnection: 'ready', busy: false, workspaceRoot: '/ws', expectedThreadId: threadId,
        composerAttachments: [], attachmentUploadEnabled: true, composerReasoningEffort: 'auto', composerFastMode: false,
        composerModelGroups: [], designContextSuppressedIds: new Set(), designHtmlElementContext: null,
        setInput: vi.fn(), setAttachmentUploadError: vi.fn(), setError: vi.fn(), setDesignAssistantOpen: vi.fn(),
        ensureDesignThreadForWorkspace: ensure, clearDesignHistory: vi.fn(), sendMessage: vi.fn(),
        getAttachmentScope: () => 'chat', clearComposerAttachments: vi.fn(), clearHtmlElementContext: vi.fn()
      })
      return null
    }
    let probe: ReactTestRenderer
    act(() => { probe = create(createElement(BoardSenderProbe)) })
    act(() => probe.unmount())
    vi.mocked(submitDesignTurn).mockResolvedValue({ status: 'sent', target: 'html', clearAttachments: false })
    return async () => {
      expect(await controller.sendDesignPrompt(readComposerDraft(), { allowMultiPage: false })).toBe(true)
      expect(ensure).toHaveBeenLastCalledWith('/ws', documentId)
      const turn = vi.mocked(submitDesignTurn).mock.calls.at(-1)![0]
      return turn.designTaskProfileForTarget?.({ documentId, boardArtifactId: board.id })?.patternSnapshot
    }
}

describe('HTML design pattern control', () => {
  it('starts off and sends the selected, excluded or manually chosen cards on the open Code board', async () => {
    const send = boardSender(thread.id, doc.id)
    setComposerDraft(brief)
    act(() => { view = create(createElement(CanvasTweaksPanel, {})) })
    expect(view.root.findByProps({ 'data-design-pattern': 'off' })).toBeDefined()
    expect(context().patternChoice).toBeUndefined()
    expect(await send()).toBeUndefined()
    click('designPatternAuto')
    expect(context().patternChoice).toEqual({ mode: 'auto' })
    act(() => setComposerDraft('Just a plain welcome page'))
    expect(JSON.stringify(view.toJSON())).toContain('designPatternNoMatch')
    expect(await send()).toBeUndefined()
    act(() => setComposerDraft(brief))
    expect(await send()).toEqual(snapshot)
    expect(JSON.stringify(view.toJSON())).toContain(snapshot.cards[0].reason)
    expect(JSON.stringify(view.toJSON())).toContain(patternCatalog.find((card) => card.id === 'source-quota')!.example)
    click('designPatternRemove')
    expect(context().patternChoice?.excludedIds).toEqual(['source-quota'])
    expect(await send()).toBeUndefined()
    click('designPatternRestore')
    expect(await send()).toEqual(snapshot)
    click('designPatternManual')
    const picker = view.root.findByProps({ 'aria-label': 'designPatternChoose' })
    act(() => picker.props.onChange({ currentTarget: { value: 'order-filter' } }))
    expect((await send())?.cards[0].id).toBe('order-filter')
    click('designPatternRemove')
    expect(await send()).toBeUndefined()
    click('designPatternOff')
    expect(context().patternChoice).toEqual({ mode: 'off' })
    expect(await send()).toBeUndefined()
  })

  it('does not offer patterns for preview, SVG, free canvas or image tasks', () => {
    useDesignWorkspaceStore.setState({ designIntentMode: 'preview' })
    render()
    expect(view.toJSON()).toBeNull()
    act(() => useDesignWorkspaceStore.setState({ designIntentMode: 'generate', artifacts: [{ ...board, kind: 'svg' }] }))
    expect(view.toJSON()).toBeNull()
    act(() => {
      useDesignWorkspaceStore.setState({ artifacts: [board] })
      useCodeCanvasDesignSurface.getState().showDesignDocument(thread.id, '/ws', doc.id, { surfaceKind: 'kun-canvas' })
    })
    expect(view.toJSON()).toBeNull()
    act(() => {
      useCodeCanvasDesignSurface.getState().showDesignDocument(thread.id, '/ws', doc.id)
      useChatStore.setState({ threads: [{ ...thread, designProfile: { ...profile, outputMedium: 'image' } }] })
    })
    expect(view.toJSON()).toBeNull()
    expect(context().patternChoice).toBeUndefined()
  })

  it('does not reselect for an old task or recompute a locked reason', () => {
    useDesignWorkspaceStore.getState().updateDesignContext({ patternChoice: { mode: 'auto' }, patternSnapshot: snapshot })
    useChatStore.setState({ threads: [{ ...thread, designProfile: profile }] })
    render()
    expect(view.root.findByProps({ 'data-design-pattern': 'off' })).toBeDefined()
    expect(button('designPatternAuto')).toBeUndefined()
    const saved = structuredClone(snapshot)
    saved.cards[0].reason = 'Original reason'
    act(() => useChatStore.setState({ threads: [{ ...thread, designProfile: { ...profile, patternSnapshot: saved } }] }))
    expect(JSON.stringify(view.toJSON())).toContain('Original reason')
    expect(button('designPatternRemove')).toBeUndefined()
    act(() => useCodeCanvasDesignSurface.getState().showDesignDocument(thread.id, '/ws', doc.id, { readOnly: true }))
    expect(view.toJSON()).toBeNull()
  })

  it.each([true, false])('creates a separate direction only on successful activation (%s)', async (success) => {
    const copy = { ...doc, id: 'copy' }
    const commit = vi.fn(async () => {})
    const cleanup = vi.fn(async () => {})
    vi.mocked(cloneDesignDocumentForFork).mockResolvedValue({
      designDocumentTarget: { documentId: copy.id, boardArtifactId: board.id }, commit, cleanup
    })
    const original = { ...thread, designProfile: { ...profile, patternSnapshot: snapshot } }
    useChatStore.setState({ threads: [original], createThread: async () => {
      if (!success) return null
      useChatStore.setState({ activeThreadId: 'new', threads: [original, { ...thread, id: 'new' }] })
      return 'new'
    } })
    useDesignWorkspaceStore.setState({ designContext: { patternSnapshot: snapshot }, rehydrateArtifacts: async () => {
      useDesignWorkspaceStore.setState({ documents: cleanup.mock.calls.length ? [doc] : [doc, copy] })
    } })
    render()
    await act(async () => { button('designPatternNewDirection').props.onClick() })
    expect(cloneDesignDocumentForFork).toHaveBeenCalledWith({ workspaceRoot: '/ws', sourceTarget: profile.documentTarget })
    expect(useChatStore.getState().threads[0].designProfile?.patternSnapshot).toEqual(snapshot)
    expect(useDesignWorkspaceStore.getState().activeDocumentId).toBe(success ? copy.id : doc.id)
    expect(useCodeCanvasDesignSurface.getState().surface?.documentId).toBe(success ? copy.id : doc.id)
    expect(commit).toHaveBeenCalledTimes(success ? 1 : 0)
    expect(cleanup).toHaveBeenCalledTimes(success ? 0 : 1)
    if (success) {
      expect(context().patternSnapshot).toBeUndefined()
      expect(context().patternChoice?.mode).toBe('off')
      const send = boardSender('new', copy.id)
      act(() => setComposerDraft(brief))
      click('designPatternManual')
      act(() => view.root.findByType('select').props.onChange({ currentTarget: { value: 'order-filter' } }))
      expect((await send())?.cards[0].id).toBe('order-filter')
      expect(original.designProfile.patternSnapshot).toEqual(snapshot)
    }
  })
})
