import { createElement } from 'react'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { getProvider } from '../../agent/registry'
import { useChatStore } from '../../store/chat-store'
import { activeComposerDraft } from '../../store/composer-draft-store'
import { forgetThreadComposerDraft } from '../../store/composer-drafts'
import { workComposerReferencesFor } from '../../write/work-composer-references'
import { currentWorkSessionId, useWorkSessionStore } from '../../write/work-session-store'
import { useWriteWorkspaceStore } from '../../write/write-workspace-store'
import { WorkPaperHost } from '../write/WorkPaperHost'
import { WriteInlineAgent } from '../write/WriteInlineAgent'
import { createWriteWorkspaceInlineActions } from '../write/write-workspace-inline-actions'
import { useWorkbenchComposerSubmitController } from './useWorkbenchComposerSubmitController'
import { activateTextFile, controllerParams, type ControllerParams } from './useWorkbenchComposerSubmitController.test-helpers'

vi.mock('react-i18next', () => ({
  initReactI18next: { type: '3rdParty', init: vi.fn() },
  useTranslation: () => ({ t: (key: string) => key })
}))
vi.mock('../write/WritePdfViewer', () => ({ WritePdfViewer: () => null }))
vi.mock('../write/WorkTabStrip', () => ({ WorkSideDocumentHeader: () => null }))
vi.mock('../paper/sidebar/PaperMetadataDrawer', () => ({ PaperMetadataDrawer: () => null }))
vi.mock('../paper/PaperImportDialogHost', () => ({ PaperImportDialogHost: () => null }))
vi.mock('../paper/batch/PaperBatchInterpretDialog', () => ({ PaperBatchInterpretDialogHost: () => null }))
vi.mock('../paper/PaperTaskRing', () => ({ PaperTaskRing: () => null }))
vi.mock('../paper/reader/PaperPdfReader', () => ({ PaperPdfReader: () => null }))

const root = '/Users/me/Work'
const file = `${root}/draft.md`
const threadId = 'selection-session'
const quote = { id: 'old', text: 'unrelated', charCount: 9, sourceTitle: 'draft.md', sourceFilePath: file, createdAt: '2026-07-12T00:00:00Z' }
const selection = { text: 'saved', charCount: 5, ranges: [
  { text: 'saved', charCount: 5, from: 0, to: 5, startLine: 1, startColumn: 1, endLine: 1, endColumn: 6 }
] }
const reference = { path: `${root}/secret.md`, relativePath: 'secret.md', name: 'secret.md', type: 'file' as const, workspaceRoot: root }
const action = { id: 'custom', label: 'Compare', mode: 'chat' as const, prompt: 'Compare these terms' }
const initialWrite = useWriteWorkspaceStore.getState()
const initialChat = useChatStore.getState()
const initialSession = useWorkSessionStore.getState()
let renderer: ReactTestRenderer

function Harness({ params }: { params: ControllerParams }) {
  const { sendWritePrompt } = useWorkbenchComposerSubmitController(params)
  const write = useWriteWorkspaceStore.getState()
  return createElement(WorkPaperHost, {
    leftSidebarCollapsed: false, onToggleLeftSidebar: vi.fn(), conversationStage: false,
    input: params.input!, setInput: params.setInput, onSubmitPrompt: sendWritePrompt, rightPanel: null,
    children: (onSubmitPrompt) => {
      const actions = createWriteWorkspaceInlineActions({
        ...write, workspaceReady: true, richModeActive: false, renderReadOnly: false,
        input: params.input!, setInput: params.setInput, onSubmitPrompt, selection,
        richHandleRef: { current: null }, markdownHandleRef: { current: null },
        t: vi.fn() as unknown as Parameters<typeof createWriteWorkspaceInlineActions>[0]['t'],
        showExportNotice: vi.fn(), startSelectionEdit: vi.fn()
      })
      return createElement(WriteInlineAgent, {
        action: { left: 0, width: 340, anchorLeft: 40, anchorRight: 110, anchorTop: 100, anchorBottom: 120, coordinateScale: 1 },
        readingActions: true, readingText: selection.text, editEnabled: false, onAskChat: actions.submitInlineAgent,
        onQuoteSelection: actions.quoteSelectionToAssistant, quickActions: [action], onQuickAction: actions.runQuickAction })
    }
  })
}

async function mount(overrides: Partial<ControllerParams> = {}) {
  const owner = activeComposerDraft()
  const input = 'Not ready @secret.md'
  const params = controllerParams({
    activeThreadId: useChatStore.getState().activeThreadId, input,
    composerAttachments: [{ id: 'image', kind: 'image' }, { id: 'document', kind: 'document', documentText: 'private' }],
    ...overrides
  })
  owner.setState({ text: input, attachments: { ...owner.getState().attachments, write: params.composerAttachments } })
  const references = workComposerReferencesFor(owner)
  references.setState({ spaceRoot: root, references: [reference] })
  await act(async () => { renderer = create(createElement(Harness, { params })) })
  const click = (name: string) => act(async () => {
    renderer.root.find((node) => node.type === 'button' && node.props['data-selection-action'] === name)
      .props.onClick({ nativeEvent: {} })
  })
  await click('more')
  const expectUntouched = (text = input) => {
    expect(owner.getState().text).toBe(text)
    expect(owner.getState().attachments.write).toEqual(params.composerAttachments)
    expect(references.getState().references).toEqual([reference])
    expect(params.setInput).not.toHaveBeenCalled()
    expect(params.removeComposerAttachments).not.toHaveBeenCalled()
    expect(params.setAttachmentUploadError).not.toHaveBeenCalled()
    expect(window.kunGui.readWorkspaceFile).not.toHaveBeenCalled()
  }
  return { params, owner, click, expectUntouched }
}

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal('navigator', { platform: 'MacIntel' })
  vi.stubGlobal('window', { kunGui: { readWorkspaceFile: vi.fn() }, addEventListener: vi.fn(), removeEventListener: vi.fn() })
  activateTextFile()
  useWriteWorkspaceStore.setState({ workspaceRoot: root, activeFilePath: file, quotedSelections: [quote], flushSave: vi.fn(async () => true) })
  useChatStore.setState({ route: 'write', runtimeConnection: 'ready', activeThreadId: threadId,
    selectThread: vi.fn(async (id) => { useChatStore.setState({ activeThreadId: id }) }), refreshThreads: vi.fn(async () => {}) })
  useWorkSessionStore.getState().select(root, threadId)
})

afterEach(async () => {
  await act(async () => renderer?.unmount())
  useChatStore.setState(initialChat, true)
  useWorkSessionStore.setState(initialSession, true)
  useWriteWorkspaceStore.setState(initialWrite, true)
  forgetThreadComposerDraft(threadId)
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

describe('direct Work selection questions', () => {
  it.each(['explain', 'quick action', 'typed'] as const)('isolates %s from pending composer work', async (kind) => {
    const { click, params, expectUntouched } = await mount({ attachmentUploadEnabled: kind !== 'typed' })
    if (kind === 'explain') await click('explain')
    if (kind === 'quick action') await act(async () => {
      renderer.root.findByProps({ 'aria-label': action.label }).props.onClick({ nativeEvent: {} })
    })
    if (kind === 'typed') {
      const input = renderer.root.findByType('input')
      await act(async () => { input.props.onChange({ target: { value: '  Why this wording?  ' } }) })
      await act(async () => { input.props.onKeyDown({ key: 'Enter', metaKey: true, ctrlKey: false,
        nativeEvent: {}, preventDefault: vi.fn(), stopPropagation: vi.fn() }) })
    }
    await vi.waitFor(() => expect(params.sendMessage).toHaveBeenCalledOnce())
    const [prompt, , options] = vi.mocked(params.sendMessage).mock.calls[0]!
    expect(prompt).toBe(kind === 'typed' ? 'Why this wording?' : kind === 'explain' ? 'writeQuickActionExplainPrompt' : action.prompt)
    expect(options).not.toHaveProperty('attachmentIds')
    expect(options).not.toHaveProperty('attachments')
    expect(options?.fileReferences?.map((item) => item.path)).toEqual([file])
    expect(options?.composerContexts?.find((item) => item.reference.kind === 'work-reference-quotes')?.reference)
      .toMatchObject({ quotes: [{ text: 'saved', lineStart: 1, lineEnd: 1 }] })
    expect(options?.expectedThreadId).toBe(threadId)
    expect(options?.submissionGuard?.()).toBe(true)
    useWorkSessionStore.getState().startDraft(root)
    expect(options?.submissionGuard?.()).toBe(false)
    expect(useWriteWorkspaceStore.getState().quotedSelections).toEqual([quote])
    expectUntouched()
  })

  it('keeps 问 Kun as quote-only', async () => {
    const { click, params, expectUntouched } = await mount()
    await click('quote')
    expect(useWriteWorkspaceStore.getState().quotedSelections.map((item) => item.text)).toEqual(['unrelated', 'saved'])
    expect(params.sendMessage).not.toHaveBeenCalled()
    expectUntouched()
  })

  it('does not restore the question into the draft on rejection', async () => {
    const { click, params, expectUntouched } = await mount({ sendMessage: vi.fn(async () => false) })
    await click('explain')
    await vi.waitFor(() => expect(params.sendMessage).toHaveBeenCalledOnce())
    expect(useWriteWorkspaceStore.getState().quotedSelections).toEqual([quote])
    expectUntouched()
  })

  it('reports a thrown send error without replacing the pending draft', async () => {
    const { click, params, expectUntouched } = await mount({
      sendMessage: vi.fn(async () => { throw new Error('offline') })
    })
    await click('explain')
    await vi.waitFor(() => expect(params.setError).toHaveBeenCalledWith('offline'))
    expect(useWriteWorkspaceStore.getState().quotedSelections).toEqual([quote])
    expectUntouched()
  })

  it('leaves the quote tray and draft alone if the document cannot be saved', async () => {
    useWriteWorkspaceStore.setState({ flushSave: vi.fn(async () => false) })
    const { click, params, expectUntouched } = await mount()
    await click('explain')
    await vi.waitFor(() => expect(useWriteWorkspaceStore.getState().fileError).toBe('writeAssistantSaveBeforeSendFailed'))
    expect(params.sendMessage).not.toHaveBeenCalled()
    expect(useWriteWorkspaceStore.getState().quotedSelections).toEqual([quote])
    expectUntouched()
  })

  it.each(['revision', 'session', 'owner'] as const)('checks %s again after the final async document read', async (change) => {
    const read = vi.fn(async () => {
      if (change === 'revision') useWriteWorkspaceStore.setState({ contentRevision: 1 })
      if (change === 'session') useWorkSessionStore.getState().select(root, 'other')
      if (change === 'owner') forgetThreadComposerDraft(threadId)
      return { ok: true as const, sha256: 'e'.repeat(64) }
    })
    Object.assign(window.kunGui, { readWriteDocumentSha256: read })
    const { click, params, expectUntouched } = await mount()
    await click('explain')
    await vi.waitFor(() => expect(read).toHaveBeenCalledOnce())
    expect(params.sendMessage).not.toHaveBeenCalled()
    expectUntouched()
  })

  it.each(['unchanged', 'file', 'epoch', 'revision', 'session', 'thread', 'route', 'stale failure'] as const)(
    'guards delayed first-session activation: %s', async (change) => {
      useChatStore.setState({ activeThreadId: null })
      useWorkSessionStore.getState().startDraft(root)
      let finish!: () => void
      const gate = new Promise<void>((resolve) => { finish = resolve })
      const createThread = vi.spyOn(getProvider(), 'createThread').mockImplementation(async () => {
        await gate
        if (change === 'stale failure') throw new Error('old creation failed')
        return { id: threadId, workspace: root, title: 'Work', model: '', mode: 'agent', updatedAt: new Date().toISOString() }
      })
      const { click, params, owner, expectUntouched } = await mount()
      await click('explain')
      expect(createThread).toHaveBeenCalledOnce()
      owner.setState({ text: 'Still typing @secret.md' })
      useWriteWorkspaceStore.setState({ selection: { text: 'different', ranges: [], charCount: 9 }, quotedSelections: [] })
      if (change === 'file') useWriteWorkspaceStore.setState({ activeFilePath: `${root}/other.md` })
      if (change === 'epoch') useWriteWorkspaceStore.setState({ documentEpoch: 2 })
      if (change === 'revision') useWriteWorkspaceStore.setState({ contentRevision: 1 })
      if (change === 'session') useWorkSessionStore.getState().select(root, 'chosen')
      if (change === 'thread') useChatStore.setState({ activeThreadId: 'chosen' })
      if (change === 'route') useChatStore.setState({ route: 'chat' })
      if (change === 'stale failure') useChatStore.setState({ route: 'chat', error: 'new context' })
      await act(async () => { finish(); await gate })
      await vi.waitFor(() => expect(useWorkSessionStore.getState().transitions).toBe(0))
      if (change === 'unchanged') {
        await vi.waitFor(() => expect(params.sendMessage).toHaveBeenCalledOnce())
        expect(activeComposerDraft()).toBe(owner)
        const options = vi.mocked(params.sendMessage).mock.calls[0]![2]
        expect(options?.expectedThreadId).toBe(threadId)
        expect(options?.composerContexts?.find((item) => item.reference.kind === 'work-reference-quotes')?.reference)
          .toMatchObject({ quotes: [{ text: 'saved' }] })
      } else {
        if (change === 'stale failure') expect(useChatStore.getState()).toMatchObject({ route: 'chat', error: 'new context' })
        expect(useChatStore.getState().selectThread).not.toHaveBeenCalled()
        expect(currentWorkSessionId(root)).toBe(change === 'session' ? 'chosen' : '')
        expect(params.sendMessage).not.toHaveBeenCalled()
      }
      expectUntouched('Still typing @secret.md')
    })
})
