import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ChatBlock } from '../agent/types'
import type { ChatState } from './chat-store-types'
import { clearDesignChatHistoryMutationsForTests } from '../design/design-chat-transcript'

const registryMock = vi.hoisted(() => ({
  getProvider: vi.fn()
}))

vi.mock('../agent/registry', () => ({
  getProvider: registryMock.getProvider
}))

import {
  createMaintenanceHarness,
  maintenanceDeferred as deferred
} from './chat-store-maintenance-test-support'

const buildHarness = (options?: Parameters<typeof createMaintenanceHarness>[1]) =>
  createMaintenanceHarness(registryMock.getProvider, options)

afterEach(() => {
  clearDesignChatHistoryMutationsForTests()
  vi.unstubAllGlobals()
})
describe('chat-store-maintenance-actions rewind and resend', () => {
  beforeEach(() => {
    registryMock.getProvider.mockReset()
  })

  it('rebuilds canvas context and preserves tool routing for edited architecture prompts', async () => {
    const prepareCodeCanvasResend = vi.fn(async () => ({
      text: 'architecture prompt with live canvas snapshot',
      displayText: '\u7ed9\u6211\u8bbe\u8ba1\u4e00\u4e2a\u5f53\u524d\u76ee\u5f55\u7684\u67b6\u6784\u56fe',
      guiDesignCanvas: true as const
    }))
    const requestCodeCanvasPanelOpen = vi.fn()
    const { actions, provider, sendMessage, state } = buildHarness({
      maintenanceDependencies: {
        prepareCodeCanvasResend,
        requestCodeCanvasPanelOpen
      }
    })
    Object.assign(state, {
      route: 'chat',
      busy: false,
      blocks: [
        {
          kind: 'user',
          id: 'user_1',
          text: 'old prompt',
          meta: { turnId: 'turn_1', guiDesignCanvas: true }
        },
        { kind: 'assistant', id: 'assistant_1', text: 'old answer' }
      ],
      queuedMessages: [],
      turnStartedAtByUserId: {},
      turnDurationByUserId: {},
      turnReasoningFirstAtByUserId: {},
      turnReasoningLastAtByUserId: {}
    })

    await actions.rewindAndResend(
      'user_1',
      '  \u7ed9\u6211\u8bbe\u8ba1\u4e00\u4e2a\u5f53\u524d\u76ee\u5f55\u7684\u67b6\u6784\u56fe  '
    )

    expect(prepareCodeCanvasResend).toHaveBeenCalledWith({
      route: 'chat',
      text: '\u7ed9\u6211\u8bbe\u8ba1\u4e00\u4e2a\u5f53\u524d\u76ee\u5f55\u7684\u67b6\u6784\u56fe',
      previousCanvasTurn: true,
      fallbackWorkspaceRoot: '/workspace/deepseek-gui',
      threadWorkspaceRoot: '/workspace/deepseek-gui',
      threadId: 'thr_existing'
    })
    expect(provider.rewindThread).toHaveBeenCalledWith('thr_existing', 'turn_1')
    expect(requestCodeCanvasPanelOpen).toHaveBeenCalledTimes(1)
    expect(sendMessage).toHaveBeenCalledWith(
      'architecture prompt with live canvas snapshot',
      'agent',
      {
        displayText: '\u7ed9\u6211\u8bbe\u8ba1\u4e00\u4e2a\u5f53\u524d\u76ee\u5f55\u7684\u67b6\u6784\u56fe',
        guiDesignCanvas: true,
        expectedThreadId: 'thr_existing'
      }
    )
  })

  it('keeps non-canvas edited prompts on the existing resend path', async () => {
    const prepareCodeCanvasResend = vi.fn(async () => null)
    const requestCodeCanvasPanelOpen = vi.fn()
    const { actions, provider, sendMessage, state } = buildHarness({
      maintenanceDependencies: {
        prepareCodeCanvasResend,
        requestCodeCanvasPanelOpen
      }
    })
    Object.assign(state, {
      route: 'chat',
      busy: false,
      blocks: [
        {
          kind: 'user',
          id: 'user_1',
          text: 'old prompt',
          meta: { turnId: 'turn_1' }
        },
        { kind: 'assistant', id: 'assistant_1', text: 'old answer' }
      ],
      queuedMessages: [],
      turnStartedAtByUserId: {},
      turnDurationByUserId: {},
      turnReasoningFirstAtByUserId: {},
      turnReasoningLastAtByUserId: {}
    })

    await actions.rewindAndResend('user_1', '  Refactor this module  ')

    expect(provider.rewindThread).toHaveBeenCalledWith('thr_existing', 'turn_1')
    expect(requestCodeCanvasPanelOpen).not.toHaveBeenCalled()
    expect(sendMessage).toHaveBeenCalledWith('Refactor this module', undefined, {
      expectedThreadId: 'thr_existing'
    })
  })

  it('preserves image attachments when editing and resending a user message', async () => {
    const prepareCodeCanvasResend = vi.fn(async () => null)
    const { actions, provider, sendMessage, state } = buildHarness({
      maintenanceDependencies: {
        prepareCodeCanvasResend
      }
    })
    const attachment = {
      id: 'att_image_1',
      kind: 'image' as const,
      name: 'reference.png',
      mimeType: 'image/png',
      width: 1280,
      height: 720,
      previewUrl: 'data:image/png;base64,AQID'
    }
    Object.assign(state, {
      route: 'chat',
      busy: false,
      blocks: [
        {
          kind: 'user',
          id: 'user_1',
          text: 'old image prompt',
          meta: {
            turnId: 'turn_1',
            attachmentIds: ['att_image_1'],
            attachments: [attachment]
          }
        },
        { kind: 'assistant', id: 'assistant_1', text: 'old answer' }
      ],
      queuedMessages: [],
      turnStartedAtByUserId: {},
      turnDurationByUserId: {},
      turnReasoningFirstAtByUserId: {},
      turnReasoningLastAtByUserId: {}
    })

    await actions.rewindAndResend('user_1', '  Redesign this reference  ')

    expect(provider.rewindThread).toHaveBeenCalledWith('thr_existing', 'turn_1')
    expect(sendMessage).toHaveBeenCalledWith('Redesign this reference', undefined, {
      expectedThreadId: 'thr_existing',
      attachmentIds: ['att_image_1'],
      attachments: [attachment]
    })
  })

  it('preserves ID-only historical image attachments when resending', async () => {
    const prepareCodeCanvasResend = vi.fn(async () => null)
    const { actions, sendMessage, state } = buildHarness({
      maintenanceDependencies: {
        prepareCodeCanvasResend
      }
    })
    Object.assign(state, {
      route: 'chat',
      busy: false,
      blocks: [
        {
          kind: 'user',
          id: 'user_1',
          text: 'old image prompt',
          meta: { turnId: 'turn_1', attachmentIds: ['att_image_1'] }
        }
      ],
      queuedMessages: [],
      turnStartedAtByUserId: {},
      turnDurationByUserId: {},
      turnReasoningFirstAtByUserId: {},
      turnReasoningLastAtByUserId: {}
    })

    await actions.rewindAndResend('user_1', 'Inspect this image again')

    expect(sendMessage).toHaveBeenCalledWith('Inspect this image again', undefined, {
      expectedThreadId: 'thr_existing',
      attachmentIds: ['att_image_1']
    })
  })

  it('preserves historical composer contexts when editing and resending', async () => {
    const prepareCodeCanvasResend = vi.fn(async () => null)
    const { actions, sendMessage, state } = buildHarness({
      maintenanceDependencies: { prepareCodeCanvasResend }
    })
    const composerContext = {
      schemaVersion: 1 as const,
      id: 'office-view-position',
      title: 'deck.pptx',
      summary: 'Current view · Slide 3 of 9',
      reference: {
        kind: 'office-view-position', schemaVersion: 1, sourceName: 'deck.pptx',
        sourceFormat: 'pptx', sourceSha256: 'a'.repeat(64),
        location: { kind: 'presentation', slide: 3, slideCount: 9 }
      },
      revision: 1,
      generation: 0,
      attachmentId: `workspace-view-context:${'b'.repeat(64)}`,
      provenance: { source: 'workspace-view' as const, workspaceId: 'c'.repeat(64) }
    }
    Object.assign(state, {
      route: 'write',
      busy: false,
      blocks: [{
        kind: 'user', id: 'user_1', text: 'old prompt',
        meta: { turnId: 'turn_1', composerContexts: [composerContext] }
      }],
      queuedMessages: [],
      turnStartedAtByUserId: {},
      turnDurationByUserId: {},
      turnReasoningFirstAtByUserId: {},
      turnReasoningLastAtByUserId: {}
    })

    await actions.rewindAndResend('user_1', 'Explain this slide again')

    expect(sendMessage).toHaveBeenCalledWith('Explain this slide again', undefined, {
      expectedThreadId: 'thr_existing',
      composerContexts: [composerContext]
    })
  })

  it('carries file mentions through an edited resend', async () => {
    const prepareCodeCanvasResend = vi.fn(async () => null)
    const original = { path: '/repo/src/a.ts', relativePath: 'src/a.ts', name: 'a.ts', kind: 'file' as const }
    const added = { path: '/repo/docs', relativePath: 'docs', name: 'docs', kind: 'directory' as const }
    const resend = async (options?: { fileReferences?: Array<typeof original | typeof added> }) => {
      const { actions, sendMessage, state } = buildHarness({ maintenanceDependencies: { prepareCodeCanvasResend } })
      Object.assign(state, {
        route: 'chat',
        busy: false,
        blocks: [{ kind: 'user', id: 'user_1', text: 'Check @src/a.ts', meta: { turnId: 'turn_1', fileReferences: [original] } }],
        queuedMessages: [],
        turnStartedAtByUserId: {},
        turnDurationByUserId: {},
        turnReasoningFirstAtByUserId: {},
        turnReasoningLastAtByUserId: {}
      })
      await actions.rewindAndResend('user_1', 'Check @src/a.ts and @docs/', options)
      return sendMessage
    }

    expect(await resend()).toHaveBeenCalledWith('Check @src/a.ts and @docs/', undefined, {
      expectedThreadId: 'thr_existing',
      fileReferences: [original]
    })
    expect(await resend({ fileReferences: [original, added] })).toHaveBeenCalledWith(
      'Check @src/a.ts and @docs/', undefined, { expectedThreadId: 'thr_existing', fileReferences: [original, added] }
    )
    expect(await resend({ fileReferences: [] })).toHaveBeenCalledWith('Check @src/a.ts and @docs/', undefined, {
      expectedThreadId: 'thr_existing'
    })
  })

  const AGENT_SHA = 'a'.repeat(64)
  const checkpointedBlocks = (): ChatBlock[] => [
    {
      kind: 'user',
      id: 'user_1',
      text: 'old prompt',
      meta: { turnId: 'turn_1', workspaceCheckpointId: 'gcp_1' }
    },
    {
      kind: 'tool',
      id: 'tool_1',
      turnId: 'turn_1',
      summary: 'edit',
      status: 'success',
      toolKind: 'file_change',
      filePath: 'src/app.ts',
      meta: { fileState: { path: '/workspace/deepseek-gui/src/app.ts', afterSha256: AGENT_SHA } }
    },
    { kind: 'assistant', id: 'assistant_1', text: 'old answer' }
  ]
  const resendState = (blocks: ChatBlock[]): Partial<ChatState> => ({
    route: 'chat',
    busy: false,
    blocks,
    queuedMessages: [],
    turnStartedAtByUserId: {},
    turnDurationByUserId: {},
    turnReasoningFirstAtByUserId: {},
    turnReasoningLastAtByUserId: {}
  } as Partial<ChatState>)
  const undone = { ok: true, undoId: 'tu_1', restored: ['src/app.ts'], deleted: [], preflight: {} }

  it('resets only the turn files against the thread workspace when asked to', async () => {
    const restoreGitCheckpoint = vi.fn()
    const undoTurnFiles = vi.fn(async () => undone)
    vi.stubGlobal('window', { kunGui: { restoreGitCheckpoint, undoTurnFiles } })
    const { actions, provider, sendMessage, state } = buildHarness({
      maintenanceDependencies: { prepareCodeCanvasResend: vi.fn(async () => null) }
    })
    Object.assign(state, resendState(checkpointedBlocks()), { workspaceRoot: '/workspace/kun-ui-extend' })

    await actions.rewindAndResend('user_1', '  Retry release review  ', { resetFiles: true })

    expect(undoTurnFiles).toHaveBeenCalledWith({
      checkpointId: 'gcp_1',
      expectedThreadId: 'thr_existing',
      expectedWorkspaceRoot: '/workspace/deepseek-gui',
      files: [{ path: '/workspace/deepseek-gui/src/app.ts', afterSha256: AGENT_SHA }],
      shellCommandsRan: false,
      scope: 'rewind'
    })
    expect(restoreGitCheckpoint).not.toHaveBeenCalled()
    expect(provider.rewindThread).toHaveBeenCalledWith('thr_existing', 'turn_1')
    expect(sendMessage).toHaveBeenCalledWith('Retry release review', undefined, {
      expectedThreadId: 'thr_existing'
    })
    expect(state.error).toBeNull()
  })

  it('leaves files alone when only the conversation is reset', async () => {
    const restoreGitCheckpoint = vi.fn()
    const undoTurnFiles = vi.fn(async () => undone)
    vi.stubGlobal('window', { kunGui: { restoreGitCheckpoint, undoTurnFiles } })
    const { actions, provider, sendMessage, state } = buildHarness({
      maintenanceDependencies: { prepareCodeCanvasResend: vi.fn(async () => null) }
    })
    Object.assign(state, resendState(checkpointedBlocks()))

    await actions.rewindAndResend('user_1', 'Conversation only')

    expect(undoTurnFiles).not.toHaveBeenCalled()
    expect(restoreGitCheckpoint).not.toHaveBeenCalled()
    expect(provider.rewindThread).toHaveBeenCalledOnce()
    expect(sendMessage).toHaveBeenCalledWith('Conversation only', undefined, {
      expectedThreadId: 'thr_existing'
    })
  })

  it('falls back to resetting the conversation when a file is unsafe', async () => {
    const undoTurnFiles = vi.fn(async () => ({
      ok: false,
      reason: 'unsafe',
      message: '1 file(s) cannot be restored safely; nothing was changed.',
      preflight: {}
    }))
    vi.stubGlobal('window', { kunGui: { undoTurnFiles } })
    const { actions, provider, sendMessage, state } = buildHarness({
      maintenanceDependencies: { prepareCodeCanvasResend: vi.fn(async () => null) }
    })
    Object.assign(state, resendState(checkpointedBlocks()))

    await actions.rewindAndResend('user_1', 'Edited prompt', { resetFiles: true })

    expect(provider.rewindThread).toHaveBeenCalledOnce()
    expect(sendMessage).toHaveBeenCalledWith('Edited prompt', undefined, {
      expectedThreadId: 'thr_existing'
    })
    expect(state.error).toBeTruthy()
  })

  it('coalesces repeated activation before the file reset completes', async () => {
    const reset = deferred<typeof undone>()
    const undoTurnFiles = vi.fn(() => reset.promise)
    vi.stubGlobal('window', { kunGui: { undoTurnFiles } })
    const prepareCodeCanvasResend = vi.fn(async () => null)
    const { actions, provider, sendMessage, state } = buildHarness({
      maintenanceDependencies: { prepareCodeCanvasResend }
    })
    Object.assign(state, resendState(checkpointedBlocks()))

    const first = actions.rewindAndResend('user_1', 'Edited once', { resetFiles: true })
    const duplicate = actions.rewindAndResend('user_1', 'Edited twice', { resetFiles: true })

    expect(undoTurnFiles).toHaveBeenCalledOnce()
    reset.resolve(undone)
    await Promise.all([first, duplicate])

    expect(prepareCodeCanvasResend).toHaveBeenCalledOnce()
    expect(provider.rewindThread).toHaveBeenCalledOnce()
    expect(provider.rewindThread).toHaveBeenCalledWith('thr_existing', 'turn_1')
    expect(sendMessage).toHaveBeenCalledOnce()
    expect(sendMessage).toHaveBeenCalledWith('Edited once', undefined, {
      expectedThreadId: 'thr_existing'
    })
  })

  it('releases the resend guard when the file reset fails', async () => {
    const undoTurnFiles = vi.fn()
      .mockResolvedValueOnce({ ok: false, reason: 'error', message: 'reset failed' })
      .mockResolvedValueOnce(undone)
    vi.stubGlobal('window', { kunGui: { undoTurnFiles } })
    const { actions, provider, sendMessage, state } = buildHarness({
      maintenanceDependencies: { prepareCodeCanvasResend: vi.fn(async () => null) }
    })
    Object.assign(state, resendState(checkpointedBlocks()))

    await actions.rewindAndResend('user_1', 'Edited prompt', { resetFiles: true })
    expect(provider.rewindThread).not.toHaveBeenCalled()
    expect(state.error).toBe('reset failed')

    await actions.rewindAndResend('user_1', 'Edited prompt', { resetFiles: true })
    expect(undoTurnFiles).toHaveBeenCalledTimes(2)
    expect(provider.rewindThread).toHaveBeenCalledOnce()
    expect(sendMessage).toHaveBeenCalledWith('Edited prompt', undefined, {
      expectedThreadId: 'thr_existing'
    })
  })

  it('recovers canonical turn state and releases the guard after rewind fails', async () => {
    const prepareCodeCanvasResend = vi.fn(async () => null)
    const {
      actions,
      provider,
      recoverActiveTurn,
      sendMessage,
      sseAbortRef,
      state
    } = buildHarness({ maintenanceDependencies: { prepareCodeCanvasResend } })
    const originalBlocks: ChatBlock[] = [
      { kind: 'user', id: 'user_1', text: 'old prompt', meta: { turnId: 'turn_1' } },
      { kind: 'assistant', id: 'assistant_1', text: 'old answer' }
    ]
    Object.assign(state, {
      route: 'chat',
      busy: false,
      blocks: originalBlocks,
      queuedMessages: [],
      turnStartedAtByUserId: {},
      turnDurationByUserId: {},
      turnReasoningFirstAtByUserId: {},
      turnReasoningLastAtByUserId: {}
    })
    const staleStream = new AbortController()
    const abortSpy = vi.spyOn(staleStream, 'abort')
    sseAbortRef.current = staleStream
    const recoveredStream = new AbortController()
    recoverActiveTurn.mockImplementationOnce(async () => {
      state.busy = true
      sseAbortRef.current = recoveredStream
      return true
    })
    provider.rewindThread.mockRejectedValueOnce(new Error(JSON.stringify({
      code: 'turn_in_progress',
      message: 'cannot rewind while a turn is active: thr_existing'
    })))

    await actions.rewindAndResend('user_1', 'Retry after recovery')

    expect(abortSpy).toHaveBeenCalledOnce()
    expect(recoverActiveTurn).toHaveBeenCalledOnce()
    expect(sseAbortRef.current).toBe(recoveredStream)
    expect(state.blocks).toEqual(originalBlocks)
    expect(sendMessage).not.toHaveBeenCalled()
    expect(state.error).toBeTruthy()
    expect(state.error).not.toContain('cannot rewind while a turn is active')

    state.busy = false
    await actions.rewindAndResend('user_1', 'Retry after recovery')

    expect(provider.rewindThread).toHaveBeenCalledTimes(2)
    expect(sendMessage).toHaveBeenCalledOnce()
    expect(sendMessage).toHaveBeenCalledWith('Retry after recovery', undefined, {
      expectedThreadId: 'thr_existing'
    })
  })

  it('aborts without touching thread B when activeThreadId changes during resetFilesForRewind, prepareCanvasResend, or rewindThread (H46b)', async () => {
    // 1. Switch during resetFilesForRewind
    const resetGate = deferred<typeof undone>()
    vi.stubGlobal('window', { kunGui: { undoTurnFiles: vi.fn(() => resetGate.promise) } })
    const h1 = buildHarness({ maintenanceDependencies: { prepareCodeCanvasResend: vi.fn(async () => null) } })
    Object.assign(h1.state, resendState(checkpointedBlocks()))
    const streamB1 = new AbortController()
    const p1 = h1.actions.rewindAndResend('user_1', 'Edited 1', { resetFiles: true })
    h1.state.activeThreadId = 'thr_other'
    h1.sseAbortRef.current = streamB1
    resetGate.resolve(undone)
    await p1
    expect(streamB1.signal.aborted).toBe(false)
    expect(h1.provider.rewindThread).not.toHaveBeenCalled()
    expect(h1.sendMessage).not.toHaveBeenCalled()

    // 2. Switch during prepareCanvasResend
    const canvasGate = deferred<null>()
    const openPanel = vi.fn()
    const h2 = buildHarness({
      maintenanceDependencies: {
        prepareCodeCanvasResend: vi.fn(() => canvasGate.promise),
        requestCodeCanvasPanelOpen: openPanel
      }
    })
    Object.assign(h2.state, resendState(checkpointedBlocks()))
    const streamB2 = new AbortController()
    const p2 = h2.actions.rewindAndResend('user_1', 'Edited 2')
    h2.state.activeThreadId = 'thr_other'
    h2.sseAbortRef.current = streamB2
    canvasGate.resolve(null)
    await p2
    expect(streamB2.signal.aborted).toBe(false)
    expect(openPanel).not.toHaveBeenCalled()
    expect(h2.provider.rewindThread).not.toHaveBeenCalled()
    expect(h2.sendMessage).not.toHaveBeenCalled()

    // 3. Switch during rewindThread
    const rewindGate = deferred<void>()
    const h3 = buildHarness({ maintenanceDependencies: { prepareCodeCanvasResend: vi.fn(async () => null) } })
    Object.assign(h3.state, resendState(checkpointedBlocks()))
    const threadBBlocks: ChatBlock[] = [{ kind: 'user', id: 'user_b', text: 'Thread B prompt' }]
    h3.provider.rewindThread.mockImplementationOnce(() => rewindGate.promise)
    const p3 = h3.actions.rewindAndResend('user_1', 'Edited 3')
    await vi.waitFor(() => expect(h3.provider.rewindThread).toHaveBeenCalledOnce())
    h3.state.activeThreadId = 'thr_other'
    h3.state.blocks = threadBBlocks
    rewindGate.resolve()
    await p3
    expect(h3.state.blocks).toBe(threadBBlocks)
    expect(h3.sendMessage).not.toHaveBeenCalled()
  })
})

