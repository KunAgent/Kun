import type { SetStateAction } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('react', async (importOriginal) => ({
  ...await importOriginal<typeof import('react')>(),
  useCallback: <T>(callback: T): T => callback
}))

vi.mock('react-i18next', () => ({
  initReactI18next: {
    type: '3rdParty',
    init: vi.fn()
  },
  useTranslation: () => ({
    t: (key: string): string => key
  })
}))

import { showDraftReference } from '../../term-learning/term-reference'
import { stubTermReference } from '../../term-learning/term-reference.test-helpers'
import { useChatStore } from '../../store/chat-store'
import { activeComposerDraft, readComposerDraft, setComposerDraft } from '../../store/composer-draft-store'
import { forgetThreadComposerDraft } from '../../store/composer-drafts'
import { workComposerReferencesFor } from '../../write/work-composer-references'
import { clearWriteWorkspaceSaveQueueForTests } from '../../write/write-save-coordinator'
import { useWriteWorkspaceStore } from '../../write/write-workspace-store'
import { useWorkbenchComposerSubmitController } from './useWorkbenchComposerSubmitController'
import {
  activateTextFile,
  controllerParams,
  type ControllerParams
} from './useWorkbenchComposerSubmitController.test-helpers'
import type { ModelProviderModelGroup } from '@shared/kun-gui-api'

function deferred<T>(): { promise: Promise<T>; resolve: (value: T) => void } {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((nextResolve) => {
    resolve = nextResolve
  })
  return { promise, resolve }
}

function inputHarness(initial: string): {
  getValue: () => string
  setInput: ControllerParams['setInput']
} {
  let value = initial
  const setInput = vi.fn((next: SetStateAction<string>) => {
    value = typeof next === 'function' ? next(value) : next
  })
  return { getValue: () => value, setInput }
}

describe('useWorkbenchComposerSubmitController', () => {
  beforeEach(() => {
    vi.stubGlobal('window', { kunGui: {} })
    useChatStore.setState({ route: 'write', runtimeConnection: 'ready', activeThreadId: 'thr_mapped' })
    activateTextFile()
  })

  afterEach(() => {
    useWriteWorkspaceStore.getState().resetWorkspace()
    clearWriteWorkspaceSaveQueueForTests()
    vi.unstubAllGlobals()
  })

  describe('/swarm', () => {
    const { graphEnabled, composerHarnessId, composerOrchestration } = useChatStore.getState()
    beforeEach(() => {
      useChatStore.setState({ route: 'chat', graphEnabled: true, composerHarnessId: 'kun', composerOrchestration: 'direct' })
    })
    afterEach(() => { useChatStore.setState({ graphEnabled, composerHarnessId, composerOrchestration }) })

    it('submits one Graph turn with attachments and no sticky switch or canvas dispatch', async () => {
      const input = '/swarm Review UI and API\nDraw a dependency graph'
      const params = controllerParams({ route: 'chat', input, composerAttachments: [
        { id: 'doc', kind: 'document', name: 'notes.txt', mimeType: 'text/plain', documentText: 'project notes' }
      ] })
      useWorkbenchComposerSubmitController(params).handleSend()
      await vi.waitFor(() => expect(params.sendMessage).toHaveBeenCalledOnce())
      expect(params.sendMessage).toHaveBeenCalledWith(expect.stringMatching(/^\/swarm [\s\S]*project notes[\s\S]*Review UI and API\nDraw a dependency graph$/), 'agent',
        expect.objectContaining({ orchestration: 'graph', displayText: input, expectedThreadId: 'thr_mapped', attachmentIds: ['doc'] }))
      expect(params.buildCodeCanvasOutboundPrompt).not.toHaveBeenCalled()
      expect(useChatStore.getState().composerOrchestration).toBe('direct')
    })

    it.each([
      ['/swarm  ', 'agent', true, 'kun', 'swarm.missingTask'],
      ['/swarm build', 'agent', false, 'kun', 'swarm.enableGraph'],
      ['/swarm build', 'agent', true, 'codex', 'kunAgentRequiredForWorkflow'],
      ['/swarm build', 'plan', true, 'kun', 'swarm.requireAgent'],
      ['/swarm build', 'auto', true, 'kun', 'swarm.requireAgent']
    ] as const)('keeps the draft for %s / %s / graph=%s / %s', (input, composerMode, enabled, harness, error) => {
      useChatStore.setState({ graphEnabled: enabled, composerHarnessId: harness })
      const params = controllerParams({ route: 'chat', input, composerMode })
      useWorkbenchComposerSubmitController(params).handleSend()
      expect(params.setError).toHaveBeenCalledWith(error)
      expect(params.sendMessage).not.toHaveBeenCalled()
      expect(params.sendPlanTurn).not.toHaveBeenCalled()
      expect(params.setInput).not.toHaveBeenCalled()
      expect(params.clearComposerAttachments).not.toHaveBeenCalled()
    })

    it.each([
      '/swarm 分别检查隐私政策页和帮助页的排版',
      '/swarm 对比前端和后端逻辑，不要运行测试',
      '按依赖分阶段执行：先重构接口，验收通过后再迁移客户端',
      'Execute the dependent stages: update the schema, then migrate clients after approval.'
    ])('routes just this Ultra turn through Graph without rewriting %s', async input => {
      const params = controllerParams({ route: 'chat', input, composerReasoningEffort: 'kun-ultra' })
      useWorkbenchComposerSubmitController(params).handleSend()
      await vi.waitFor(() => expect(params.sendMessage).toHaveBeenCalledOnce())
      expect(params.sendMessage).toHaveBeenCalledWith(input, 'agent', expect.objectContaining({
        orchestration: 'graph', reasoningEffort: 'kun-ultra'
      }))
      expect(useChatStore.getState().composerOrchestration).toBe('direct')
    })

    it.each([
      ['/swarm 检查用户隐私数据', 'swarm.sensitive'],
      ['/swarm 比较前后端，不要委派', 'swarm.optOut']
    ])('keeps conflicting requests editable: %s', async (input, message) => {
      const params = controllerParams({ route: 'chat', input, composerReasoningEffort: 'kun-ultra' })
      useWorkbenchComposerSubmitController(params).handleSend()
      await vi.waitFor(() => expect(params.setError).toHaveBeenCalledWith(message))
      expect(params.sendMessage).not.toHaveBeenCalled()
      expect(params.setInput).not.toHaveBeenCalled()
      expect(params.clearComposerAttachments).not.toHaveBeenCalled()
    })

    it.each([
      ['按依赖分阶段执行：先迁移，再验收', 'auto', true],
      ['按依赖分阶段执行：先迁移，再验收', 'kun-ultra', false],
      ['按依赖分阶段执行：先迁移，再验收。禁止调用代理', 'kun-ultra', true],
      ['请解释怎么按依赖分阶段执行', 'kun-ultra', true],
      ['按依赖分阶段执行是什么意思', 'kun-ultra', true],
      ['按依赖分阶段执行：先给我计划，确认前不执行。', 'kun-ultra', true],
      ['按依赖分阶段执行：先列计划，等我确认', 'kun-ultra', true],
      ['按依赖分阶段执行：先重构接口，再迁移客户端，待我批准后开始', 'kun-ultra', true],
      ['Execute the dependent stages: give me a plan first, pending my approval.', 'kun-ultra', true],
      ['Compare two dependency graph implementations', 'kun-ultra', true],
      ['按依赖分阶段执行：更新密钥', 'kun-ultra', true]
    ] as const)('does not switch orchestration without both scope and authorization: %s / %s / %s', async (input, composerReasoningEffort, enabled) => {
      useChatStore.setState({ graphEnabled: enabled })
      const params = controllerParams({ route: 'chat', input, composerReasoningEffort })
      useWorkbenchComposerSubmitController(params).handleSend()
      await vi.waitFor(() => expect(params.sendMessage).toHaveBeenCalledOnce())
      // Existing canvas routing can format a graph-related question, but must not dispatch it.
      expect(params.sendMessage).toHaveBeenCalledWith(expect.any(String), 'agent', expect.not.objectContaining({ orchestration: 'graph' }))
    })

    it.each(['/swarmup check', 'explain /swarm build'])('does not intercept %s', async input => {
      const params = controllerParams({ route: 'chat', input })
      useWorkbenchComposerSubmitController(params).handleSend()
      await vi.waitFor(() => expect(params.sendMessage).toHaveBeenCalledOnce())
      expect(params.sendMessage).toHaveBeenCalledWith(input, 'agent', expect.not.objectContaining({ orchestration: 'graph' }))
    })
  })

  it('does not clear a new thread draft or send an old whiteboard snapshot after switching chats', async () => {
    useChatStore.setState({ route: 'chat', activeThreadId: 'thr_mapped', runtimeConnection: 'ready' })
    const pending = deferred<string>()
    const params = controllerParams({
      route: 'chat', input: 'Draw a dependency graph for this module',
      buildCodeCanvasOutboundPrompt: vi.fn(() => pending.promise)
    })
    useWorkbenchComposerSubmitController(params).handleSend()
    await vi.waitFor(() => expect(params.buildCodeCanvasOutboundPrompt).toHaveBeenCalledOnce())
    useChatStore.setState({ activeThreadId: 'thr_other' })
    pending.resolve('old whiteboard snapshot')
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(params.sendMessage).not.toHaveBeenCalled()
    expect(params.setInput).not.toHaveBeenCalled()
    expect(params.clearComposerAttachments).not.toHaveBeenCalled()
  })

  it.each(['chat', 'ade'] as const)('passes only a visible %s reference, never rewriting the prompt', async route => {
    useChatStore.setState({ route, runtimeConnection: 'ready' })
    const { text, reference } = stubTermReference('/repo')
    const clear = showDraftReference({ root: '/repo', threadId: 'thr_mapped', text, reference })
    const params = controllerParams({ route, workspaceRoot: '/repo', input: text })
    try {
      useWorkbenchComposerSubmitController(params).handleSend()
      await vi.waitFor(() => expect(params.sendMessage).toHaveBeenCalledWith(text, 'agent',
        expect.objectContaining({ termReference: reference })))
    } finally { clear() }
  })

  it('forwards ADE uploads without consuming Code file references', async () => {
    useChatStore.setState({ route: 'ade', activeThreadId: null, runtimeConnection: 'ready' })
    const sendMessage = vi.fn(async (..._args: Parameters<ControllerParams['sendMessage']>) => true)
    const clearComposerFileReferences = vi.fn()
    const attachment = { id: 'ade-image', kind: 'image' as const, name: 'image.png', mimeType: 'image/png' }
    const controller = useWorkbenchComposerSubmitController(controllerParams({
      route: 'ade', activeThreadId: null, input: 'review image',
      composerAttachments: [attachment],
      composerFileReferences: [{ path: '/repo/code.ts', relativePath: 'code.ts', name: 'code.ts' }],
      getAttachmentScope: () => 'ade',
      clearComposerFileReferences,
      sendMessage
    }))
    controller.handleSend()
    await vi.waitFor(() => expect(sendMessage).toHaveBeenCalledOnce())
    expect(sendMessage).toHaveBeenCalledWith('review image', 'agent', expect.objectContaining({
      attachmentIds: ['ade-image'], attachments: [attachment]
    }))
    expect(sendMessage.mock.calls[0]?.[2]?.fileReferences).toBeUndefined()
    expect(clearComposerFileReferences).not.toHaveBeenCalled()
  })

  it('keeps an Automatic draft until the configuration actually submits it', async () => {
    useChatStore.setState({ route: 'chat', runtimeConnection: 'ready' })
    const input = inputHarness('implement automatic mode')
    let onSubmitting: (() => void) | undefined
    let onStarted: (() => void) | undefined
    const requestAutoPlanBuild = vi.fn(async (request: { onSubmitting?: () => void; onStarted: () => void }) => {
      onSubmitting = request.onSubmitting
      onStarted = request.onStarted
      return 'dialog' as const
    })
    const clearComposerAttachments = vi.fn()
    const clearComposerFileReferences = vi.fn()
    const controller = useWorkbenchComposerSubmitController(controllerParams({
      route: 'chat',
      composerMode: 'auto',
      input: input.getValue(),
      setInput: input.setInput,
      requestAutoPlanBuild,
      clearComposerAttachments,
      clearComposerFileReferences,
      workspaceRoot: '/tmp/write'
    }))

    controller.handleSend()
    await vi.waitFor(() => expect(requestAutoPlanBuild).toHaveBeenCalledOnce())
    // While the confirmation dialog is open the draft must stay put.
    expect(input.getValue()).toBe('implement automatic mode')
    expect(clearComposerAttachments).not.toHaveBeenCalled()
    expect(clearComposerFileReferences).not.toHaveBeenCalled()

    // Submitting consumes the composer immediately, before admission/onStarted.
    onSubmitting?.()
    expect(input.getValue()).toBe('')
    expect(clearComposerAttachments).toHaveBeenCalledOnce()
    expect(clearComposerFileReferences).toHaveBeenCalledOnce()

    // onStarted only confirms acceptance and must not clear anything again.
    input.setInput('typed while waiting')
    onStarted?.()
    expect(input.getValue()).toBe('typed while waiting')
  })

  it('restores the Automatic snapshot when admission rejects it', async () => {
    useChatStore.setState({ route: 'chat', runtimeConnection: 'ready', activeThreadId: 'thr_mapped' })
    const input = inputHarness('automatic draft')
    let onSubmitting: (() => void) | undefined
    let onRejected: (() => void) | undefined
    const requestAutoPlanBuild = vi.fn(async (request: { onSubmitting?: () => void; onRejected?: () => void }) => {
      onSubmitting = request.onSubmitting
      onRejected = request.onRejected
      return 'dialog' as const
    })
    const controller = useWorkbenchComposerSubmitController(controllerParams({
      route: 'chat',
      composerMode: 'auto',
      input: input.getValue(),
      setInput: input.setInput,
      requestAutoPlanBuild,
      workspaceRoot: '/tmp/write'
    }))

    controller.handleSend()
    await vi.waitFor(() => expect(requestAutoPlanBuild).toHaveBeenCalledOnce())
    onSubmitting?.()
    expect(input.getValue()).toBe('')

    onRejected?.()
    await vi.waitFor(() => expect(input.getValue()).toBe('automatic draft'))
  })

  it('merges text typed while an Automatic admission was pending', async () => {
    useChatStore.setState({ route: 'chat', runtimeConnection: 'ready', activeThreadId: 'thr_mapped' })
    const input = inputHarness('original draft')
    let onSubmitting: (() => void) | undefined
    let onRejected: (() => void) | undefined
    const requestAutoPlanBuild = vi.fn(async (request: { onSubmitting?: () => void; onRejected?: () => void }) => {
      onSubmitting = request.onSubmitting
      onRejected = request.onRejected
      return 'dialog' as const
    })
    const controller = useWorkbenchComposerSubmitController(controllerParams({
      route: 'chat',
      composerMode: 'auto',
      input: input.getValue(),
      setInput: input.setInput,
      requestAutoPlanBuild,
      workspaceRoot: '/tmp/write'
    }))

    controller.handleSend()
    await vi.waitFor(() => expect(requestAutoPlanBuild).toHaveBeenCalledOnce())
    onSubmitting?.()
    expect(input.getValue()).toBe('')
    input.setInput('typed while waiting')

    onRejected?.()
    await vi.waitFor(() => expect(input.getValue()).toBe('original draft\n\ntyped while waiting'))
  })

  it('does not restore a stale Automatic draft into a different thread', async () => {
    useChatStore.setState({ route: 'chat', runtimeConnection: 'ready', activeThreadId: 'thr_mapped' })
    const input = inputHarness('original draft')
    let onSubmitting: (() => void) | undefined
    let onRejected: (() => void) | undefined
    const requestAutoPlanBuild = vi.fn(async (request: { onSubmitting?: () => void; onRejected?: () => void }) => {
      onSubmitting = request.onSubmitting
      onRejected = request.onRejected
      return 'dialog' as const
    })
    const controller = useWorkbenchComposerSubmitController(controllerParams({
      route: 'chat',
      composerMode: 'auto',
      input: input.getValue(),
      setInput: input.setInput,
      requestAutoPlanBuild,
      workspaceRoot: '/tmp/write'
    }))

    controller.handleSend()
    await vi.waitFor(() => expect(requestAutoPlanBuild).toHaveBeenCalledOnce())
    onSubmitting?.()
    useChatStore.setState({ activeThreadId: 'thr_other' })
    input.setInput('new thread draft')

    onRejected?.()
    await vi.waitFor(() => expect(input.getValue()).toBe('new thread draft'))
  })

  it('restores captured attachments when admission rejects', async () => {
    useChatStore.setState({ route: 'chat', runtimeConnection: 'ready', activeThreadId: 'thr_mapped' })
    const input = inputHarness('')
    let onSubmitting: (() => void) | undefined
    let onRejected: (() => void) | undefined
    const requestAutoPlanBuild = vi.fn(async (request: { onSubmitting?: () => void; onRejected?: () => void }) => {
      onSubmitting = request.onSubmitting
      onRejected = request.onRejected
      return 'dialog' as const
    })
    const restoreComposerAttachments = vi.fn(async () => undefined)
    const attachment = { id: 'attachment-1', kind: 'image' as const, name: 'pic.png', mimeType: 'image/png' }
    const controller = useWorkbenchComposerSubmitController(controllerParams({
      route: 'chat',
      composerMode: 'auto',
      input: input.getValue(),
      setInput: input.setInput,
      requestAutoPlanBuild,
      restoreComposerAttachments,
      composerAttachments: [attachment],
      getAttachmentScope: () => 'chat',
      workspaceRoot: '/tmp/write'
    }))

    controller.handleSend()
    await vi.waitFor(() => expect(requestAutoPlanBuild).toHaveBeenCalledOnce())
    onSubmitting?.()
    onRejected?.()

    await vi.waitFor(() => expect(restoreComposerAttachments).toHaveBeenCalledWith([attachment], 'chat'))
  })

  it('keeps a rejected Work send and its file references in the original session of the same space', async () => {
    const sending = deferred<boolean>()
    const sendMessage = vi.fn((..._args: Parameters<ControllerParams['sendMessage']>) => sending.promise)
    const remember = (name: string) => {
      const refs = workComposerReferencesFor(activeComposerDraft())
      refs.getState().bindSpace('/tmp/write')
      refs.getState().add({ path: `/tmp/write/${name}`, name, relativePath: name, type: 'file', workspaceRoot: '/tmp/write' })
      return refs
    }
    vi.stubGlobal('window', { kunGui: { readWorkspaceFile: vi.fn(async () => ({ ok: true, content: 'notes', truncated: false })) } })
    useChatStore.setState({ activeThreadId: 'work-a' })
    const owner = activeComposerDraft()
    const refs = remember('a.md')
    setComposerDraft('  ask about @a.md  ')
    const controller = useWorkbenchComposerSubmitController(controllerParams({
      activeThreadId: 'work-a', input: undefined, setInput: setComposerDraft, sendMessage
    }))
    try {
      controller.handleSend()
      await vi.waitFor(() => expect(sendMessage).toHaveBeenCalledOnce())
      expect(readComposerDraft()).toBe('')
      refs.getState().remove('a.md')
      useChatStore.setState({ activeThreadId: 'work-b' })
      expect(workComposerReferencesFor(activeComposerDraft()).getState().references).toEqual([])
      const otherRefs = remember('b.md')
      setComposerDraft('next question')
      expect(sendMessage.mock.calls[0]?.[2]?.submissionGuard?.()).toBe(false)
      sending.resolve(false)
      await vi.waitFor(() => expect(owner.getState().text).toBe('  ask about @a.md  '))
      expect(readComposerDraft()).toBe('next question')
      expect(otherRefs.getState().references.map((item) => item.name)).toEqual(['b.md'])
      expect(refs.getState().references.map((item) => item.name)).toEqual(['a.md'])
    } finally {
      forgetThreadComposerDraft('work-a')
      forgetThreadComposerDraft('work-b')
    }
  })

  it('restores the Write prompt when the send is rejected', async () => {
    const input = inputHarness('keep this prompt')
    const sendMessage = vi.fn(async () => false)
    const controller = useWorkbenchComposerSubmitController(controllerParams({
      sendMessage,
      setInput: input.setInput
    }))

    controller.sendWritePrompt('keep this prompt')

    await vi.waitFor(() => expect(sendMessage).toHaveBeenCalledOnce())
    await vi.waitFor(() => expect(input.getValue()).toBe('keep this prompt'))
  })

  it('saves the captured draft before sending it to the writing assistant', async () => {
    const write = deferred<{ ok: true; path: string; savedAt: string }>()
    const writeWorkspaceFile = vi.fn(() => write.promise)
    vi.stubGlobal('window', { kunGui: { writeWorkspaceFile } })
    useWriteWorkspaceStore.getState().setFileContent('latest local draft')
    const input = inputHarness('revise it')
    const sendMessage = vi.fn(async (..._args: Parameters<ControllerParams['sendMessage']>) => true)
    const controller = useWorkbenchComposerSubmitController(controllerParams({
      input: 'revise it',
      sendMessage,
      setInput: input.setInput
    }))

    controller.sendWritePrompt('revise it')

    await vi.waitFor(() => expect(writeWorkspaceFile).toHaveBeenCalledWith({
      path: '/tmp/write/draft.md',
      workspaceRoot: '/tmp/write',
      expectedContent: 'saved draft',
      content: 'latest local draft'
    }))
    expect(sendMessage).not.toHaveBeenCalled()
    write.resolve({
      ok: true,
      path: '/tmp/write/draft.md',
      savedAt: '2026-07-12T00:00:00.000Z'
    })

    await vi.waitFor(() => expect(sendMessage).toHaveBeenCalledOnce())
    expect(sendMessage).toHaveBeenCalledWith(
      expect.stringContaining('revise it'),
      'agent',
      expect.objectContaining({
        writeContext: {
          workspaceRoot: '/tmp/write',
          activeFilePath: '/tmp/write/draft.md',
          documentEpoch: 1,
          contentRevision: 1
        }
      })
    )
  })

  it('waits for an older save and persists an undo before sending', async () => {
    const firstWrite = deferred<{ ok: true; path: string; savedAt: string }>()
    const writeWorkspaceFile = vi.fn()
      .mockImplementationOnce(() => firstWrite.promise)
      .mockResolvedValue({
        ok: true,
        path: '/tmp/write/draft.md',
        savedAt: '2026-07-12T00:00:02.000Z'
      })
    vi.stubGlobal('window', { kunGui: { writeWorkspaceFile } })
    useWriteWorkspaceStore.getState().setFileContent('temporary edit')
    const olderSave = useWriteWorkspaceStore.getState().flushSave('/tmp/write')
    await vi.waitFor(() => expect(writeWorkspaceFile).toHaveBeenCalledTimes(1))
    useWriteWorkspaceStore.getState().setFileContent('saved draft')
    const sendMessage = vi.fn(async (..._args: Parameters<ControllerParams['sendMessage']>) => true)
    const controller = useWorkbenchComposerSubmitController(controllerParams({
      input: 'summarize the undo',
      sendMessage,
      setInput: inputHarness('summarize the undo').setInput
    }))

    controller.sendWritePrompt('summarize the undo')
    firstWrite.resolve({
      ok: true,
      path: '/tmp/write/draft.md',
      savedAt: '2026-07-12T00:00:01.000Z'
    })

    await expect(olderSave).resolves.toBe(true)
    await vi.waitFor(() => expect(sendMessage).toHaveBeenCalledOnce())
    expect(writeWorkspaceFile.mock.calls.map(([payload]) => payload.content)).toEqual([
      'temporary edit',
      'saved draft'
    ])
  })

  it('restores the prompt and does not send when the draft save fails', async () => {
    vi.stubGlobal('window', {
      kunGui: {
        writeWorkspaceFile: vi.fn(async () => ({ ok: false as const, message: 'disk full' }))
      }
    })
    useWriteWorkspaceStore.getState().setFileContent('unsaved draft')
    const input = inputHarness('keep me')
    const sendMessage = vi.fn(async () => true)
    const controller = useWorkbenchComposerSubmitController(controllerParams({
      input: 'keep me',
      sendMessage,
      setInput: input.setInput
    }))

    controller.sendWritePrompt('keep me')

    await vi.waitFor(() => expect(input.getValue()).toBe('keep me'))
    expect(sendMessage).not.toHaveBeenCalled()
    expect(useWriteWorkspaceStore.getState()).toMatchObject({
      fileContent: 'unsaved draft',
      saveStatus: 'error',
      fileError: 'disk full'
    })
  })

  it('does not overwrite text typed while a failed send was pending', async () => {
    const sending = deferred<boolean>()
    const input = inputHarness('first prompt')
    const controller = useWorkbenchComposerSubmitController(controllerParams({
      input: 'first prompt',
      sendMessage: vi.fn(() => sending.promise),
      setInput: input.setInput
    }))

    controller.sendWritePrompt('first prompt')
    await vi.waitFor(() => expect(input.getValue()).toBe(''))
    input.setInput('new prompt typed while waiting')
    sending.resolve(false)

    await vi.waitFor(() => expect(input.getValue()).toBe(
      'first prompt\n\nnew prompt typed while waiting'
    ))
  })

  it('aborts when the active file changes while saving', async () => {
    const write = deferred<{ ok: true; path: string; savedAt: string }>()
    vi.stubGlobal('window', { kunGui: { writeWorkspaceFile: vi.fn(() => write.promise) } })
    useWriteWorkspaceStore.getState().setFileContent('draft A')
    const input = inputHarness('edit A')
    const sendMessage = vi.fn(async () => true)
    const controller = useWorkbenchComposerSubmitController(controllerParams({
      input: 'edit A',
      sendMessage,
      setInput: input.setInput
    }))

    controller.sendWritePrompt('edit A')
    useWriteWorkspaceStore.setState({
      activeFilePath: '/tmp/write/b.md',
      fileContent: 'draft B',
      persistedContent: 'draft B',
      documentEpoch: 2,
      contentRevision: 0,
      saveStatus: 'saved'
    })
    write.resolve({
      ok: true,
      path: '/tmp/write/draft.md',
      savedAt: '2026-07-12T00:00:00.000Z'
    })

    await vi.waitFor(() => expect(input.getValue()).toBe('edit A'))
    expect(sendMessage).not.toHaveBeenCalled()
  })

  it('aborts instead of sending stale retrieval when the document changes mid-retrieval', async () => {
    const retrieval = deferred<{ ok: false; message: string }>()
    vi.stubGlobal('window', {
      kunGui: { retrieveWriteContext: vi.fn(() => retrieval.promise) }
    })
    const input = inputHarness('summarize')
    const sendMessage = vi.fn(async () => true)
    const controller = useWorkbenchComposerSubmitController(controllerParams({
      input: 'summarize',
      sendMessage,
      setInput: input.setInput
    }))

    controller.sendWritePrompt('summarize')
    await vi.waitFor(() => expect(window.kunGui.retrieveWriteContext).toHaveBeenCalledOnce())
    useWriteWorkspaceStore.getState().setFileContent('edit typed during retrieval')
    retrieval.resolve({ ok: false, message: 'no retrieval result' })

    await vi.waitFor(() => expect(input.getValue()).toBe('summarize'))
    expect(sendMessage).not.toHaveBeenCalled()
  })

  it('does not restore a stale Write prompt into another route composer', async () => {
    const retrieval = deferred<{ ok: false; message: string }>()
    vi.stubGlobal('window', {
      kunGui: { retrieveWriteContext: vi.fn(() => retrieval.promise) }
    })
    const input = inputHarness('write prompt')
    const sendMessage = vi.fn(async () => true)
    const controller = useWorkbenchComposerSubmitController(controllerParams({
      input: 'write prompt',
      sendMessage,
      setInput: input.setInput
    }))

    controller.sendWritePrompt('write prompt')
    await vi.waitFor(() => expect(window.kunGui.retrieveWriteContext).toHaveBeenCalledOnce())
    useChatStore.setState({ route: 'chat' })
    input.setInput('new chat prompt')
    retrieval.resolve({ ok: false, message: 'no retrieval result' })
    await retrieval.promise
    await Promise.resolve()

    expect(input.getValue()).toBe('new chat prompt')
    expect(sendMessage).not.toHaveBeenCalled()
  })

  it('allows asking about a clean truncated document without trying to write it', async () => {
    useWriteWorkspaceStore.setState({ fileTruncated: true })
    const input = inputHarness('what is this?')
    const sendMessage = vi.fn(async () => true)
    const controller = useWorkbenchComposerSubmitController(controllerParams({
      input: 'what is this?',
      sendMessage,
      setInput: input.setInput
    }))

    controller.sendWritePrompt('what is this?')

    await vi.waitFor(() => expect(sendMessage).toHaveBeenCalledOnce())
  })

  it('consumes only captured quote and attachment ids after a successful send', async () => {
    const sending = deferred<boolean>()
    const removeComposerAttachments = vi.fn()
    const oldQuote = {
      id: 'quote-old',
      text: 'old quote',
      sourceTitle: 'draft.md',
      sourceFilePath: '/tmp/write/draft.md',
      charCount: 9,
      createdAt: '2026-07-12T00:00:00.000Z'
    }
    const newQuote = { ...oldQuote, id: 'quote-new', text: 'new quote' }
    useWriteWorkspaceStore.setState({ quotedSelections: [oldQuote] })
    const sendMessage = vi.fn(() => sending.promise)
    const controller = useWorkbenchComposerSubmitController(controllerParams({
      composerAttachments: [{
        id: 'attachment-old',
        kind: 'image',
        name: 'old.png',
        mimeType: 'image/png'
      }],
      input: 'use these',
      removeComposerAttachments,
      sendMessage,
      setInput: inputHarness('use these').setInput
    }))

    controller.sendWritePrompt('use these')
    await vi.waitFor(() => expect(sendMessage).toHaveBeenCalledOnce())
    useWriteWorkspaceStore.setState({ quotedSelections: [oldQuote, newQuote] })
    sending.resolve(true)

    await vi.waitFor(() => expect(removeComposerAttachments).toHaveBeenCalledWith(
      ['attachment-old'],
      'write'
    ))
    expect(useWriteWorkspaceStore.getState().quotedSelections).toEqual([newQuote])
  })

  it.each(['agent', 'plan'] as const)('does not submit a previous chat’s Fast %s request after a switch', async (composerMode) => {
    useChatStore.setState({ route: 'chat', activeThreadId: 'thr_mapped' })
    const params = controllerParams({
      route: 'chat', composerMode, input: 'check this', composerFastMode: true,
      composerModel: 'gpt-5.4', composerProviderId: 'codex', composerModelGroups: [{
        providerId: 'codex', label: 'ChatGPT', modelIds: ['gpt-5.4'],
        modelInfo: { 'gpt-5.4': { id: 'gpt-5.4', serviceTiers: [{ id: 'priority' }] } }
      }]
    })
    useWorkbenchComposerSubmitController(params).handleSend()
    useChatStore.setState({ activeThreadId: 'thr_other' })
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(params.sendMessage).not.toHaveBeenCalled()
    expect(params.sendPlanTurn).not.toHaveBeenCalled()
    expect(params.setInput).not.toHaveBeenCalled()
  })

  it('snapshots the priority service tier for an eligible Codex chat send', async () => {
    useChatStore.setState({ route: 'chat' })
    const sendMessage = vi.fn(async () => true)
    const modelGroup: ModelProviderModelGroup = {
      providerId: 'codex-2',
      presetSource: 'codex',
      label: 'ChatGPT subscription 2',
      modelIds: ['gpt-5.4'],
      modelProfiles: {
        'gpt-5.4': {
          inputModalities: ['text', 'image'],
          outputModalities: ['text'],
          supportsToolCalling: true,
          messageParts: ['text', 'image_url'],
          serviceTiers: ['priority']
        }
      }
    }
    const controller = useWorkbenchComposerSubmitController(controllerParams({
      route: 'chat',
      input: 'ship it',
      composerModel: 'gpt-5.4',
      composerProviderId: 'codex-2',
      composerModelGroups: [modelGroup],
      composerFastMode: true,
      getAttachmentScope: () => 'chat',
      sendMessage
    }))

    controller.handleSend()

    await vi.waitFor(() => expect(sendMessage).toHaveBeenCalledWith(
      'ship it',
      'agent',
      expect.objectContaining({ expectedThreadId: 'thr_mapped', serviceTier: 'priority' })
    ))
    useChatStore.setState({ activeThreadId: 'other' })
    const standard = useWorkbenchComposerSubmitController(controllerParams({
      activeThreadId: 'other', route: 'chat', input: 'check it', composerModel: 'gpt-5.4',
      composerProviderId: 'codex-2', composerModelGroups: [modelGroup], composerFastMode: false,
      getAttachmentScope: () => 'chat', sendMessage
    }))
    standard.handleSend()
    await vi.waitFor(() => expect(sendMessage).toHaveBeenLastCalledWith(
      'check it', 'agent', expect.not.objectContaining({ serviceTier: expect.any(String) })
    ))
  })

  it('sends ultrafast only when the selected Codex model catalog offers it', async () => {
    useChatStore.setState({ route: 'chat' })
    const sendMessage = vi.fn(async () => true)
    const modelGroup: ModelProviderModelGroup = {
      providerId: 'ade-cred:native-login',
      nativeHarnessId: 'codex',
      label: 'Codex',
      modelIds: ['gpt-6.2-sol', 'gpt-6-luna'],
      modelInfo: {
        'gpt-6.2-sol': { id: 'gpt-6.2-sol', serviceTiers: [{ id: 'priority' }, { id: 'ultrafast' }] },
        'gpt-6-luna': { id: 'gpt-6-luna', serviceTiers: [{ id: 'priority' }] }
      }
    }
    useChatStore.getState().setComposerSpeedTier('ultrafast')
    try {
      const entitled = useWorkbenchComposerSubmitController(controllerParams({
        route: 'chat', input: 'ship it', composerModel: 'gpt-6.2-sol', composerProviderId: modelGroup.providerId,
        composerModelGroups: [modelGroup], composerFastMode: false, getAttachmentScope: () => 'chat', sendMessage
      }))
      entitled.handleSend()
      await vi.waitFor(() => expect(sendMessage).toHaveBeenCalledWith(
        'ship it', 'agent', expect.objectContaining({ serviceTier: 'ultrafast' })
      ))
      sendMessage.mockClear()
      const plain = useWorkbenchComposerSubmitController(controllerParams({
        route: 'chat', input: 'ship it', composerModel: 'gpt-6-luna', composerProviderId: modelGroup.providerId,
        composerModelGroups: [modelGroup], composerFastMode: false, getAttachmentScope: () => 'chat', sendMessage
      }))
      plain.handleSend()
      await vi.waitFor(() => expect(sendMessage).toHaveBeenCalledWith(
        'ship it',
        'agent',
        expect.not.objectContaining({ serviceTier: expect.any(String) })
      ))
    } finally {
      useChatStore.getState().setComposerSpeedTier('standard')
    }
  })

  it('snapshots the priority service tier for an eligible Codex Write send', async () => {
    const sendMessage = vi.fn(async () => true)
    const modelGroup: ModelProviderModelGroup = {
      providerId: 'codex-2',
      presetSource: 'codex',
      label: 'ChatGPT subscription 2',
      modelIds: ['gpt-5.4'],
      modelProfiles: {
        'gpt-5.4': {
          inputModalities: ['text'],
          outputModalities: ['text'],
          supportsToolCalling: true,
          messageParts: ['text'],
          serviceTiers: ['priority']
        }
      }
    }
    // Work runs on the composer's (Code's) selection, not a Work-only model.
    const controller = useWorkbenchComposerSubmitController(controllerParams({
      input: 'polish it',
      composerModel: 'gpt-5.4',
      composerProviderId: 'codex-2',
      composerModelGroups: [modelGroup],
      composerFastMode: true,
      sendMessage
    }))

    controller.sendWritePrompt('polish it')

    await vi.waitFor(() => expect(sendMessage).toHaveBeenCalledWith(
      expect.any(String),
      'agent',
      expect.objectContaining({ serviceTier: 'priority', agentSurface: 'write', useComposerAgent: true })
    ))
    const overrides = (sendMessage.mock.calls[0] as unknown[])[2] as Record<string, unknown>
    expect(overrides).not.toHaveProperty('model')
    expect(overrides).not.toHaveProperty('providerId')
  })
})
