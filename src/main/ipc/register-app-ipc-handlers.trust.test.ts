import { EventEmitter } from 'node:events'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  cleanupAppIpcHandlerTestState,
  handlers,
  registerOptions,
  resetAppIpcHandlerTestState,
  settings,
  trustedWorkbenchFixture
} from './register-app-ipc-handlers.test-support'
import { registerPetOverlayWindow } from '../renderer-trust-policy'
import { registerAppContentIpcHandlers } from './register-app-content-ipc-handlers'
import { registerAppGitCommitIpcHandlers } from './register-app-git-commit-ipc-handlers'
import { registerAppGitTurnUndoIpcHandlers } from './register-app-git-turn-undo-ipc-handlers'
import { registerAppMarketIpcHandlers } from './register-app-market-ipc-handlers'
import { registerAppWorkspaceIpcHandlers } from './register-app-workspace-ipc-handlers'
import { registerAppSettingsIpcHandlers } from './register-app-settings-ipc-handlers'

const speechMocks = vi.hoisted(() => ({
  requestSpeechTranscription: vi.fn(async (..._args: unknown[]) => ({ ok: true as const, text: 'hello' }))
}))

vi.mock('../main-window', () => ({
  trustedWorkbenchRendererUrl: () => 'http://127.0.0.1:5173/index.html'
}))

vi.mock('../services/speech-to-text-service', () => ({
  requestSpeechTranscription: speechMocks.requestSpeechTranscription
}))

describe('IPC sender trust for pet overlay speech and P0-9 handler groups', () => {
  beforeEach(() => {
    resetAppIpcHandlerTestState()
    speechMocks.requestSpeechTranscription.mockClear()
  })

  afterEach(cleanupAppIpcHandlerTestState)

  it('allows verified pet-overlay top frame on speech:transcribe without exposing workbench IPC', async () => {
    const wb = trustedWorkbenchFixture()
    const opts = registerOptions({ getMainWindow: wb.getMainWindow })
    registerAppContentIpcHandlers(opts)
    registerAppSettingsIpcHandlers(opts)
    registerAppWorkspaceIpcHandlers(opts)

    const overlayFrame = {
      processId: 30,
      routingId: 40,
      detached: false,
      url: 'http://127.0.0.1:5173/pet-overlay.html'
    }
    const overlayWindow = Object.assign(new EventEmitter(), {
      isDestroyed: () => false,
      webContents: { id: 88, mainFrame: overlayFrame }
    })
    const unregister = registerPetOverlayWindow(overlayWindow as never)
    const overlayEvent = { sender: overlayWindow.webContents, senderFrame: overlayFrame }
    const speechToTextOverride = {
      ...settings().agents.kun.speechToText,
      enabled: true
    }
    const payload = {
      audioBase64: 'AAAA',
      mimeType: 'audio/webm',
      durationMs: 500,
      speechToText: speechToTextOverride
    }

    try {
      await expect(handlers.get('speech:transcribe')!(overlayEvent, payload))
        .resolves.toEqual({ ok: true, text: 'hello' })
      expect(speechMocks.requestSpeechTranscription).toHaveBeenCalledTimes(1)
      expect(speechMocks.requestSpeechTranscription.mock.calls[0]?.[1]).toEqual({
        audioBase64: 'AAAA',
        mimeType: 'audio/webm',
        durationMs: 500
      })

      // Subframe inside pet-overlay or wrong URL must be rejected.
      await expect(handlers.get('speech:transcribe')!(
        { sender: overlayWindow.webContents, senderFrame: { ...overlayFrame, routingId: 41 } },
        payload
      )).rejects.toThrow(/trusted workbench frame/)
      await expect(handlers.get('speech:transcribe')!(
        { sender: overlayWindow.webContents, senderFrame: { ...overlayFrame, url: 'https://evil.example/pet-overlay.html' } },
        payload
      )).rejects.toThrow(/trusted workbench frame/)

      // Pet overlay must NOT gain access to general workbench IPC.
      await expect(handlers.get('settings:get')!(overlayEvent)).rejects.toThrow(/trusted workbench frame/)
      await expect(handlers.get('workspace:directory-exists')!(overlayEvent, '/tmp')).rejects.toThrow(/trusted workbench frame/)

      // Trusted workbench main frame still works and keeps optional speechToText override.
      await expect(handlers.get('speech:transcribe')!(wb.trustedEvent, payload))
        .resolves.toEqual({ ok: true, text: 'hello' })
      expect(speechMocks.requestSpeechTranscription.mock.calls[1]?.[1]).toMatchObject({
        speechToText: { enabled: true }
      })

      // Closing the overlay window revokes its speech:transcribe access.
      overlayWindow.emit('closed')
      await expect(handlers.get('speech:transcribe')!(overlayEvent, payload))
        .rejects.toThrow(/trusted workbench frame/)
    } finally {
      unregister()
    }
  })

  it('rejects untrusted senders before payload validation across git-commit, git-turn-undo, market, and workspace IPC', async () => {
    const wb = trustedWorkbenchFixture()
    const opts = registerOptions({ getMainWindow: wb.getMainWindow })
    registerAppGitCommitIpcHandlers(opts)
    registerAppGitTurnUndoIpcHandlers(opts)
    registerAppMarketIpcHandlers({
      getMainWindow: wb.getMainWindow,
      service: { listSources: () => [], getCatalog: vi.fn() } as never
    })
    registerAppWorkspaceIpcHandlers(opts)

    const channels = [
      'git:writing-version', 'git:working-state',
      'git:branch-comparison',
      'git:file-diff',
      'git:stage',
      'git:unstage',
      'git:discard',
      'git:commit',
      'git:push',
      'git:commit-message',
      'git:turn-undo:preflight',
      'git:turn-undo:undo',
      'git:turn-undo:reapply',
      'git:turn-undo:status',
      'market:list-sources',
      'market:get-catalog',
      'market:install-skill',
      'market:plan-mcp-install',
      'workspace:pick-directory',
      'workspace:directory-exists',
      'workspace:creation-times',
      'file:pick-local-files',
      'conversation:create-workspace',
      'skill:save-file',
      'skill:install-curated',
      'skill:import-github',
      'skill:list',
      'skill:list-roots',
      'skill:open-root'
    ] as const

    for (const channel of channels) {
      const handler = handlers.get(channel)
      expect(handler, channel).toBeTypeOf('function')
      await expect(handler!(wb.untrustedEvent, null), channel).rejects.toThrow(/trusted workbench frame/)
    }

    await expect(handlers.get('market:list-sources')!(wb.trustedEvent)).resolves.toEqual([])
  })
})
