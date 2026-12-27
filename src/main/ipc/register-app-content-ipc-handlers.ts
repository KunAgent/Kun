import {
  ipcMain,
  shell,
  type IpcMainInvokeEvent
} from 'electron'
import {
  mkdir,
  readFile
} from 'node:fs/promises'
import {
  createHash
} from 'node:crypto'
import {
  isAbsolute,
  relative,
  resolve,
  sep
} from 'node:path'
import {
  z
} from 'zod'
import type {
  GuiUpdateDownloadResult,
  GuiUpdateInfo,
  GuiUpdateInstallResult
} from '../../shared/gui-update'
import type { ReleaseNotice } from '../../shared/release-notice'
import { modelEditRequestSchema } from '../../shared/design-model-assistant'
import { planDesignModelEdits } from '../services/design-model-assistant'
import {
  appBadgeCountSchema,
  computerUsePermissionKindSchema,
  conversationExportBatchPayloadSchema,
  conversationExportPayloadSchema,
  desktopCommandSchema,
  guiUpdateChannelSchema,
  logErrorPayloadSchema,
  notificationPayloadSchema,
  projectDesignMdLintPayloadSchema,
  shellOpenExternalUrlSchema,
  localSanottsReadinessPayloadSchema,
  localSanottsRuntimeDownloadPayloadSchema,
  localSanottsSpeakCancelPayloadSchema,
  localSanottsSpeakPayloadSchema,
  localSanottsTrackExportPayloadSchema,
  localSanottsTrackFinalizePayloadSchema,
  localSanottsTrackKeySchema,
  localSanottsVoiceDownloadPayloadSchema,
  localSanottsVoiceIdPayloadSchema,
  localWhisperDownloadPayloadSchema,
  localWhisperModelIdPayloadSchema,
  localWhisperSourceStatusPayloadSchema,
  speechTranscribePayloadSchema,
  writeExportPayloadSchema,
  memoryMarkdownExportPayloadSchema,
  designExportPayloadSchema,
  writeRichClipboardPayloadSchema,
  writeDocumentSha256PayloadSchema,
  writeInfographicPayloadSchema,
  writeAiPropertiesPayloadSchema,
  writeInlineCompletionPayloadSchema,
  writePrototypeFilePayloadSchema,
  writeRetrievalPayloadSchema
} from './app-ipc-schemas'
import {
  openPathWithShell
} from '../services/workspace-service'
import {
  clearWriteInlineCompletionDebugEntries,
  listWriteInlineCompletionDebugEntries,
  requestWriteInlineCompletion
} from '../services/write-inline-completion-service'
import {
  requestWriteAiProperties
} from '../services/write-ai-properties-service'
import {
  retrieveWriteContext
} from '../services/write-retrieval-service'
import {
  requestWriteInfographic
} from '../services/write-infographic-service'
import {
  authorizePrototypePath
} from '../services/prototype-embed-registry'
import {
  requestSpeechTranscription
} from '../services/speech-to-text-service'
import {
  cancelLocalWhisperModel,
  deleteLocalWhisperModel,
  checkLocalWhisperDownloadSources,
  downloadLocalWhisperModel,
  getLocalWhisperModelStatus,
  setLocalWhisperProgressEmitter
} from '../services/local-whisper-service'
import {
  cancelLocalSanottsRuntime,
  checkLocalSanottsDownloadSources,
  deleteLocalSanottsRuntime,
  downloadLocalSanottsRuntime,
  downloadLocalSanottsVoice,
  getLocalSanottsReadiness,
  getLocalSanottsRuntimeStatus,
  getLocalSanottsVoiceStatus,
  listDownloadedLocalSanottsVoices,
  setLocalSanottsProgressEmitter
} from '../services/local-sanotts-download-service'
import {
  cancelLocalSanottsSpeech,
  resetLocalSanottsSession,
  clearLocalSanottsCapture,
  synthesizeLocalSanottsSpeech
} from '../services/local-sanotts-synthesis-service'
import {
  clearLocalSanottsTracks,
  discardLocalSanottsTrackCapture,
  exportLocalSanottsTrack,
  finalizeLocalSanottsTrack,
  listLocalSanottsTrackKeys,
  localSanottsTrackUsage,
  readLocalSanottsTrackPcm
} from '../services/local-sanotts-track-store'
import {
  getComputerUsePermissions,
  requestComputerUsePermission
} from '../services/computer-use-permissions'
import { isRemoteClientSender } from '../remote/remote-sender'
// Export renderers pull in html-to-docx, react-dom/server, KaTeX and the
// markdown stack (hundreds of modules); load them on the first export only.
const loadWriteExportService = () => import('../services/write-export-service')
const loadConversationExportService = () => import('../services/conversation-export-service')
import {
  exportMemoryMarkdown
} from '../services/memory-export-service'
import type { RegisterAppIpcHandlersOptions } from './app-ipc-handler-options'
import { applyAppBadge, registerUserAttentionIpc } from '../user-attention'
import {
  assertTrustedWorkbenchSender,
  parseIpcPayload,
  runDesktopCommand,
  isMiniWindowMode,
  trustedPetOverlaySenderIsActive,
  trustedWorkbenchSenderIsCurrent
} from './app-ipc-handler-utils'

function resolveWriteDocumentPath(workspaceRoot: string, filePath: string): string | null {
  if (!isAbsolute(workspaceRoot)) return null
  const root = resolve(workspaceRoot)
  const candidate = isAbsolute(filePath) ? resolve(filePath) : resolve(root, filePath)
  const rel = relative(root, candidate)
  if (rel === '' || rel === '..' || rel.startsWith(`..${sep}`) || isAbsolute(rel)) return null
  return candidate
}

export function registerAppContentIpcHandlers(options: RegisterAppIpcHandlersOptions): void {
  const {
    store,
    getMainWindow,
    showTurnCompleteNotification,
    getAppVersion,
    readGuiUpdateState,
    loadGuiUpdaterModule,
    resolveLogDirectory,
    logError
  } = options
  const withRegistryCredentials = options.withRegistryCredentials ?? (async (settings) => settings)
  const handleTrusted = <TArgs extends unknown[], TResult>(
    channel: string,
    listener: (event: IpcMainInvokeEvent, ...args: TArgs) => Promise<TResult> | TResult
  ): void => {
    ipcMain.handle(channel, async (event, ...args) => {
      assertTrustedWorkbenchSender(event, getMainWindow)
      return listener(event, ...(args as TArgs))
    })
  }
  setLocalWhisperProgressEmitter((payload) => {
    getMainWindow()?.webContents.send('speech:local-whisper:progress', payload)
  })
  setLocalSanottsProgressEmitter((payload) => {
    getMainWindow()?.webContents.send('speak:sanotts:progress', payload)
  })
  handleTrusted('write:export', async (_, payload: unknown) =>
    (await loadWriteExportService()).exportWriteDocument(
      parseIpcPayload('write:export', writeExportPayloadSchema, payload),
      { parentWindow: getMainWindow() }
    )
  )
  handleTrusted('conversation:export', async (_, payload: unknown) =>
    (await loadConversationExportService()).exportConversation(
      parseIpcPayload('conversation:export', conversationExportPayloadSchema, payload),
      { parentWindow: getMainWindow() }
    )
  )
  handleTrusted('conversation:export-batch', async (_, payload: unknown) =>
    (await loadConversationExportService()).exportConversationBatch(
      parseIpcPayload('conversation:export-batch', conversationExportBatchPayloadSchema, payload),
      { parentWindow: getMainWindow() }
    )
  )
  handleTrusted('memory:export-markdown', async (_, payload: unknown) =>
    exportMemoryMarkdown(
      parseIpcPayload('memory:export-markdown', memoryMarkdownExportPayloadSchema, payload),
      { parentWindow: getMainWindow() }
    )
  )
  handleTrusted('design:export-prototype', async (event, payload: unknown) =>
    (await loadWriteExportService()).exportDesignPrototype(
      parseIpcPayload('design:export-prototype', designExportPayloadSchema, payload),
      { parentWindow: getMainWindow(), allowLocalModels: !isRemoteClientSender(event.sender) }
    )
  )
  handleTrusted('design:plan-model-edits', async (event, payload: unknown) => {
    if (isRemoteClientSender(event.sender)) throw new Error('Design models require a local window.')
    const request = parseIpcPayload('design:plan-model-edits', modelEditRequestSchema, payload)
    const settings = await store.load()
    if (!trustedWorkbenchSenderIsCurrent(event, getMainWindow())) throw new Error('Design model window closed.')
    return planDesignModelEdits(settings, request)
  })
  handleTrusted('design:lint-project-design-md', async (_, payload: unknown) => {
    const request = parseIpcPayload('design:lint-project-design-md', projectDesignMdLintPayloadSchema, payload)
    return (await import('../services/project-design-md-lint')).lintProjectDesignMd(request.content)
  })
  handleTrusted('write:copy-rich-text', async (_, payload: unknown) =>
    (await loadWriteExportService()).copyWriteDocumentAsRichText(
      parseIpcPayload('write:copy-rich-text', writeRichClipboardPayloadSchema, payload)
    )
  )
  handleTrusted('write:inline-completion', async (_, payload: unknown) =>
    requestWriteInlineCompletion(
      await withRegistryCredentials(await store.load()),
      parseIpcPayload('write:inline-completion', writeInlineCompletionPayloadSchema, payload)
    )
  )
  handleTrusted('write:ai-properties', async (_, payload: unknown) =>
    requestWriteAiProperties(
      await withRegistryCredentials(await store.load()),
      parseIpcPayload('write:ai-properties', writeAiPropertiesPayloadSchema, payload)
    )
  )
  handleTrusted('write:retrieve-context', async (_, payload: unknown) => {
    try {
      const context = await retrieveWriteContext(
        parseIpcPayload('write:retrieve-context', writeRetrievalPayloadSchema, payload)
      )
      return { ok: true as const, context }
    } catch (error) {
      return {
        ok: false as const,
        message: error instanceof Error ? error.message : String(error)
      }
    }
  })
  handleTrusted('write:read-document-sha256', async (_, payload: unknown) => {
    try {
      const request = parseIpcPayload(
        'write:read-document-sha256',
        writeDocumentSha256PayloadSchema,
        payload
      )
      const absolutePath = resolveWriteDocumentPath(request.workspaceRoot, request.filePath)
      if (!absolutePath) {
        return { ok: false as const, message: 'write document path escapes the workspace' }
      }
      const bytes = await readFile(absolutePath)
      return { ok: true as const, sha256: createHash('sha256').update(bytes).digest('hex') }
    } catch (error) {
      return {
        ok: false as const,
        message: error instanceof Error ? error.message : String(error)
      }
    }
  })
  handleTrusted('write:generate-infographic', async (_, payload: unknown) =>
    requestWriteInfographic(
      await withRegistryCredentials(await store.load()),
      parseIpcPayload('write:generate-infographic', writeInfographicPayloadSchema, payload)
    )
  )
  handleTrusted('write:authorize-prototype', async (_, payload: unknown) => {
    const request = parseIpcPayload('write:authorize-prototype', writePrototypeFilePayloadSchema, payload)
    return authorizePrototypePath(request.path, request.workspaceRoot)
  })
  handleTrusted('write:open-prototype', async (_, payload: unknown) => {
    const request = parseIpcPayload('write:open-prototype', writePrototypeFilePayloadSchema, payload)
    const authorized = await authorizePrototypePath(request.path, request.workspaceRoot)
    if (!authorized.ok) return authorized
    return openPathWithShell(authorized.absolutePath)
  })
  ipcMain.handle('speech:transcribe', async (event, payload: unknown) => {
    const fromWorkbench = trustedWorkbenchSenderIsCurrent(event, getMainWindow())
    const fromPetOverlay = !fromWorkbench && trustedPetOverlaySenderIsActive(event)
    if (!fromWorkbench && !fromPetOverlay) {
      throw new Error('IPC sender is not the trusted workbench frame.')
    }
    const request = parseIpcPayload('speech:transcribe', speechTranscribePayloadSchema, payload)
    if (fromPetOverlay) {
      const { speechToText: _ignored, ...overlayRequest } = request
      void _ignored
      return requestSpeechTranscription(
        await withRegistryCredentials(await store.load()),
        overlayRequest
      )
    }
    return requestSpeechTranscription(
      await withRegistryCredentials(await store.load()),
      request
    )
  })
  handleTrusted('speech:local-whisper:status', async (_, modelId: unknown) =>
    getLocalWhisperModelStatus(parseIpcPayload('speech:local-whisper:status', localWhisperModelIdPayloadSchema, modelId))
  )
  handleTrusted('speech:local-whisper:download', async (_, modelId: unknown) =>
    {
      const payload = parseIpcPayload('speech:local-whisper:download', localWhisperDownloadPayloadSchema, modelId)
      return downloadLocalWhisperModel(payload.modelId, payload.sourceId)
    }
  )
  handleTrusted('speech:local-whisper:cancel', async (_, modelId: unknown) =>
    cancelLocalWhisperModel(parseIpcPayload('speech:local-whisper:cancel', localWhisperModelIdPayloadSchema, modelId))
  )
  handleTrusted('speech:local-whisper:sources', async (_, payload: unknown) =>
    {
      const request = parseIpcPayload('speech:local-whisper:sources', localWhisperSourceStatusPayloadSchema, payload)
      return checkLocalWhisperDownloadSources(request.modelId)
    }
  )
  handleTrusted('speech:local-whisper:delete', async (_, modelId: unknown) =>
    deleteLocalWhisperModel(parseIpcPayload('speech:local-whisper:delete', localWhisperModelIdPayloadSchema, modelId))
  )
  handleTrusted('speak:sanotts:runtime-status', async () => getLocalSanottsRuntimeStatus())
  /**
   * Liveness probe with no I/O: a slow reply means the Main event loop itself is
   * blocked. Speech synthesis used to do exactly that, so the development smoke
   * watches this channel while an answer is spoken.
   */
  handleTrusted('speak:sanotts:ping', () => Date.now())
  handleTrusted('speak:sanotts:runtime-download', async (event, payload: unknown) => {
    watchSpeechSender(event)
    const request = parseIpcPayload('speak:sanotts:runtime-download', localSanottsRuntimeDownloadPayloadSchema, payload)
    return downloadLocalSanottsRuntime(request?.sourceId, request?.ownerId)
  })
  handleTrusted('speak:sanotts:runtime-cancel', async () => cancelLocalSanottsRuntime())
  handleTrusted('speak:sanotts:runtime-delete', async () => {
    const result = await deleteLocalSanottsRuntime()
    await resetLocalSanottsSession()
    return result
  })
  handleTrusted('speak:sanotts:sources', async () => checkLocalSanottsDownloadSources())
  handleTrusted('speak:sanotts:voice-status', async (_, voiceId: unknown) =>
    getLocalSanottsVoiceStatus(parseIpcPayload('speak:sanotts:voice-status', localSanottsVoiceIdPayloadSchema, voiceId))
  )
  handleTrusted('speak:sanotts:voices', async () => listDownloadedLocalSanottsVoices())
  handleTrusted('speak:sanotts:voice-download', async (event, payload: unknown) => {
    watchSpeechSender(event)
    const request = parseIpcPayload('speak:sanotts:voice-download', localSanottsVoiceDownloadPayloadSchema, payload)
    return downloadLocalSanottsVoice(request?.voiceId, request?.sourceId, request?.ownerId)
  })
  handleTrusted('speak:sanotts:readiness', async (_, payload: unknown) => {
    const request = parseIpcPayload('speak:sanotts:readiness', localSanottsReadinessPayloadSchema, payload)
    return getLocalSanottsReadiness(request?.voiceId)
  })
  const watchedSpeechSenders = new WeakSet<Electron.WebContents>()
  const watchSpeechSender = (event: Electron.IpcMainInvokeEvent): void => {
    if (!watchedSpeechSenders.has(event.sender)) {
      watchedSpeechSenders.add(event.sender)
      const cleanup = (): void => { void resetLocalSanottsSession() }
      event.sender.on('destroyed', cleanup)
      event.sender.on('render-process-gone', cleanup)
      event.sender.on('did-start-navigation', (_event, _url, isInPlace, isMainFrame) => {
        if (isMainFrame && !isInPlace) cleanup()
      })
    }
  }
  handleTrusted('speak:sanotts:synthesize', async (event, payload: unknown) => {
    watchSpeechSender(event)
    return synthesizeLocalSanottsSpeech(parseIpcPayload('speak:sanotts:synthesize', localSanottsSpeakPayloadSchema, payload))
  })
  handleTrusted('speak:sanotts:synthesize-cancel', async (_, requestId: unknown) => {
    cancelLocalSanottsSpeech(
      parseIpcPayload('speak:sanotts:synthesize-cancel', localSanottsSpeakCancelPayloadSchema, requestId)
    )
    return true
  })
  handleTrusted('speak:sanotts:track:keys', async () => listLocalSanottsTrackKeys())
  handleTrusted('speak:sanotts:track:usage', async () => localSanottsTrackUsage())
  handleTrusted('speak:sanotts:track:finalize', async (_, payload: unknown) => {
    const request = parseIpcPayload(
      'speak:sanotts:track:finalize',
      localSanottsTrackFinalizePayloadSchema,
      payload
    )
    const info = await finalizeLocalSanottsTrack(request.requestId, request.key)
    clearLocalSanottsCapture(request.requestId)
    return info
  })
  handleTrusted('speak:sanotts:track:discard', async (_, requestId: unknown) => {
    const id = parseIpcPayload(
      'speak:sanotts:track:discard',
      localSanottsSpeakCancelPayloadSchema,
      requestId
    )
    discardLocalSanottsTrackCapture(id)
    clearLocalSanottsCapture(id)
    return true
  })
  handleTrusted('speak:sanotts:track:read', async (_, key: unknown) =>
    readLocalSanottsTrackPcm(parseIpcPayload('speak:sanotts:track:read', localSanottsTrackKeySchema, key))
  )
  handleTrusted('speak:sanotts:track:export', async (_, payload: unknown) => {
    return exportLocalSanottsTrack(
      parseIpcPayload('speak:sanotts:track:export', localSanottsTrackExportPayloadSchema, payload),
      { parentWindow: getMainWindow() }
    )
  })
  handleTrusted('speak:sanotts:track:clear', async () => {
    return clearLocalSanottsTracks()
  })
  handleTrusted('write:inline-completion-debug:list', async () => listWriteInlineCompletionDebugEntries())
  handleTrusted('write:inline-completion-debug:clear', async () => {
    clearWriteInlineCompletionDebugEntries()
    return true
  })
  handleTrusted('window:mini-mode:get', () => {
    return isMiniWindowMode(getMainWindow())
  })
  handleTrusted('desktop:command', async (event, command: unknown) => {
    runDesktopCommand(
      parseIpcPayload('desktop:command', desktopCommandSchema, command),
      event.sender,
      getMainWindow
    )
  })
  handleTrusted('shell:open-external', async (_, url: unknown) => {
    const validatedUrl = parseIpcPayload('shell:open-external', shellOpenExternalUrlSchema, url)
    await shell.openExternal(validatedUrl)
  })
  handleTrusted('computer-use:permissions', async () => getComputerUsePermissions())
  handleTrusted('computer-use:request-permission', async (_, kind: unknown) => {
    const parsed = parseIpcPayload(
      'computer-use:request-permission',
      computerUsePermissionKindSchema,
      kind
    )
    return requestComputerUsePermission(parsed)
  })
  handleTrusted('app:badge-count', async (_, count: unknown) => {
    const badgeCount = parseIpcPayload('app:badge-count', appBadgeCountSchema, count)
    return { applied: applyAppBadge(badgeCount) }
  })
  registerUserAttentionIpc(getMainWindow)
  handleTrusted('notification:turn-complete', async (_, payload: unknown) =>
    showTurnCompleteNotification(
      parseIpcPayload('notification:turn-complete', notificationPayloadSchema, payload)
    )
  )
  handleTrusted('app:version', async () => getAppVersion())
  handleTrusted('gui:update-state', async () => readGuiUpdateState())
  handleTrusted('gui:update-check', async (_, channel: unknown): Promise<GuiUpdateInfo> => {
    const module = await loadGuiUpdaterModule()
    return module.checkGuiUpdate(
      parseIpcPayload(
        'gui:update-check',
        z.object({ channel: guiUpdateChannelSchema }).strict(),
        { channel }
      ).channel
    )
  })
  handleTrusted('gui:update-download', async (_, channel: unknown): Promise<GuiUpdateDownloadResult> => {
    const module = await loadGuiUpdaterModule()
    return module.downloadGuiUpdate(
      parseIpcPayload(
        'gui:update-download',
        z.object({ channel: guiUpdateChannelSchema }).strict(),
        { channel }
      ).channel
    )
  })
  handleTrusted('gui:update-install', async (): Promise<GuiUpdateInstallResult> => {
    const module = await loadGuiUpdaterModule()
    return module.installGuiUpdate()
  })
  handleTrusted('gui:release-notice', async (_, request: unknown): Promise<ReleaseNotice | null> => {
    const parsed = parseIpcPayload(
      'gui:release-notice',
      z.object({ current: z.boolean().optional() }).strict().optional(),
      request ?? undefined
    )
    const { readReleaseNotice } = await import('../gui-updater-release-notes')
    return readReleaseNotice(parsed ?? {})
  })
  handleTrusted('gui:release-notice-ack', async (_, version: unknown): Promise<void> => {
    const parsed = parseIpcPayload('gui:release-notice-ack', z.string().trim().min(1).max(64), version)
    const { acknowledgeReleaseNotice } = await import('../gui-updater-release-notes')
    await acknowledgeReleaseNotice(parsed)
  })

  handleTrusted('log:error', async (_, payload: unknown) => {
    const request = parseIpcPayload('log:error', logErrorPayloadSchema, payload)
    logError(request.category, request.message, request.detail)
  })
  handleTrusted('log:get-path', async () => resolveLogDirectory())
  handleTrusted('log:open-dir', async () => {
    const dir = resolveLogDirectory()
    try {
      await mkdir(dir, { recursive: true })
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      return { ok: false, message }
    }
    const error = await shell.openPath(dir)
    if (error) return { ok: false, message: error }
    return { ok: true }
  })
}
