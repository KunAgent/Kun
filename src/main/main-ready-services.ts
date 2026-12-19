import { resolveKunStartupTimeoutMs } from './runtime/kun-runtime-health-monitor'
import {
  app,
  ipcMain,
  nativeTheme,
  powerSaveBlocker,
  protocol,
  session,
  shell
} from 'electron'
import { PersonalAgentImService } from './personal-agent-im-service'
import { ProtectedPersonalImStore } from './personal-agent-im-store'
import { randomUUID } from 'node:crypto'
import { join } from 'node:path'
import {
  JsonSettingsStore
} from './settings-store'
import { requestRuntimeProviderQuotas } from './runtime-provider-quota'
import { registerTrayQuotaIpc } from './tray-quota-ipc'
import { syncNativeThemeSource } from './native-theme-source'
import { applyWindowsTitleBarOverlay } from './windows-title-bar-overlay'
import { isMiniWindowMode } from './window-mini-mode'
import { syncDailyNotesGlobalShortcut } from './daily-notes/shortcut'
import { syncLoginItemSettings } from './desktop-behavior'
import { resolveLogDirectory, resolveNamedPreloadPath } from './main-paths'
import {
  normalizeDarkUiColors,
  resolveKunSpeechToTextSettings,
  type AppSettingsV1
} from '../shared/app-settings'
import { isSpeechToTextConfigured } from '../shared/speech-to-text'
import {
  ManagerResourceLeaseClient,
  ManagerRevisionedDocumentClient
} from '../../kun/src/manager/manager-client.js'
import {
  configureKunManagerDataPlaneForCurrentProcess,
  ensureKunServiceManager,
  resolveKunManagerDataDirFromSettings,
  setKunUnexpectedExitHandler
} from './kun-process'
import { LegacyProviderSettingsMigrationCoordinator } from './legacy-provider-settings-migration'
import { configureLogger, logError, logInfo, logWarn } from './logger'
import { createClawRuntime } from './claw-runtime'
import { createScheduleRuntime } from './schedule-runtime'
import { createWorkflowRuntime } from './workflow-runtime'
import { createDaemonRuntime } from './daemon-runtime'
import { createDaemonPushText } from './daemon-push-service'
import { createPowerSaveController } from './power-save-controller'
import { desktopSessionPower } from './remote-desktop/session-power'
import { probeRuntimeScheduledTurnsStatus, ScheduledSendPowerSaveMonitor } from './scheduled-send-power-save'
import { registerKunExtensionProtocol } from './extensions/extension-resource-protocol'
import { ExtensionMediaProtocolRegistry } from './extensions/extension-media-protocol'
import { ExtensionDescriptorResolver } from './extensions/extension-descriptor-resolver'
import { ExtensionViewProtocolRegistry } from './extensions/extension-view-protocol-registry'
import {
  ExtensionConsentTokenService,
  ProtectedExtensionActionService
} from './extensions/extension-consent-service'
import { localizeProtectedExtensionPrompt } from './extensions/protected-extension-prompt'
import { ProtectedCredentialSurfaceController } from './extensions/protected-credential-surface'
import { ExtensionContentScriptController } from './extensions/extension-content-script-controller'
import {
  sharedWorkspacePreviewProtocols,
  type WorkspacePreviewProtocolRegistry
} from './services/workspace-preview-protocol'
import {
  configureBrowserUseHost
} from './browser-use/browser-use-host'
import { configureComputerUseHost } from './computer-use/computer-use-host'
import { createTelegramRuntime } from './telegram-runtime'
import {
  configureManagedWeixinBridgeUrlResolver
} from './claw-platform-install'
import {
  configureWeixinBridgeRuntimeContextProvider,
  ensureWeixinBridgeRpcUrl,
  getWeixinBridgeAccountUserId,
  sendWeixinBridgeMessage,
  stopWeixinBridgeRuntime
} from './weixin-bridge-runtime'
import { webhookUrl } from './claw-runtime-helpers'
import { syncClawScheduleMcpConfig } from './claw-schedule-mcp-config'
import {
  appIdentity,
  extensionViewSessions,
  getClawScheduleMcpLaunchConfig,
  mainState,
  nativeDialogCoordinator,
  parseSharedClientState,
  parseSharedClientStateWrite,
  syncWeixinBridgeRuntime,
  traceStartup
} from './main-app-context'
import {
  emitClawChannelActivity,
  installDevPreviewWebviewGuards,
  runCheckpointCleanup,
  stopCheckpointCleanupTimer,
  syncCheckpointCleanupTimer
} from './main-lifecycle'
import {
  runRuntimeDataRecoveryMaintenance,
  runStartupLegacyMigrations
} from './main-migrations'
import { handleUnexpectedKunExit, runtimeSupervisor } from './main-runtime-health'
import {
  runtimeRequest
} from './main-runtime-settings'
import {
  dispatchTrayAction,
  hideTrayQuotaPopover,
  revealMainWindow,
  syncTray
} from './main-tray'
import { assertTrustedWorkbenchSender } from './ipc/app-ipc-handler-utils'

export interface MainServices {
  initial: AppSettingsV1
  serviceManager: Awaited<ReturnType<typeof ensureKunServiceManager>>
  withRegistryCredentials: (
    settings: AppSettingsV1,
    providerIds?: readonly string[],
    options?: { refreshOAuth?: boolean }
  ) => Promise<AppSettingsV1>
  browserUseManager: ReturnType<typeof configureBrowserUseHost>
  extensionDescriptors: ExtensionDescriptorResolver
  workspacePreviewProtocols: WorkspacePreviewProtocolRegistry
  extensionMediaProtocols: ExtensionMediaProtocolRegistry
  extensionViewProtocols: ExtensionViewProtocolRegistry
  protectedExtensionActions: ProtectedExtensionActionService
  extensionContentScripts: ExtensionContentScriptController
  credentialMigration: LegacyProviderSettingsMigrationCoordinator | undefined
  productionSettingsUserDataPath: string
  ownsDesktopBackgroundServices: () => boolean
}

/**
 * Background service initialization. Runs after the workbench window shell
 * exists so slow steps (build handoff, data migration, Service Manager start,
 * background leases) never delay the first visible window. The shell pieces
 * (install health, storage relocation maintenance, shell settings) already
 * ran in initializeWindowShell().
 */
export async function initializeMainServices(input: {
  productionSettingsPath: string
  isFreshInstall?: boolean
  onPhase?: (
    phase: 'services_starting' | 'data_migrating' | 'manager_starting',
    detail?: string
  ) => void
}): Promise<MainServices | null> {
    desktopProcessStack.assertCanStart()
    if (mainState.updateHealthProbeOnly) {
      throw new Error('Update health probes must not initialize desktop services or migrate user data.')
    }
    // Normal startup obtains an application-owned Manager. Build differences
    // never authorize taking over a live GUI/TUI or another profile.
    const productionSettingsUserDataPath = appIdentity.flavor === 'production'
      ? app.getPath('userData')
      : join(app.getPath('appData'), 'Kun')
    const productionSettingsPath = input.productionSettingsPath
    if (appIdentity.flavor === 'production') {
      traceStartup('runtime data migration:start')
      input.onPhase?.('data_migrating', 'Migrating Kun data safely...')
      const migrationResult = await runStartupLegacyMigrations()
      traceStartup('runtime data migration:done', {
        status: migrationResult.status
      })
      if (migrationResult.status === 'blocked') {
        traceStartup('runtime data recovery maintenance:start', {
          message: migrationResult.message
        })
        await runRuntimeDataRecoveryMaintenance()
        return null
      }
    }
    desktopProcessStack.beginStartup(resolveKunStartupTimeoutMs(process.platform, process.env), (progress) => {
      const stages = {
        profile: 'Checking which Kun session owns your data...',
        'previous-processes': 'Checking the previous Kun session...',
        'manager-launch': 'Starting the Kun data service...',
        'manager-ready': 'Waiting for the Kun data service...',
        'runtime-launch': 'Starting Kun...',
        ready: 'Kun is ready.',
        cleanup: 'Finishing startup recovery...'
      }
      input.onPhase?.('manager_starting', `${stages[progress.stage]} (${Math.ceil(progress.remainingMs / 1_000)}s remaining)`)
      logInfo('startup', 'Kun startup progress.', progress)
    })
    const managerDataDir = await resolveKunManagerDataDirFromSettings(productionSettingsPath)
    input.onPhase?.('manager_starting')
    const serviceManager = await ensureKunServiceManager({
      settingsPath: productionSettingsPath,
      dataDir: managerDataDir,
      onLegacyHandoverStatus: (status) => {
        if (status.kind === 'waiting') {
          input.onPhase?.(
            'manager_starting',
            `Waiting for the previous Kun runtime to finish ${status.activeTurnCount} active task(s)...`
          )
        } else if (status.kind === 'shutdown-requested') {
          input.onPhase?.('manager_starting', 'Switching to the installed Kun runtime...')
        }
      },
      onHandoffEvent: (event) => {
        if (event.phase === 'quiesce-runtimes') {
          input.onPhase?.('manager_starting', 'Waiting for the previous Kun runtime to finish...')
        } else if (event.phase === 'stop-runtimes') {
          input.onPhase?.('manager_starting', 'Switching to the installed Kun runtime...')
        }
      }
    })
    desktopProcessStack.assertCanStart()
    mainState.activeServiceManager = serviceManager
    logInfo('startup', 'Application-owned Service Manager started.', {
      pid: serviceManager.discovery.pid,
      instanceId: serviceManager.discovery.instanceId.slice(0, 12),
      serviceVersion: serviceManager.discovery.serviceVersion,
      buildId: serviceManager.discovery.buildId?.slice(0, 12)
    })
    // Main still hosts a handful of legacy model consumers. Point their
    // Registry/credential projection at the exact Manager-owned data plane used
    // by both Runtime flavors; a process-local AtomicJson fallback would bypass
    // durable credential fences and race Runtime OAuth refreshes.
    configureKunManagerDataPlaneForCurrentProcess(serviceManager)
    const sharedSettingsBackend = new ManagerRevisionedDocumentClient(serviceManager, 'settings')
    const sharedClientStateDocument = new ManagerRevisionedDocumentClient(serviceManager, 'client-state')
    // The renderer syncs shared client state on a short interval. Keep the last
    // parsed snapshot and ask the Manager only whether its etag changed.
    let sharedClientStateCache: {
      etag: string
      revision: number
      value: ReturnType<typeof parseSharedClientState>
    } | null = null
    ipcMain.handle('shared-client-state:get', async (event) => {
      assertTrustedWorkbenchSender(event, () => mainState.mainWindow)
      const snapshot = await sharedClientStateDocument.readIfChanged(sharedClientStateCache?.etag)
      if ('unchanged' in snapshot && sharedClientStateCache) {
        sharedClientStateCache.revision = snapshot.revision
        return { revision: snapshot.revision, value: sharedClientStateCache.value }
      }
      const full = 'unchanged' in snapshot ? await sharedClientStateDocument.read() : snapshot
      const value = parseSharedClientState(full.value)
      sharedClientStateCache = full.etag ? { etag: full.etag, revision: full.revision, value } : null
      return { revision: full.revision, value }
    })
    ipcMain.handle('shared-client-state:put', async (event, input: unknown) => {
      assertTrustedWorkbenchSender(event, () => mainState.mainWindow)
      const parsed = parseSharedClientStateWrite(input)
      const committed = await sharedClientStateDocument.write(
        parsed.expectedRevision,
        `${JSON.stringify(parsed.entries, null, 2)}\n`
      )
      sharedClientStateCache = null
      return {
        revision: committed.revision,
        value: parsed.entries
      }
    })
    const credentialMigration = mainState.canonicalRuntimeMigration?.status === 'blocked'
      ? undefined
      : new LegacyProviderSettingsMigrationCoordinator()
    const withRegistryCredentials = (
      settings: AppSettingsV1,
      providerIds?: readonly string[],
      options?: { refreshOAuth?: boolean }
    ): Promise<AppSettingsV1> =>
      credentialMigration?.withRegistryCredentials(settings, providerIds, options) ??
      Promise.resolve(settings)
    const withStoredRegistryCredentials = (settings: AppSettingsV1): Promise<AppSettingsV1> =>
      withRegistryCredentials(settings, undefined, { refreshOAuth: false })
    mainState.store = credentialMigration
      ? new JsonSettingsStore(productionSettingsUserDataPath, {
          credentialMigration,
          documentBackend: sharedSettingsBackend
        })
      : new JsonSettingsStore(productionSettingsUserDataPath, {
          rejectPlaintextCredentials: mainState.canonicalRuntimeMigration?.status === 'blocked',
          documentBackend: sharedSettingsBackend
        })
    traceStartup('settings load:start')
    const initial = await mainState.store.load()
    syncNativeThemeSource(initial.theme)
    applyWindowsTitleBarOverlay(mainState.mainWindow, {
      theme: initial.theme,
      mini: isMiniWindowMode(mainState.mainWindow)
    })
    desktopProcessStack.assertCanStart()
    mainState.settledRuntimeSettings = initial
    desktopSessionPower.setEnabled(initial.appBehavior.remoteDesktopKeepAwake !== false)
    runtimeSupervisor.noteLatest(initial)
    syncDailyNotesGlobalShortcut(initial.keyboardShortcuts)
    mainState.disposeTrayQuotaIpc = registerTrayQuotaIpc({
      ipcMain,
      getWindow: () => mainState.trayQuotaWindow,
      list: async () => {
        const settings = await mainState.store.load()
        return requestRuntimeProviderQuotas((path, method) =>
          runtimeRequest(settings, path, { method })
        )
      },
      context: async () => {
        const settings = await mainState.store.load()
        return {
          locale: settings.locale,
          platform: process.platform === 'darwin'
            ? 'darwin'
            : process.platform === 'win32'
              ? 'win32'
              : 'linux',
          colorMode: settings.theme === 'dark' ||
            (settings.theme === 'system' && nativeTheme.shouldUseDarkColors)
            ? 'dark'
            : 'light',
          darkUiColors: normalizeDarkUiColors(settings.darkUiColors)
        }
      },
      action: (action) => {
        hideTrayQuotaPopover()
        if (action === 'new-chat') dispatchTrayAction({ type: 'new-chat' })
        else if (action === 'open-app') revealMainWindow()
      },
      openExternal: (url) => shell.openExternal(url)
    })
    const browserUseManager = configureBrowserUseHost({
      settings: initial,
      getMainWindow: () => mainState.mainWindow
    })
    configureComputerUseHost({ settings: initial })
    traceStartup('settings load:done')
    const extensionDescriptors = new ExtensionDescriptorResolver(async (path, method, body) => {
      const settings = await mainState.store.load()
      return runtimeRequest(settings, path, { method, body })
    })
    const registerExtensionProtocol = (targetProtocol: typeof protocol): void => {
      registerKunExtensionProtocol({
        protocol: targetProtocol,
        resolveDescriptor: (extensionId) => extensionDescriptors.resolveResourceDescriptor(extensionId),
        onDenied: ({ extensionId, code }) => {
          logWarn('extension-protocol', 'Denied extension resource request.', { extensionId, code })
        }
      })
    }
    registerExtensionProtocol(protocol)
    // Registered in main-ready before the window exists; see sharedWorkspacePreviewProtocols.
    const workspacePreviewProtocols = sharedWorkspacePreviewProtocols()

    const extensionProtocolForPartition = (partition: string) => session.fromPartition(partition).protocol
    const extensionMediaProtocols = new ExtensionMediaProtocolRegistry({
      sessions: extensionViewSessions,
      protocolForPartition: extensionProtocolForPartition,
      onDenied: ({ extensionId, sessionId, code }) => {
        logWarn('extension-media-protocol', 'Denied isolated View media request.', {
          extensionId,
          sessionId,
          code
        })
      }
    })
    const extensionViewProtocols = new ExtensionViewProtocolRegistry(
      extensionProtocolForPartition,
      ({ extensionId, code, sessionId }) => {
        logWarn('extension-protocol', 'Denied isolated View resource request.', {
          extensionId,
          code,
          sessionId
        })
      },
      extensionMediaProtocols
    )

    traceStartup('install webview guards:start')
    installDevPreviewWebviewGuards({
      viewProtocols: extensionViewProtocols
    })
    traceStartup('install webview guards:done')
    const extensionConsentTokens = new ExtensionConsentTokenService()
    mainState.protectedCredentialSurface = new ProtectedCredentialSurfaceController(
      resolveNamedPreloadPath(app.getAppPath(), 'extension-protected-surface')
    )
    mainState.protectedCredentialSurface.register()
    const protectedExtensionActions = new ProtectedExtensionActionService(
      extensionConsentTokens,
      async (binding, copy) => {
        const settings = await mainState.store.load()
        const prompt = localizeProtectedExtensionPrompt(binding, copy, settings.locale)
        const parent = mainState.mainWindow && !mainState.mainWindow.isDestroyed() ? mainState.mainWindow : undefined
        return mainState.protectedCredentialSurface!.promptConsent(parent ?? null, {
          ...prompt,
          extensionValue: `${binding.extensionId} ${binding.extensionVersion}`,
          operationValue: binding.operationKind,
          ...(binding.workspaceRoot ? { workspaceValue: binding.workspaceRoot } : {})
        })
      }
    )
    const extensionContentScripts = new ExtensionContentScriptController(extensionDescriptors, {
      deferReloadUntil: (frame) => nativeDialogCoordinator.deferUntilIdle(frame),
      onDiagnostic: (diagnostic) => {
        logWarn('extension-content-script', diagnostic.message, {
          code: diagnostic.code,
          extensionId: diagnostic.extensionId,
          extensionVersion: diagnostic.extensionVersion,
          contributionId: diagnostic.contributionId,
          workspaceScope: diagnostic.workspaceScope,
          at: diagnostic.at
        })
      }
    })
    setKunUnexpectedExitHandler(handleUnexpectedKunExit)
    mainState.appBehavior = initial.appBehavior
    syncLoginItemSettings(initial)
    mainState.logDir = resolveLogDirectory(app)
    configureLogger({
      dir: mainState.logDir,
      enabled: initial.log.enabled,
      retentionDays: initial.log.retentionDays
    })
    traceStartup('logger configured')
    syncTray(initial)
    let ownsDesktopBackgroundServices = false
    const startDesktopBackgroundServices = async (): Promise<void> => {
      desktopProcessStack.assertCanStart()
      if (mainState.scheduleRuntime || mainState.workflowRuntime || mainState.clawRuntime || mainState.telegramRuntime || mainState.daemonRuntime) return
      ownsDesktopBackgroundServices = true
      let settings = await mainState.store.load()
      desktopProcessStack.assertCanStart()
      await syncClawScheduleMcpConfig(settings, getClawScheduleMcpLaunchConfig()).catch((error) => {
        console.error('[claw-schedule-mcp] failed to sync config on desktop-host acquisition:', error)
      })
      // The MCP sync above may overlap a settings save while this host has no
      // controller yet. Reload before publishing the controller so an older
      // keep-awake snapshot cannot overwrite the committed preference.
      settings = await mainState.store.load()
      desktopProcessStack.assertCanStart()
      void runCheckpointCleanup(settings, { force: true, reason: 'startup' })
      syncCheckpointCleanupTimer(settings)
      mainState.powerSaveController = createPowerSaveController(powerSaveBlocker)
      mainState.powerSaveController.setAppKeepAwake(settings.appBehavior.keepAwake === true)
      desktopSessionPower.setEnabled(settings.appBehavior.remoteDesktopKeepAwake !== false)
      desktopSessionPower.setController(mainState.powerSaveController)
      mainState.scheduledSendPowerSave = new ScheduledSendPowerSaveMonitor({
        powerSaveController: mainState.powerSaveController,
        hasPendingScheduledTurns: async () => {
          const latest = mainState.settledRuntimeSettings ?? await mainState.store.load().catch(() => null)
          if (!latest) return false
          const status = await probeRuntimeScheduledTurnsStatus(latest)
          return Boolean(status && status.pendingThreadCount > 0)
        }
      })
      mainState.scheduledSendPowerSave.start()
      mainState.scheduleRuntime = createScheduleRuntime({
        store: mainState.store,
        withModelCredentials: withStoredRegistryCredentials,
        runtimeRequest,
        logError,
        powerSaveController: mainState.powerSaveController
      })
      mainState.scheduleRuntime.sync(settings)
      mainState.workflowRuntime = createWorkflowRuntime({
        store: mainState.store,
        withModelCredentials: withStoredRegistryCredentials,
        runtimeRequest,
        logError,
        powerSaveBlocker
      })
      mainState.workflowRuntime.sync(settings)
      mainState.telegramRuntime = createTelegramRuntime({
        store: mainState.store,
        logError,
        onInbound: (payload) => mainState.clawRuntime?.handleTelegramUpdate(payload)
      })
      mainState.clawRuntime = createClawRuntime({
        createPersonalIm: () => new PersonalAgentImService({ workflow: mainState.workflowRuntime ?? undefined, store: mainState.store, runtimeRequest, logError,
          sendWeixinBridgeMessage, secureStore: new ProtectedPersonalImStore(join(managerDataDir, 'personal-agent-im.enc')) }),
        store: mainState.store,
        runtimeRequest,
        logError,
        notifyChannelActivity: emitClawChannelActivity,
        sendWeixinBridgeMessage,
        resolveWeixinAccountUserId: getWeixinBridgeAccountUserId,
        telegramRuntime: mainState.telegramRuntime,
        createScheduledTaskFromText: (text, options) =>
          mainState.scheduleRuntime?.createScheduledTaskFromText(text, options) ?? Promise.resolve({ kind: 'noop' })
      })
      mainState.clawRuntime.sync(settings)
      mainState.telegramRuntime.sync(settings)
      mainState.daemonRuntime = createDaemonRuntime({
        store: mainState.store,
        logError,
        logDir: mainState.logDir,
        powerSaveController: mainState.powerSaveController ?? undefined,
        pushText: createDaemonPushText({
          store: mainState.store,
          logError,
          sendWeixinBridgeMessage
        })
      })
      mainState.daemonRuntime.sync(settings)
      syncWeixinBridgeRuntime(settings)
    }
    const stopDesktopBackgroundServices = async (): Promise<void> => {
      ownsDesktopBackgroundServices = false
      stopCheckpointCleanupTimer()
      const [schedule, workflow, claw, telegram, daemon, powerSaveController, scheduledSendPowerSave] = [
        mainState.scheduleRuntime,
        mainState.workflowRuntime,
        mainState.clawRuntime,
        mainState.telegramRuntime,
        mainState.daemonRuntime,
        mainState.powerSaveController,
        mainState.scheduledSendPowerSave
      ] as const
      mainState.scheduleRuntime = null
      mainState.workflowRuntime = null
      mainState.clawRuntime = null
      mainState.telegramRuntime = null
      mainState.daemonRuntime = null
      mainState.powerSaveController = null
      desktopSessionPower.setController(undefined)
      mainState.scheduledSendPowerSave = null
      scheduledSendPowerSave?.stop()
      const results = await Promise.allSettled([
        schedule?.stop(),
        workflow?.stop(),
        claw?.stop(),
        telegram?.stop(),
        daemon?.stop(),
        stopWeixinBridgeRuntime()
      ])
      powerSaveController?.reset()
      const failures = results.filter((result): result is PromiseRejectedResult => result.status === 'rejected')
      if (failures.length) throw new AggregateError(failures.map((result) => result.reason), 'Desktop services did not stop')
    }
    const createDesktopLeases = () => new ManagerResourceLeaseClient(serviceManager, appIdentity.runtimeFlavor, randomUUID())
    let desktopResourceLeases = createDesktopLeases()
    mainState.pauseDesktopServicesForManagerRecovery = stopDesktopBackgroundServices
    const maintainDesktopLeases = async () => {
      mainState.shutdownDesktopResourceLeases = async () => {
        await desktopResourceLeases.shutdown()
        await stopDesktopBackgroundServices()
      }
      await desktopResourceLeases.maintain({
        resource: 'desktop-background-services',
        onAcquired: startDesktopBackgroundServices,
        onLost: stopDesktopBackgroundServices
      })
      desktopProcessStack.assertCanStart()
      await desktopResourceLeases.maintain({
        resource: 'desktop-host',
        onAcquired: () => undefined,
        onLost: () => undefined
      })
      desktopProcessStack.assertCanStart()
    }
    mainState.resumeDesktopServicesForManagerRecovery = async () => {
      desktopProcessStack.assertCanStart()
      await desktopResourceLeases.shutdown()
      desktopResourceLeases = createDesktopLeases()
      await maintainDesktopLeases()
    }
    await maintainDesktopLeases()
    configureWeixinBridgeRuntimeContextProvider(async () => {
      const settings = await mainState.store.load()
      const channel = settings.claw.channels.find((item) => item.enabled && item.provider === 'weixin')
      return {
        webhookUrl: webhookUrl(settings),
        webhookSecret: settings.claw.im.secret,
        channelId: channel?.id ?? '',
        resolveLocalSendTarget: (channelId, conversationId) => {
          const targetChannel = settings.claw.channels.find(
            (item) => item.id === channelId && item.enabled && item.provider === 'weixin'
          )
          if (!targetChannel) {
            return { ok: false, code: 'channel_not_found', message: 'WeChat channel is missing or disabled.' }
          }
          const conversation = targetChannel.conversations.find((item) => item.id === conversationId)
          if (!conversation?.chatId.trim()) {
            return { ok: false, code: 'conversation_not_found', message: 'WeChat conversation is missing.' }
          }
          const credential = targetChannel.platformCredential
          if (credential?.kind !== 'weixin' || !credential.accountId.trim()) {
            return { ok: false, code: 'channel_not_configured', message: 'WeChat account is not configured.' }
          }
          return { ok: true, accountId: credential.accountId.trim(), to: conversation.chatId.trim() }
        }
      }
    })
    configureManagedWeixinBridgeUrlResolver(ensureWeixinBridgeRpcUrl)
    const { startDesktopPets } = await import('./pets/pet-service')
    await startDesktopPets({
      isFreshInstall: input.isFreshInstall === true,
      getVoiceInputAvailable: async () => isSpeechToTextConfigured(resolveKunSpeechToTextSettings(
        await withStoredRegistryCredentials(await mainState.store.load())
      ))
    })

  return {
    initial,
    serviceManager,
    withRegistryCredentials,
    browserUseManager,
    extensionDescriptors,
    workspacePreviewProtocols,
    extensionMediaProtocols,
    extensionViewProtocols,
    protectedExtensionActions,
    extensionContentScripts,
    credentialMigration,
    productionSettingsUserDataPath,
    ownsDesktopBackgroundServices: () => ownsDesktopBackgroundServices
  }
}
import { desktopProcessStack } from './runtime/desktop-process-stack'
