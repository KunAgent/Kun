import {
  app,
  BrowserWindow,
  dialog,
  ipcMain,
  shell,
  type IpcMainInvokeEvent,
  type WebContents
} from 'electron'
import {
  randomUUID
} from 'node:crypto'
import {
  lstat,
  realpath,
  stat
} from 'node:fs/promises'
import {
  designModelExportPayloadSchema,
  designModelImportFinishSchema,
  designModelPickPayloadSchema,
  designModelReadPayloadSchema,
  designModelStagePayloadSchema,
  blenderExportSchema,
  blenderPreviewSchema,
  blenderStatusSchema,
  scultaExportSchema,
  scultaPrintSchema,
  scultaPreviewSchema,
  localImagePreviewTargetPayloadSchema,
  localPdfTextTargetPayloadSchema,
  localOfficeDocumentTargetPayloadSchema,
  streamIdSchema,
  workspaceDirectoryCreatePayloadSchema,
  workspaceClipboardImageSavePayloadSchema,
  clipboardImageWritePayloadSchema,
  workspaceImageBytesSavePayloadSchema,
  workspaceImagePickPayloadSchema,
  workspaceDirectoryTargetPayloadSchema,
  workspaceFileListPayloadSchema,
  workspaceEntryDeletePayloadSchema,
  workspaceEntryRenamePayloadSchema,
  workspaceFileCreatePayloadSchema,
  workspaceFileReadPayloadSchema,
  workspaceFileRevealTargetPayloadSchema,
  workspaceFileTargetPayloadSchema,
  workspacePdfReadTargetPayloadSchema,
  workspaceFileWatchPayloadSchema,
  workspaceFileWritePayloadSchema,
  workspaceOfficePreviewTargetPayloadSchema,
  workspaceOfficeSemanticTargetPayloadSchema,
  workspacePreviewLeaseReleasePayloadSchema,
  workspacePreviewLeaseTargetPayloadSchema
} from './app-ipc-schemas'
import {
  createWorkspaceDirectory,
  createWorkspaceFile,
  deleteWorkspaceEntry,
  listWorkspaceDirectory,
  readClipboardImage,
  writeClipboardImage,
  readWorkspaceImage,
  readWorkspaceFile,
  readWorkspacePdf,
  renameWorkspaceEntry,
  resolveWorkspaceFile,
  pickAndSaveWorkspaceImage,
  saveWorkspaceClipboardImage,
  saveWorkspaceImageBytes,
  writeWorkspaceFile
} from '../services/workspace-service'
import {
  exportDesignModel, finishDesignModelImport, pickDesignModel, readDesignModel, stageDesignModelVersion
} from '../services/design-model-file'
import { listWorkspaceFiles } from '../services/workspace-file-listing'
import {
  expandLocalImagePreviewPath,
  isLocalImagePreviewPath,
  readResolvedImage
} from '../services/workspace-file-core'
import {
  readLocalPdfText
} from '../services/write-pdf-text-service'
import {
  readLocalOfficeDocument
} from '../services/office-document-service'
import { readWorkspaceOfficePreview } from '../services/office-workspace-preview-service'
import { readWorkspaceOfficeSemantic } from '../services/office-workspace-semantic-service'
import {
  resolveOfficeCliBinary
} from '../officecli-resources'
import {
  startWorkspaceFileWatcher,
  type WorkspaceFileWatcherHandle
} from '../services/workspace-file-watcher'
import type { RegisterAppIpcHandlersOptions } from './app-ipc-handler-options'
import {
  assertTrustedWorkbenchSender,
  parseIpcPayload,
  revealDialogParent,
  saveWorkspaceFileAs,
  trustedWorkbenchSenderIsCurrent
} from './app-ipc-handler-utils'
import type {
  LocalImagePreviewResult,
  WorkspaceTextEncoding,
  WorkspaceFileWatchMode,
  WorkspaceFileWatchPayload
} from '../../shared/workspace-file'
import { registerWorkspaceSpreadsheetIpcHandlers } from './register-workspace-spreadsheet-ipc-handlers'
import { registerOfficeVersionIpcHandlers } from './register-office-version-ipc-handlers'
import { registerExtensionArtifactIpcHandlers } from './register-extension-artifact-ipc-handlers'
import { registerArtifactThumbnailIpcHandlers } from './register-artifact-thumbnail-ipc-handlers'
import { isRemoteClientSender } from '../remote/remote-sender'
import { join } from 'node:path'
import { WorkspaceEncodingHints } from '../services/workspace-encoding-hints'

type WorkspaceFileWatchRecord = {
  watcher: WorkspaceFileWatcherHandle
  sender: WebContents
  path: string
  workspaceRoot: string
  mode: WorkspaceFileWatchMode
  preferredEncoding?: WorkspaceTextEncoding
  timer: ReturnType<typeof setTimeout> | null
}

type WorkspaceFileWatchSenderRecord = {
  sender: WebContents
  onDestroyed: () => void
}

type WorkspaceFileSignalResult =
  | {
      ok: true
      path: string
      size: number
      mtimeMs: number
    }
  | { ok: false; message: string }

async function readWorkspaceFileSignal(
  payload: WorkspaceFileWatchPayload
): Promise<WorkspaceFileSignalResult> {
  const resolved = await resolveWorkspaceFile(payload)
  if (!resolved.ok) return resolved
  try {
    const fileInfo = await stat(resolved.path)
    if (!fileInfo.isFile()) {
      return { ok: false, message: 'Path must point to a regular workspace file.' }
    }
    return {
      ok: true,
      path: resolved.path,
      size: fileInfo.size,
      mtimeMs: fileInfo.mtimeMs
    }
  } catch (error) {
    return {
      ok: false,
      message: error instanceof Error ? error.message : String(error)
    }
  }
}
export function registerAppFileIpcHandlers(options: RegisterAppIpcHandlersOptions): void {
  const { getMainWindow, runtimeRequest, logError } = options
  const handleTrusted = <TArgs extends unknown[], TResult>(
    channel: string,
    listener: (event: IpcMainInvokeEvent, ...args: TArgs) => Promise<TResult> | TResult
  ): void => {
    ipcMain.handle(channel, async (event, ...args) => {
      assertTrustedWorkbenchSender(event, getMainWindow)
      return listener(event, ...(args as TArgs))
    })
  }
  registerWorkspaceSpreadsheetIpcHandlers({ getMainWindow, logError, logInfo: options.logInfo })
  registerOfficeVersionIpcHandlers({ getMainWindow })
  registerExtensionArtifactIpcHandlers(options)
  registerArtifactThumbnailIpcHandlers(options)
  const encodingHints = new WorkspaceEncodingHints(join(app.getPath('userData'), 'workspace-text-encodings.json'))
  const workspaceFileWatchers = new Map<string, WorkspaceFileWatchRecord>()
  const workspaceFileWatchSenders = new Map<number, WorkspaceFileWatchSenderRecord>()
  const releaseWorkspaceFileWatchSender = (sender: WebContents): void => {
    const stillUsed = Array.from(workspaceFileWatchers.values()).some(
      (record) => record.sender.id === sender.id
    )
    if (stillUsed) return
    const record = workspaceFileWatchSenders.get(sender.id)
    if (!record) return
    record.sender.removeListener('destroyed', record.onDestroyed)
    workspaceFileWatchSenders.delete(sender.id)
  }

  const disposeWorkspaceFileWatch = (watchId: string): boolean => {
    const record = workspaceFileWatchers.get(watchId)
    if (!record) return false
    if (record.timer) clearTimeout(record.timer)
    try {
      record.watcher.close()
    } catch (error) {
      logError('workspace-watch', 'Failed to close workspace file watcher', {
        watchId,
        message: error instanceof Error ? error.message : String(error)
      })
    }
    workspaceFileWatchers.delete(watchId)
    releaseWorkspaceFileWatchSender(record.sender)
    return true
  }

  const disposeWorkspaceFileWatchesForSender = (sender: WebContents): void => {
    for (const [watchId, record] of workspaceFileWatchers) {
      if (record.sender.id === sender.id) {
        disposeWorkspaceFileWatch(watchId)
      }
    }
  }

  const retainWorkspaceFileWatchSender = (sender: WebContents): void => {
    if (workspaceFileWatchSenders.has(sender.id)) return
    const onDestroyed = (): void => {
      workspaceFileWatchSenders.delete(sender.id)
      disposeWorkspaceFileWatchesForSender(sender)
    }
    workspaceFileWatchSenders.set(sender.id, { sender, onDestroyed })
    sender.once('destroyed', onDestroyed)
  }

  const emitWorkspaceFileChange = async (watchId: string): Promise<void> => {
    const record = workspaceFileWatchers.get(watchId)
    if (!record) return
    const changedAt = new Date().toISOString()
    try {
      if (record.mode === 'signal') {
        const result = await readWorkspaceFileSignal({
          path: record.path,
          workspaceRoot: record.workspaceRoot,
          mode: 'signal'
        })
        const latest = workspaceFileWatchers.get(watchId)
        if (!latest || latest.sender.isDestroyed()) return
        if (result.ok) {
          latest.sender.send('file:workspace-changed', {
            ok: true,
            mode: 'signal',
            watchId,
            workspaceRoot: latest.workspaceRoot,
            path: result.path,
            content: '',
            size: result.size,
            mtimeMs: result.mtimeMs,
            truncated: false,
            changedAt
          })
          return
        }
        latest.sender.send('file:workspace-changed', {
          ok: false,
          mode: 'signal',
          watchId,
          workspaceRoot: latest.workspaceRoot,
          path: latest.path,
          message: result.message,
          changedAt
        })
        return
      }
      const result = await readWorkspaceFile({
        path: record.path,
        workspaceRoot: record.workspaceRoot
      }, encodingHints, record.preferredEncoding)
      const latest = workspaceFileWatchers.get(watchId)
      if (!latest || latest.sender.isDestroyed()) return
      if (result.ok) {
        latest.sender.send('file:workspace-changed', {
          ok: true,
          watchId,
          workspaceRoot: latest.workspaceRoot,
          path: result.path,
          content: result.content,
          encoding: result.encoding,
          size: result.size,
          truncated: result.truncated,
          changedAt
        })
        return
      }
      latest.sender.send('file:workspace-changed', {
        ok: false,
        watchId,
        workspaceRoot: latest.workspaceRoot,
        path: latest.path,
        message: result.message,
        changedAt
      })
    } catch (error) {
      const latest = workspaceFileWatchers.get(watchId)
      if (!latest || latest.sender.isDestroyed()) return
      latest.sender.send('file:workspace-changed', {
        ok: false,
        ...(latest.mode === 'signal' ? { mode: 'signal' as const } : {}),
        watchId,
        workspaceRoot: latest.workspaceRoot,
        path: latest.path,
        message: error instanceof Error ? error.message : String(error),
        changedAt
      })
    }
  }

  const scheduleWorkspaceFileChange = (watchId: string): void => {
    const record = workspaceFileWatchers.get(watchId)
    if (!record) return
    if (record.timer) clearTimeout(record.timer)
    record.timer = setTimeout(() => {
      const latest = workspaceFileWatchers.get(watchId)
      if (!latest) return
      latest.timer = null
      void emitWorkspaceFileChange(watchId)
    }, 90)
  }

  handleTrusted('file:resolve-workspace', async (_, payload: unknown) =>
    resolveWorkspaceFile(
      parseIpcPayload('file:resolve-workspace', workspaceFileTargetPayloadSchema, payload)
    )
  )
  handleTrusted('file:open-workspace-system', async (_, payload: unknown) => {
    const resolved = await resolveWorkspaceFile(
      parseIpcPayload('file:open-workspace-system', workspaceFileTargetPayloadSchema, payload)
    )
    if (!resolved.ok) return resolved
    const message = await shell.openPath(resolved.path)
    return message ? { ok: false as const, message } : { ok: true as const }
  })
  handleTrusted('file:reveal-workspace-file', async (_, payload: unknown) => {
    const resolved = await resolveWorkspaceFile(
      parseIpcPayload('file:reveal-workspace-file', workspaceFileRevealTargetPayloadSchema, payload)
    )
    if (!resolved.ok) return resolved
    shell.showItemInFolder(resolved.path)
    return { ok: true as const }
  })
  handleTrusted('file:list-workspace-directory', async (_, payload: unknown) =>
    listWorkspaceDirectory(
      parseIpcPayload('file:list-workspace-directory', workspaceDirectoryTargetPayloadSchema, payload)
    )
  )
  handleTrusted('file:list-workspace-files', async (_, payload: unknown) =>
    listWorkspaceFiles(parseIpcPayload(
      'file:list-workspace-files',
      workspaceFileListPayloadSchema,
      payload
    ))
  )
  handleTrusted('file:read-workspace', async (_, payload: unknown) =>
    readWorkspaceFile(
      parseIpcPayload('file:read-workspace', workspaceFileReadPayloadSchema, payload), encodingHints
    )
  )
  handleTrusted('file:read-workspace-image', async (_, payload: unknown) =>
    readWorkspaceImage(
      parseIpcPayload('file:read-workspace-image', workspaceFileTargetPayloadSchema, payload)
    )
  )
  // Desktop only: the renderer cannot get external image bytes without Main-owned consent.
  handleTrusted('file:confirm-local-image-preview', async (event, payload: unknown): Promise<LocalImagePreviewResult> => {
    if (isRemoteClientSender(event.sender)) return { ok: false, canceled: true }
    const { path } = parseIpcPayload('file:confirm-local-image-preview', localImagePreviewTargetPayloadSchema, payload)
    const requestedPath = expandLocalImagePreviewPath(path)
    if (!requestedPath) return { ok: false, message: 'An absolute local raster image path is required.' }
    const mainWindow = getMainWindow()
    const parent = mainWindow?.webContents.id === event.sender.id
      ? mainWindow
      : BrowserWindow.fromWebContents(event.sender)
    const current = () => Boolean(parent && !parent.isDestroyed() &&
      parent.webContents.id === event.sender.id && trustedWorkbenchSenderIsCurrent(event, getMainWindow()))
    if (!parent || !current()) return { ok: false, canceled: true }
    const confirm = async (): Promise<LocalImagePreviewResult> => {
      if (!current()) return { ok: false, canceled: true }
      try {
        const resolvedPath = await realpath(requestedPath)
        if (!isLocalImagePreviewPath(resolvedPath)) {
          return { ok: false, message: 'The selected path must resolve to a local raster image.' }
        }
        const original = await stat(resolvedPath)
        if (!original.isFile()) return { ok: false, message: 'Path must point to a regular image file.' }
        if (!current()) return { ok: false, canceled: true }
        const chinese = app.getLocale().startsWith('zh')
        revealDialogParent(parent)
        const { response } = await dialog.showMessageBox(parent, {
          type: 'question',
          title: chinese ? '预览本地图片' : 'Preview local image',
          message: chinese ? '允许 Kun 读取这张工作区外的图片？' : 'Allow Kun to read this image outside the workspace?',
          detail: resolvedPath,
          buttons: chinese ? ['取消', '预览图片'] : ['Cancel', 'Preview image'],
          defaultId: 0,
          cancelId: 0,
          noLink: true
        })
        if (response !== 1 || !current()) return { ok: false, canceled: true }
        const resolvedAgain = await realpath(requestedPath)
        const latest = await stat(resolvedAgain)
        if (resolvedAgain !== resolvedPath || original.dev !== latest.dev || original.ino !== latest.ino) {
          return { ok: false, message: 'The image changed while waiting for confirmation. Try again.' }
        }
        const result = await readResolvedImage(resolvedPath)
        return current() ? result : { ok: false, canceled: true }
      } catch (error) {
        const code = (error as NodeJS.ErrnoException).code
        return {
          ok: false,
          ...(code === 'ENOENT' || code === 'ENOTDIR' ? { code: 'not_found' as const } : {}),
          message: error instanceof Error ? error.message : String(error)
        }
      }
    }
    return options.nativeDialogs ? options.nativeDialogs.run(event.sender, confirm) : confirm()
  })
  handleTrusted('file:read-workspace-pdf', async (_, payload: unknown) =>
    readWorkspacePdf(
      parseIpcPayload('file:read-workspace-pdf', workspacePdfReadTargetPayloadSchema, payload)
    )
  )
  handleTrusted('file:open-workspace-preview', async (event, payload: unknown) => {
    return options.workspacePreviewProtocols.createLease(
      event.sender,
      parseIpcPayload(
        'file:open-workspace-preview',
        workspacePreviewLeaseTargetPayloadSchema,
        payload
      )
    )
  })
  handleTrusted('file:release-workspace-preview', async (event, payload: unknown) => {
    const request = parseIpcPayload(
      'file:release-workspace-preview',
      workspacePreviewLeaseReleasePayloadSchema,
      payload
    )
    return options.workspacePreviewProtocols.release(event.sender.id, request.leaseId)
  })
  handleTrusted('file:read-local-pdf-text', async (_, payload: unknown) => {
    const result = await readLocalPdfText(
      parseIpcPayload('file:read-local-pdf-text', localPdfTextTargetPayloadSchema, payload)
    )
    if (!result.ok) return result
    return {
      ok: true,
      path: result.path,
      size: result.size,
      mtimeMs: result.mtimeMs,
      pageCount: result.pageCount,
      text: result.pages.map((page) => page.text).join('\n\n'),
      hasText: result.hasText,
      ocrApplied: result.ocrApplied,
      ocrPageCount: result.ocrPageCount,
      truncated: result.truncated
    }
  })
  handleTrusted('file:read-local-office-document', async (event, payload: unknown) => {
    const target = parseIpcPayload(
      'file:read-local-office-document',
      localOfficeDocumentTargetPayloadSchema,
      payload
    )
    const binaryPath = resolveOfficeCliBinary({
      isPackaged: app.isPackaged,
      resourcesPath: process.resourcesPath,
      appRoot: app.getAppPath(),
      explicitPath: process.env.KUN_OFFICECLI_BINARY
    })
    if (!binaryPath) {
      return {
        ok: false as const,
        code: 'officecli_unavailable',
        message: 'Office document support is unavailable because the bundled OfficeCLI binary was not found.'
      }
    }
    const abortController = new AbortController()
    const cancelWhenRendererCloses = (): void => abortController.abort()
    event.sender.once('destroyed', cancelWhenRendererCloses)
    try {
      return await readLocalOfficeDocument(target, {
        binaryPath,
        signal: abortController.signal
      })
    } finally {
      event.sender.removeListener('destroyed', cancelWhenRendererCloses)
    }
  })
  handleTrusted('file:read-workspace-office-preview', async (event, payload: unknown) => {
    const target = parseIpcPayload(
      'file:read-workspace-office-preview',
      workspaceOfficePreviewTargetPayloadSchema,
      payload
    )
    const resolved = await resolveWorkspaceFile(target)
    if (!resolved.ok) return resolved
    const abortController = new AbortController()
    const cancelWhenRendererCloses = (): void => abortController.abort()
    event.sender.once('destroyed', cancelWhenRendererCloses)
    try {
      return await readWorkspaceOfficePreview({
        path: resolved.path,
        expectedSha256: target.expectedSha256
      }, {
        signal: abortController.signal
      })
    } finally {
      event.sender.removeListener('destroyed', cancelWhenRendererCloses)
    }
  })
  handleTrusted('file:read-workspace-office-semantic', async (event, payload: unknown) => {
    const target = parseIpcPayload(
      'file:read-workspace-office-semantic',
      workspaceOfficeSemanticTargetPayloadSchema,
      payload
    )
    const resolved = await resolveWorkspaceFile(target)
    if (!resolved.ok) return resolved
    const abortController = new AbortController()
    const cancelWhenRendererCloses = (): void => abortController.abort()
    event.sender.once('destroyed', cancelWhenRendererCloses)
    try {
      return await readWorkspaceOfficeSemantic({
        path: resolved.path,
        expectedSha256: target.expectedSha256
      }, {
        binaryPath: resolveOfficeCliBinary({
          isPackaged: app.isPackaged,
          resourcesPath: process.resourcesPath,
          appRoot: app.getAppPath(),
          explicitPath: process.env.KUN_OFFICECLI_BINARY
        }),
        signal: abortController.signal
      })
    } finally {
      event.sender.removeListener('destroyed', cancelWhenRendererCloses)
    }
  })
  handleTrusted('file:save-as', async (_, payload: unknown) =>
    saveWorkspaceFileAs(payload, getMainWindow)
  )
  handleTrusted('file:write-workspace', async (_, payload: unknown) =>
    writeWorkspaceFile(
      parseIpcPayload('file:write-workspace', workspaceFileWritePayloadSchema, payload), encodingHints
    )
  )
  handleTrusted('file:create-workspace', async (_, payload: unknown) =>
    createWorkspaceFile(
      parseIpcPayload('file:create-workspace', workspaceFileCreatePayloadSchema, payload)
    )
  )
  handleTrusted('file:create-workspace-directory', async (_, payload: unknown) =>
    createWorkspaceDirectory(
      parseIpcPayload('file:create-workspace-directory', workspaceDirectoryCreatePayloadSchema, payload)
    )
  )
  handleTrusted('file:save-workspace-clipboard-image', async (_, payload: unknown) =>
    saveWorkspaceClipboardImage(
      parseIpcPayload(
        'file:save-workspace-clipboard-image',
        workspaceClipboardImageSavePayloadSchema,
        payload
      )
    )
  )
  function runModelDialog<T>(
    event: IpcMainInvokeEvent,
    operation: (parent: BrowserWindow, current: () => boolean) => Promise<T>
  ): Promise<T> {
    const mainWindow = getMainWindow()
    const parent = mainWindow?.webContents.id === event.sender.id
      ? mainWindow
      : BrowserWindow.fromWebContents(event.sender)
    const current = () => Boolean(parent && !parent.isDestroyed() && !event.sender.isDestroyed() &&
      parent.webContents.id === event.sender.id && trustedWorkbenchSenderIsCurrent(event, getMainWindow()))
    const run = async () => {
      if (!parent || !current()) throw new Error('Design model window closed.')
      return operation(parent, current)
    }
    return options.nativeDialogs ? options.nativeDialogs.run(event.sender, run) : run()
  }
  handleTrusted('design:blender-status', async (event, payload: unknown) => {
    if (isRemoteClientSender(event.sender)) throw new Error('Blender requires a local window.')
    const { refresh } = parseIpcPayload('design:blender-status', blenderStatusSchema, payload)
    const { blenderStatus } = await import('../services/blender-installation')
    return blenderStatus(refresh)
  })
  handleTrusted('design:preview-blender', async (event, payload: unknown) => {
    if (isRemoteClientSender(event.sender)) throw new Error('Blender requires a local window.')
    const { scene } = parseIpcPayload('design:preview-blender', blenderPreviewSchema, payload)
    const { previewBlender } = await import('../services/design-blender')
    return previewBlender(scene)
  })
  handleTrusted('design:export-blender', async (event, payload: unknown) => {
    if (isRemoteClientSender(event.sender)) throw new Error('Blender requires a local window.')
    const request = parseIpcPayload('design:export-blender', blenderExportSchema, payload)
    return runModelDialog(event, (parent, current) => exportDesignModel(request, parent, current))
  })
  handleTrusted('design:enable-sculta', async (event) => {
    if (isRemoteClientSender(event.sender)) throw new Error('Sculta requires a local window.')
    const { enableSculta } = await import('../services/design-sculta')
    return runModelDialog(event, async (parent, current) => enableSculta(parent, current, await options.store.load()))
  })
  handleTrusted('design:preview-sculta', async (event, payload: unknown) => {
    if (isRemoteClientSender(event.sender)) throw new Error('Sculta requires a local window.')
    const { source } = parseIpcPayload('design:preview-sculta', scultaPreviewSchema, payload)
    const { buildSculta } = await import('../services/design-sculta')
    return buildSculta(source)
  })
  handleTrusted('design:export-sculta', async (event, payload: unknown) => {
    if (isRemoteClientSender(event.sender)) throw new Error('Sculta requires a local window.')
    const request = parseIpcPayload('design:export-sculta', scultaExportSchema, payload)
    return runModelDialog(event, (parent, current) => exportDesignModel(request, parent, current))
  })
  handleTrusted('design:handoff-sculta', async (event, payload: unknown) => {
    if (isRemoteClientSender(event.sender)) throw new Error('Sculta requires a local window.')
    const request = parseIpcPayload('design:handoff-sculta', scultaPrintSchema, payload)
    const { handoffSculta } = await import('../services/bambu-studio')
    return runModelDialog(event, (parent, current) => handoffSculta(request, parent, current))
  })
  handleTrusted('file:pick-design-model', async (event, payload: unknown) => {
    if (isRemoteClientSender(event.sender)) throw new Error('Design models require a local window.')
    const request = parseIpcPayload('file:pick-design-model', designModelPickPayloadSchema, payload)
    return runModelDialog(event, (parent, current) => pickDesignModel(request, parent, current, event.sender.id))
  })
  handleTrusted('file:export-design-model', async (event, payload: unknown) => {
    if (isRemoteClientSender(event.sender)) throw new Error('Design models require a local window.')
    const request = parseIpcPayload('file:export-design-model', designModelExportPayloadSchema, payload)
    return runModelDialog(event, (parent, current) => exportDesignModel(request, parent, current))
  })
  handleTrusted('file:stage-design-model-version', async (event, payload: unknown) => {
    if (isRemoteClientSender(event.sender)) throw new Error('Design models require a local window.')
    const request = parseIpcPayload('file:stage-design-model-version', designModelStagePayloadSchema, payload)
    return stageDesignModelVersion(request, () => trustedWorkbenchSenderIsCurrent(event, getMainWindow()), event.sender.id)
  })
  handleTrusted('file:finish-design-model-import', async (event, payload: unknown) => {
    if (isRemoteClientSender(event.sender)) throw new Error('Design models require a local window.')
    const request = parseIpcPayload('file:finish-design-model-import', designModelImportFinishSchema, payload)
    return finishDesignModelImport(request, event.sender.id)
  })
  handleTrusted('file:read-design-model', async (event, payload: unknown) => {
    if (isRemoteClientSender(event.sender)) throw new Error('Design models require a local window.')
    return readDesignModel(parseIpcPayload('file:read-design-model', designModelReadPayloadSchema, payload))
  })
  handleTrusted('file:pick-workspace-image', async (_, payload: unknown) =>
    pickAndSaveWorkspaceImage(
      parseIpcPayload('file:pick-workspace-image', workspaceImagePickPayloadSchema, payload),
      { parentWindow: getMainWindow() }
    )
  )
  handleTrusted('file:save-workspace-image-bytes', async (_, payload: unknown) =>
    saveWorkspaceImageBytes(
      parseIpcPayload('file:save-workspace-image-bytes', workspaceImageBytesSavePayloadSchema, payload)
    )
  )
  handleTrusted('clipboard:read-image', async () => readClipboardImage())
  handleTrusted('clipboard:write-image', async (_, payload: unknown) =>
    writeClipboardImage(
      parseIpcPayload('clipboard:write-image', clipboardImageWritePayloadSchema, payload)
    )
  )
  handleTrusted('file:rename-workspace-entry', async (_, payload: unknown) =>
    renameWorkspaceEntry(
      parseIpcPayload('file:rename-workspace-entry', workspaceEntryRenamePayloadSchema, payload)
    )
  )
  handleTrusted('file:delete-workspace-entry', async (_, payload: unknown) =>
    deleteWorkspaceEntry(
      parseIpcPayload('file:delete-workspace-entry', workspaceEntryDeletePayloadSchema, payload)
    )
  )
  handleTrusted('file:watch-workspace', async (event, payload: unknown) => {
    const request = parseIpcPayload('file:watch-workspace', workspaceFileWatchPayloadSchema, payload)
    const mode = request.mode ?? 'content'
    let watchedPath: string
    let initialContent = ''
    let initialEncoding: WorkspaceTextEncoding | undefined
    let initialSize = 0
    let initialMtimeMs = 0
    let initialTruncated = false
    let isImageWatch = false
    if (mode === 'signal') {
      const initial = await readWorkspaceFileSignal(request)
      if (!initial.ok) return initial
      watchedPath = initial.path
      initialSize = initial.size
      initialMtimeMs = initial.mtimeMs
    } else {
      const initial = await readWorkspaceFile(request, encodingHints, request.preferredEncoding)
      if (initial.ok) {
        watchedPath = initial.path
        initialContent = initial.content
        initialSize = initial.size
        initialTruncated = initial.truncated
      } else {
        const initialImage = await readWorkspaceImage(request)
        if (!initialImage.ok) return initial
        watchedPath = initialImage.path
        initialSize = initialImage.size
        isImageWatch = true
      }
    }

    const watchId = randomUUID()
    let watchReady = false
    let watchFatalMessage = ''
    try {
      // Capture identity before subscribing, without blocking Electron's main thread.
      const startupStat = process.platform === 'darwin'
        ? await lstat(watchedPath).catch(() => undefined)
        : undefined
      const watcher = startWorkspaceFileWatcher({
        targetPath: watchedPath,
        startupStat,
        onChange: () => scheduleWorkspaceFileChange(watchId),
        onFallback: ({ reason, error }) => {
          const code = (error as NodeJS.ErrnoException | undefined)?.code
          logError('workspace-watch', 'Workspace file watcher is using polling.', {
            watchId,
            path: watchedPath,
            watcherType: 'polling',
            reason,
            ...(code ? { code } : {}),
            ...(error ? { message: error.message } : {})
          })
        },
        onFatalError: (error) => {
          watchFatalMessage = error.message
          logError('workspace-watch', 'Workspace file watcher failed.', {
            watchId,
            path: watchedPath,
            message: error.message
          })
          if (!watchReady) return
          const latest = workspaceFileWatchers.get(watchId)
          if (!latest) return
          try {
            if (!latest.sender.isDestroyed()) {
              latest.sender.send('file:workspace-changed', {
                ok: false,
                ...(latest.mode === 'signal' ? { mode: 'signal' as const } : {}),
                watchId,
                workspaceRoot: latest.workspaceRoot,
                path: latest.path,
                message: error.message,
                changedAt: new Date().toISOString()
              })
            }
          } catch (sendError) {
            logError('workspace-watch', 'Failed to report workspace watcher failure.', {
              watchId,
              message: sendError instanceof Error ? sendError.message : String(sendError)
            })
          } finally {
            disposeWorkspaceFileWatch(watchId)
          }
        }
      })
      workspaceFileWatchers.set(watchId, {
        watcher,
        sender: event.sender,
        path: watchedPath,
        workspaceRoot: request.workspaceRoot,
        preferredEncoding: request.preferredEncoding,
        mode,
        timer: null
      })
      retainWorkspaceFileWatchSender(event.sender)
      // Close the read → watch race: a file can be atomically replaced after
      // the first read but before the directory watch starts. Re-read only
      // after the watch is live, so callers never bootstrap a stale SVG and a
      // later write is still delivered by the watcher.
      if (mode === 'signal') {
        const refreshed = await readWorkspaceFileSignal(request)
        if (!refreshed.ok) {
          disposeWorkspaceFileWatch(watchId)
          return refreshed
        }
        initialSize = refreshed.size
        initialMtimeMs = refreshed.mtimeMs
      } else if (!isImageWatch) {
        const refreshed = await readWorkspaceFile(request, encodingHints, request.preferredEncoding)
        if (!refreshed.ok) {
          disposeWorkspaceFileWatch(watchId)
          return refreshed
        }
        initialContent = refreshed.content
        initialEncoding = refreshed.encoding
        initialSize = refreshed.size
        initialTruncated = refreshed.truncated
      } else {
        const refreshed = await readWorkspaceImage(request)
        if (!refreshed.ok) {
          disposeWorkspaceFileWatch(watchId)
          return refreshed
        }
        initialSize = refreshed.size
      }
      if (watchFatalMessage) {
        disposeWorkspaceFileWatch(watchId)
        return { ok: false as const, message: watchFatalMessage }
      }
      watchReady = true
      if (mode === 'signal') {
        return {
          ok: true as const,
          mode: 'signal' as const,
          watchId,
          path: watchedPath,
          content: '',
          size: initialSize,
          mtimeMs: initialMtimeMs,
          truncated: false as const,
          startedAt: new Date().toISOString()
        }
      }
      return {
        ok: true as const,
        watchId,
        path: watchedPath,
        content: initialContent,
        ...(initialEncoding ? { encoding: initialEncoding } : {}),
        size: initialSize,
        truncated: initialTruncated,
        startedAt: new Date().toISOString()
      }
    } catch (error) {
      return {
        ok: false as const,
        message: error instanceof Error ? error.message : String(error)
      }
    }
  })
  handleTrusted('file:unwatch-workspace', async (_, watchId: unknown) =>
    disposeWorkspaceFileWatch(parseIpcPayload('file:unwatch-workspace', streamIdSchema, watchId))
  )
}
