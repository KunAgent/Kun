import {
  dialog,
  ipcMain,
  type IpcMainInvokeEvent
} from 'electron'
import {
  homedir
} from 'node:os'
import {
  dirname
} from 'node:path'
import {
  mkdir,
  readFile
} from 'node:fs/promises'
import {
  getKunRuntimeSettings,
  type AppSettingsV1
} from '../../shared/app-settings'
import type {
  WorkspacePickResult
} from '../../shared/kun-gui-api'
import {
  deepseekConfigContentSchema,
  kunProjectConfigTrustPayloadSchema,
  kunProjectConfigWorkspacePayloadSchema,
  kunProjectConfigWritePayloadSchema,
  legacySessionImportPayloadSchema
} from './app-ipc-schemas'
import {
  NativeDialogCoordinator
} from '../native-dialog-coordinator'
import { writeKunMcpConfigFile } from '../runtime/kun-runtime-mcp-file-write'
import {
  DEFAULT_KUN_DATA_DIR,
  resolveKunRuntimeSettings
} from '../../shared/app-settings'
import {
  detectLegacySessions,
  importLegacySessions
} from '../services/legacy-session-import-service'
import {
  type GitCheckpointStorageOptions
} from '../services/git-checkpoint-service'
import {
  expandHomePath,
  openPathWithShell
} from '../services/workspace-service'
import {
  ensureKunProjectConfigDirectory,
  loadKunProjectConfig,
  readKunProjectConfigSource,
  writeKunProjectConfig
} from '../../../kun/src/config/project-config.js'
import {
  readProjectConfigState
} from '../services/project-config-service'
import type { RegisterAppIpcHandlersOptions } from './app-ipc-handler-options'
import {
  assertTrustedWorkbenchSender,
  parseIpcPayload,
  sameProjectWorkspace,
  trustedWorkbenchSenderIsCurrent,
  validateMcpConfigContent
} from './app-ipc-handler-utils'
import { confirmWorkbenchAction, settingsDialogDefaults } from '../workbench-confirmation'
import { isRemoteClientSender } from '../remote/remote-sender'

export function registerAppKunConfigIpcHandlers(options: RegisterAppIpcHandlersOptions): void {
  const {
    store,
    getMainWindow,
    applySettingsPatch,
    resolveKunConfigPath,
    onKunMcpConfigWritten,
    onKunProjectConfigChanged,
    logError
  } = options
  const handleTrusted = <TArgs extends unknown[], TResult>(
    channel: string,
    listener: (event: IpcMainInvokeEvent, ...args: TArgs) => Promise<TResult> | TResult
  ): void => {
    ipcMain.handle(channel, async (event, ...args) => {
      assertTrustedWorkbenchSender(event, getMainWindow)
      return listener(event, ...(args as TArgs))
    })
  }
  const nativeDialogs = options.nativeDialogs ?? new NativeDialogCoordinator()
  handleTrusted('kun:config:read', async () => {
    const path = resolveKunConfigPath()
    try {
      const content = await readFile(path, 'utf8')
      return { path, content, exists: true as const }
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
        return { path, content: '', exists: false as const }
      }
      throw error
    }
  })

  handleTrusted('kun:config:write', async (_, content: unknown, baseContent?: unknown) => {
    const validatedContent = parseIpcPayload(
      'kun:config:write',
      deepseekConfigContentSchema,
      content
    )
    validateMcpConfigContent(validatedContent)
    if (baseContent === undefined) {
      throw new Error(
        'MCP config save requires the base content that was loaded; reload it before saving'
      )
    }
    const validatedBase = parseIpcPayload(
      'kun:config:write',
      deepseekConfigContentSchema,
      baseContent
    )
    const path = resolveKunConfigPath()
    await writeKunMcpConfigFile({
      path,
      content: validatedContent,
      baseContent: validatedBase,
      onWritten: async (writtenPath, written) => {
        try {
          await onKunMcpConfigWritten?.(writtenPath, written)
        } catch (error: unknown) {
          logError('mcp-config', 'Failed to apply MCP config change after write', {
            path: writtenPath,
            message: error instanceof Error ? error.message : String(error)
          })
        }
      }
    })
    return { ok: true as const, path }
  })

  handleTrusted('kun:config:open-dir', async () => {
    try {
      const path = resolveKunConfigPath()
      const dirPath = dirname(path)
      await mkdir(dirPath, { recursive: true })
      return openPathWithShell(dirPath)
    } catch (error) {
      return {
        ok: false as const,
        message: error instanceof Error ? error.message : String(error)
      }
    }
  })

  const projectConfigFileResult = async (
    workspaceRoot: string,
    settingsOverride?: AppSettingsV1
  ) => {
    const settings = settingsOverride ?? await store.load()
    const state = await readProjectConfigState(settings, workspaceRoot)
    const source = await readKunProjectConfigSource(workspaceRoot).catch(() => null)
    return {
      ...state,
      content: source?.content ?? '',
      exists: source?.exists ?? false
    }
  }

  handleTrusted('kun:project-config:read', async (_, payload: unknown) => {
    const request = parseIpcPayload(
      'kun:project-config:read',
      kunProjectConfigWorkspacePayloadSchema,
      payload
    )
    return projectConfigFileResult(request.workspaceRoot)
  })

  handleTrusted('kun:project-config:write', async (_, payload: unknown) => {
    const request = parseIpcPayload(
      'kun:project-config:write',
      kunProjectConfigWritePayloadSchema,
      payload
    )
    const written = await writeKunProjectConfig(request.workspaceRoot, request.content)
    try {
      await onKunProjectConfigChanged?.(written.path, request.content)
    } catch (error) {
      logError('project-config', 'Failed to apply project config change after write', {
        path: written.path,
        message: error instanceof Error ? error.message : String(error)
      })
    }
    return projectConfigFileResult(written.workspaceRoot)
  })

  handleTrusted('kun:project-config:trust', async (event: IpcMainInvokeEvent, payload: unknown) => {
    const request = parseIpcPayload(
      'kun:project-config:trust',
      kunProjectConfigTrustPayloadSchema,
      payload
    )
    const current = await store.load()
    const loaded = await loadKunProjectConfig(request.workspaceRoot)
    if (request.trusted && loaded.status !== 'valid') {
      throw new Error(
        loaded.status === 'invalid'
          ? loaded.message
          : 'Project config must exist and be valid before it can be approved.'
      )
    }
    if (request.trusted && loaded.status === 'valid' &&
      loaded.digest !== request.expectedDigest.toLowerCase()) {
      throw new Error('Project config changed after confirmation. Refresh, review, and approve it again.')
    }
    const canonicalRoot = loaded.workspaceRoot
    const currentState = await readProjectConfigState(current, canonicalRoot)
    const enabledServers = currentState.serverSummaries.filter((server) => server.enabled)
    // Remote clients already review the grant in their own UI. Do not show
    // an invisible second prompt on the host or change their consent path.
    if (!isRemoteClientSender(event.sender)) {
      const parent = getMainWindow()
      if (!parent || parent.isDestroyed()) return projectConfigFileResult(canonicalRoot, current)
      const active = () => getMainWindow() === parent && !parent.isDestroyed() && trustedWorkbenchSenderIsCurrent(event, parent)
      const defaults = settingsDialogDefaults(current)
      const zh = defaults.language === 'zh'
      const approved = await nativeDialogs.run(parent.webContents, () => confirmWorkbenchAction(parent, {
        ...defaults,
        kind: 'mcp', danger: !request.trusted, width: 560,
        section: zh ? '项目授权' : 'Project access',
        warning: request.trusted ? zh ? '请核对项目和命令' : 'Review the project and commands' : undefined,
        workspace: canonicalRoot,
        title: request.trusted
          ? zh ? '批准项目 MCP？' : 'Approve project MCP?'
          : zh ? '撤销项目 MCP 授权？' : 'Revoke project MCP access?',
        description: request.trusted
          ? zh ? '仅批准你已审查且信任的项目配置。批准后，Kun 可以启动其中声明的命令。'
            : 'Approve only a project configuration you reviewed and trust. Kun may start its declared commands.'
          : zh ? '撤销后，项目 MCP 将在下一次配置应用时被移除。' : 'Project MCP will be removed on the next configuration apply.',
        bodyLabel: zh ? '将启用的 MCP 服务' : 'MCP servers to enable',
        facts: request.trusted ? enabledServers.map(server => ({ label: server.id, value: server.target })) : [],
        body: request.trusted
          ? enabledServers.map((server) => `${server.id}: ${server.target}`).join('\n') || (zh ? '无' : 'None') : '',
        detailsLabel: zh ? '配置校验值' : 'Configuration checksum',
        details: request.trusted && loaded.status === 'valid' ? `SHA-256: ${loaded.digest}` : undefined,
        confirmLabel: request.trusted ? zh ? '批准' : 'Approve' : zh ? '撤销' : 'Revoke'
      }, active))
      if (!approved || !active()) return projectConfigFileResult(canonicalRoot, current)
    }
    let confirmedDigest: string | undefined
    if (request.trusted) {
      const confirmed = await loadKunProjectConfig(canonicalRoot)
      if (confirmed.status !== 'valid' ||
        !sameProjectWorkspace(confirmed.workspaceRoot, canonicalRoot) ||
        confirmed.digest !== request.expectedDigest.toLowerCase()) {
        throw new Error('Project config changed during confirmation. Refresh, review, and approve it again.')
      }
      confirmedDigest = confirmed.digest
    }
    const grants = getKunRuntimeSettings(current).projectConfig.grants.filter((grant) =>
      !sameProjectWorkspace(grant.workspaceRoot, canonicalRoot)
    )
    if (request.trusted && confirmedDigest) {
      grants.push({ workspaceRoot: canonicalRoot, configDigest: confirmedDigest })
    }
    const saved = await applySettingsPatch({
      agents: { kun: { projectConfig: { grants } } }
    })
    return projectConfigFileResult(canonicalRoot, saved)
  })

  handleTrusted('kun:project-config:open-dir', async (_, payload: unknown) => {
    const request = parseIpcPayload(
      'kun:project-config:open-dir',
      kunProjectConfigWorkspacePayloadSchema,
      payload
    )
    try {
      const directory = await ensureKunProjectConfigDirectory(request.workspaceRoot)
      return openPathWithShell(directory)
    } catch (error) {
      return {
        ok: false as const,
        message: error instanceof Error ? error.message : String(error)
      }
    }
  })

  const resolveKunThreadsDataDir = async (): Promise<string> => {
    const settings = await store.load()
    const runtime = resolveKunRuntimeSettings(settings)
    return expandHomePath(runtime.dataDir?.trim() || DEFAULT_KUN_DATA_DIR)
  }

  // Map the user's checkpoint settings (issue #651) to the service storage
  // options: an optional directory override (e.g. another drive) and the
  // per-thread retention cap. Home-relative paths are expanded.

  handleTrusted('kun:sessions:detect-legacy', async () =>
    detectLegacySessions({ homeDir: homedir(), destDataDir: await resolveKunThreadsDataDir() })
  )

  handleTrusted('kun:sessions:import-legacy', async (_, payload: unknown) => {
    const request = parseIpcPayload('kun:sessions:import-legacy', legacySessionImportPayloadSchema, payload)
    try {
      const summary = await importLegacySessions({
        homeDir: homedir(),
        destDataDir: await resolveKunThreadsDataDir(),
        ...(request.sourceDir ? { sourceDir: request.sourceDir } : {}),
        log: (message, detail) => logError('legacy-session-import', message, detail)
      })
      return { ok: true as const, ...summary }
    } catch (error) {
      return {
        ok: false as const,
        message: error instanceof Error ? error.message : String(error)
      }
    }
  })

  handleTrusted('kun:sessions:pick-source-dir', async (): Promise<WorkspacePickResult> => {
    const options: Electron.OpenDialogOptions = {
      title: 'Select a folder containing previous conversations',
      properties: ['openDirectory', 'dontAddToRecent']
    }
    const mainWindow = getMainWindow()
    const result = mainWindow
      ? await dialog.showOpenDialog(mainWindow, options)
      : await dialog.showOpenDialog(options)
    return {
      canceled: result.canceled,
      path: result.canceled ? null : (result.filePaths[0] ?? null)
    }
  })

}
