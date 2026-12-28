import { startPlanWorktreeSweeper } from './services/plan-worktree-sweeper'
import { registerArtProtocol } from './art-assets/protocol'
import { registerPetAssetProtocol } from './pets/pet-protocol'
import { sharedWorkspacePreviewProtocols } from './services/workspace-preview-protocol'
import { monitorManagerStorage, storageWarningText } from './runtime/manager-storage-warning'
import { displayNotification } from './notification-display'
import { app, dialog, Notification, protocol, type BrowserWindow } from 'electron'
import { shouldStartHidden } from './desktop-behavior'
import { shouldRegisterKunProtocol } from './app-identity'
import { disposeProxyAgents } from './proxy-fetch'
import { maybePromptCliInstall } from './cli-install-service'
import { managedKunHostCanAutoStart } from './managed-runtime-startup-policy'
import { kunRuntimeAdapter } from './runtime/kun-adapter'
import { configureLogger, logError, logInfo, pruneOnStartup, logWarn } from './logger'
import {
  appIdentity,
  mainState,
  nativeDialogCoordinator,
  runningClawScheduleMcpServer,
  traceStartup
} from './main-app-context'
import {
  loadGuiUpdaterModule,
  stopManagedRuntimes,
  runtimeShutdown
} from './main-lifecycle'
import {
  assertCanonicalRuntimeMigrationReady,
  createStartupKunHandoffRecovery,
  shutdownActiveServiceManagerForUpdate,
  startPreservedHistoryAudit
} from './main-migrations'
import {
  applyManagedRuntimeSettingsHot,
  publishRuntimeSettingsSyncStatus
} from './main-runtime-settings'
import {
  desktopRuntimeIdleController,
  runtimeSupervisor,
  scheduleRuntimeMigrationHistoryVerification
} from './main-runtime-health'
import {
  recoverDesktopManagerAfterExit,
  ensureKunServeFreshOnStartup,
  ensureRuntime,
  prepareGuiRuntimeForStartupRetry,
  reconcileBundledRuntimeAfterInstall
} from './main-runtime-startup'
import {
  createStartupSettingsApply,
  runPostWindowRuntimeStartup
} from './main-runtime-startup-flow'
import { startWindowFirstStartup } from './main-startup-orchestrator'
import { createWindow } from './main-window'
import { MainWindowActivationCoordinator } from './main-window-activation'
import { acceptWidgetAppLaunch, hasPendingWidgetLaunch, widgetAppRuntimeReady, widgetAppStartup } from './widget-apps/activation'
import { widgetAppFromArg } from '../shared/widget-apps'
import { initializeWindowShell } from './main-ready-shell'
import { registerShellIpc } from './main-ready-ipc'
import { revealMainWindow, syncTray } from './main-tray'
import { resolveLogDirectory } from './main-paths'
import { isKunAccountReturnLink } from './kun-account/config'
import { showStartupFailureWindow } from './startup-failure-window'
import { sanitizeStartupFailureMessage } from './startup-failure-content'
import {
  captureDesktopInstanceIdentity,
  decideDesktopInstanceLock,
  formatDesktopInstanceConflictMessage,
  readDesktopInstanceIdentity,
  writeDesktopInstanceIdentity
} from './desktop-instance-identity'
import { resolveManagedRuntimeStartupTarget } from './runtime/managed-runtime-startup-attach'
import { join, resolve } from 'node:path'
import { homedir } from 'node:os'
import { detectAnalyticsInstallation } from './product-analytics/storage'
import { settingsReadCandidates } from './settings-file-paths'
import { attachModelsDevDiskCache } from './models-dev-catalog'
import { recoverUpdateBeforeRuntimeStart } from './update-bootstrap-recovery'
import { installHostPowerRecovery } from './host-power-recovery'
import { desktopProcessStack } from './runtime/desktop-process-stack'
import {
  findProviderImportLinkArg,
  stageProviderImportLink,
  type StagedProviderImportLink
} from './provider-import-link'

export function startMainApp(): Promise<void> {
  // The full IPC surface and the Service Manager graph are large modules. Both
  // are imported after the window shell exists so their evaluation cannot
  // delay the first paint; the IPC chunk load starts at window creation and
  // overlaps service initialization.
  let mainIpcModule: Promise<typeof import('./main-ready-ipc-full')> | null = null
  const loadMainIpcModule = (): Promise<typeof import('./main-ready-ipc-full')> =>
    (mainIpcModule ??= import('./main-ready-ipc-full'))

  mainState.createWindow = createWindow
  mainState.ensureRuntime = ensureRuntime
  mainState.assertCanonicalRuntimeMigrationReady = assertCanonicalRuntimeMigrationReady
  mainState.shutdownActiveServiceManagerForUpdate = shutdownActiveServiceManagerForUpdate
  mainState.stopDesktopServicesForRecovery = stopManagedRuntimes
  desktopProcessStack.setManagerExitHandler(() => {
    void recoverDesktopManagerAfterExit().catch((error) => {
      logWarn('manager-recovery', 'Application data service recovery failed.', {
        message: error instanceof Error ? error.message : String(error)
      })
    })
  })

  try {
    mainState.logDir = resolveLogDirectory(app)
    configureLogger({ dir: mainState.logDir, enabled: true })
    logInfo('startup', 'Desktop startup entered.', {
      platform: process.platform,
      packaged: app.isPackaged,
      appVersion: app.getVersion(),
      executablePath: process.execPath,
      appPath: app.getAppPath()
    })
  } catch (error) {
    console.warn('[kun-gui] failed to configure bootstrap startup logging:', error)
  }

  const activation = new MainWindowActivationCoordinator(
    () => mainState.mainWindow,
    revealMainWindow
  )

  // kun://import deep links. The staged draft is delivered to the
  // workbench; the key itself stays staged in this process until the user
  // confirms through the commit IPC.
  let stagedImportLink: StagedProviderImportLink | null = null
  const deliverImportLink = (window: BrowserWindow | null): void => {
    if (!window || !stagedImportLink) return
    const staged = stagedImportLink
    const send = (): void => {
      stagedImportLink = null
      if (!window.isDestroyed()) window.webContents.send('provider:import-link', staged)
    }
    if (window.webContents.isLoadingMainFrame()) {
      window.webContents.once('did-finish-load', send)
    } else {
      send()
    }
  }
  const onImportLink = (raw: string): void => {
    // "Back to Kun" on the account sign-in result page: macOS will not let a
    // background app take focus, so the browser hands it back explicitly.
    if (isKunAccountReturnLink(raw)) {
      activation.requestReveal()
      return
    }
    const staged = stageProviderImportLink(raw)
    if (!staged.ok) {
      logWarn('provider-import-link', 'Rejected kun:// import link.', { message: staged.message })
      return
    }
    stagedImportLink = staged.staged
    activation.requestReveal()
    deliverImportLink(mainState.mainWindow)
  }
  // Only packaged builds claim the scheme: a dev instance must not steal
  // kun:// links from the installed app. `KUN_DEV_REGISTER_PROTOCOL=1`
  // opts a dev build back in. Isolated smoke and KunDive acceptance builds
  // must never replace the user's global protocol association.
  if (shouldRegisterKunProtocol(appIdentity, app.isPackaged)) {
    if (!app.isPackaged && process.defaultApp && process.argv[1]) {
      app.setAsDefaultProtocolClient('kun', process.execPath, [resolve(process.argv[1])])
    } else {
      app.setAsDefaultProtocolClient('kun')
    }
  }
  app.on('open-url', (event, url) => {
    event.preventDefault()
    if (widgetAppFromArg(url)) return
    onImportLink(url)
  })
  app.on('second-instance', (_event, argv, _cwd, data) => {
    if (data && typeof data === 'object' && 'widgetLaunchUrl' in data &&
        typeof data.widgetLaunchUrl === 'string' && acceptWidgetAppLaunch(data.widgetLaunchUrl)) return
    if (argv.some(acceptWidgetAppLaunch)) return
    activation.requestReveal()
    const link = findProviderImportLinkArg(argv)
    if (link) onImportLink(link)
  })
  // Windows/Linux cold starts pass the link in this process's own argv.
  const coldStartLink = findProviderImportLinkArg(process.argv)
  process.argv.some(acceptWidgetAppLaunch)
  if (coldStartLink) onImportLink(coldStartLink)

  const handleStartupFailure = async (error: unknown): Promise<void> => {
    if (runtimeShutdown.isQuitInProgress) return
    runtimeSupervisor.setManagedRuntimeExpected(false)
    desktopProcessStack.beginStop()
    await stopManagedRuntimes().catch((cleanupError) => {
      logWarn('startup', 'Failed startup resource cleanup was incomplete.', {
        message: cleanupError instanceof Error ? cleanupError.message : String(cleanupError)
      })
    })
    const message = sanitizeStartupFailureMessage(error)
    if (!mainState.startupState.isReady()) {
      try {
        mainState.startupState.transition('recovery_required', message)
      } catch {
        // Keep the recovery path total even if a test or future caller reaches
        // failure from an unexpected state.
      }
    }
    const earlyWindow = mainState.mainWindow
    console.error('[kun-gui] startup failed:', message)
    logError('startup', 'Desktop startup failed.', {
      platform: process.platform,
      packaged: app.isPackaged,
      message
    })
    const recoverHandoff = createStartupKunHandoffRecovery(error)
    const recoveryWindow = showStartupFailureWindow(
      error,
      mainState.logDir,
      {
        ...(recoverHandoff ? { recoverHandoff } : {}),
        recoverRetry: (signal) => prepareGuiRuntimeForStartupRetry(error, signal),
        replaceWindow: earlyWindow
      }
    )
    if (recoveryWindow) {
      mainState.mainWindow = recoveryWindow
      recoveryWindow.on('closed', () => {
        if (mainState.mainWindow === recoveryWindow) mainState.mainWindow = null
      })
      activation.windowAvailable()
    }
  }

  const createWorkbenchWindow = (options: {
    suppressInitialShow?: boolean
    useSystemTitleBar?: boolean
  } = {}): void => {
    createWindow(options)
    const window = mainState.mainWindow as BrowserWindow | null
    if (!window) return
    const publishState = (): void => {
      mainState.startupState.publish()
      deliverImportLink(window)
    }
    if (window.webContents.isLoadingMainFrame()) {
      window.webContents.once('did-finish-load', publishState)
    } else {
      publishState()
    }
  }

  return app.whenReady().then(async () => {
    traceStartup('app.whenReady:start')
    registerArtProtocol(protocol)
    registerPetAssetProtocol(protocol)
    sharedWorkspacePreviewProtocols().register(protocol)
    // Capture this before Chromium storage, migrations, or the Manager create
    // data. A development profile still shares the production installation.
    // Only the services phase consumes the result, so detection runs in
    // parallel with window creation instead of blocking it.
    const installation = detectAnalyticsInstallation(app.getPath('userData'), join(homedir(), '.kun'), [
      join(homedir(), '.deepseekgui'),
      ...settingsReadCandidates(join(app.getPath('appData'), 'Kun'))
    ])
    if (!runningClawScheduleMcpServer) publishDesktopInstanceIdentity()
    const disposeHostPowerRecovery = installHostPowerRecovery()
    app.once('before-quit', disposeHostPowerRecovery)
    app.once('before-quit', monitorManagerStorage(
      () => mainState.activeServiceManager?.discovery,
      async (kind, free) => {
        const locale = mainState.settledRuntimeSettings?.locale || app.getLocale()
        const message = storageWarningText(kind, locale.startsWith('zh'), free)
        logWarn('manager-storage', message)
        const zh = locale.startsWith('zh')
        const openStorage = () => {
          revealMainWindow()
          const window = mainState.mainWindow
          if (window && !window.isDestroyed()) window.webContents.send('storage-cleanup:notice-clicked')
        }
        if (Notification.isSupported()) {
          const notification = new Notification({ title: zh ? 'Kun · 存储与清理' : 'Kun · Storage', body: message })
          notification.on('click', openStorage)
          if ((await displayNotification(notification)).ok) return
        }
        const { response } = await dialog.showMessageBox({
          type: 'warning', title: 'Kun', message, cancelId: 1,
          buttons: zh ? ['管理存储', '稍后'] : ['Manage storage', 'Later']
        })
        if (response === 0) openStorage()
      }
    ))
    app.once('before-quit', () => disposeProxyAgents())
    app.once('before-quit', startPlanWorktreeSweeper())
    if (await recoverUpdateBeforeRuntimeStart()) return

    const startup = await startWindowFirstStartup({
      initializeShell: initializeWindowShell,
      registerShellIpc,
      transitionShellReady: () => mainState.startupState.transition('shell_ready'),
      createWindow: (settings) => {
        widgetAppStartup.launcherOnly = hasPendingWidgetLaunch()
        // Warm the IPC chunk while the window draws; registration itself waits
        // for the services it closes over.
        void loadMainIpcModule().catch(() => undefined)
        createWorkbenchWindow({
          suppressInitialShow: widgetAppStartup.launcherOnly || shouldStartHidden(settings),
          useSystemTitleBar: settings.appBehavior.useSystemTitleBar
        })
        traceStartup('createWindow:returned')
      },
      windowAvailable: () => activation.windowAvailable(),
      syncTray,
      startBackground: async (shell) => {
        mainState.startupState.transition('services_starting', 'Preparing the desktop-owned Kun Runtime...')
        const [{ initializeMainServices }, isFreshInstall] = await Promise.all([
          import('./main-ready-services'),
          installation
        ])
        return initializeMainServices({
          productionSettingsPath: shell.productionSettingsPath,
          isFreshInstall: isFreshInstall === 'fresh',
          onPhase: (phase, detail) => {
            try {
              mainState.startupState.transition(phase, detail)
            } catch {
              // A later phase may already have been published; keep the latest.
            }
          }
        })
      }
    })
    if (!startup?.background) return

    const { initial } = startup.background
    // Already warm from window creation; awaiting here only covers a slow disk.
    const { registerMainIpc } = await loadMainIpcModule()
    registerMainIpc(startup.background)

    void pruneOnStartup().catch((err) => {
      console.warn('[kun-gui] prune logs:', err)
    })

    // Persist the models.dev catalog across restarts so provider metadata is
    // available immediately and offline launches reuse the last fetch.
    attachModelsDevDiskCache(join(app.getPath('userData'), 'cache', 'models-dev.json'))
    // Runtime owns public catalog warming and derived pricing; startup never
    // writes automatic prices into user model profiles.

    await runPostWindowRuntimeStartup(initial, {
      startupState: mainState.startupState,
      finishStartup: () => desktopProcessStack.finishStartup(),
      onReady: (runtimeConnected) => {
        widgetAppRuntimeReady()
        startPreservedHistoryAudit()
        if (runtimeConnected) scheduleRuntimeMigrationHistoryVerification()
        if (desktopRuntimeIdleController.isEnabled()) {
          app.on('browser-window-created', () => desktopRuntimeIdleController.noteActivity())
          app.on('browser-window-focus', () => {
            void desktopRuntimeIdleController.wakeIfHibernated('window-focus')
          })
          desktopRuntimeIdleController.start()
        }
      },
      reconcileBundledRuntimeAfterInstall,
      resolveManagedRuntimeStartupTarget,
      managedKunHostCanAutoStart,
      ensureKunServeFreshOnStartup,
      resolveRuntimeConnection: (settings) => kunRuntimeAdapter.resolveConnection(settings),
      enqueueStartupSettingsApply: (settings) => createStartupSettingsApply(settings, {
        runtimeSupervisor,
        settledRuntimeSettings: mainState.settledRuntimeSettings,
        applyManagedRuntimeSettingsHot,
        settingsSync: {
          current: () => mainState.runtimeSettingsSyncStatus,
          publish: publishRuntimeSettingsSyncStatus
        },
        logWarn
      }),
      loadGuiUpdaterModule,
      showCliInstallPrompt: () => maybePromptCliInstall(() => mainState.mainWindow, initial, nativeDialogCoordinator),
      logWarn
    })

    app.on('activate', () => {
      if (runtimeShutdown.isQuitInProgress) return
      if (!mainState.startupState.isReady()) {
        activation.requestReveal()
        return
      }
      if (!mainState.mainWindow || mainState.mainWindow.isDestroyed()) createWorkbenchWindow()
      else revealMainWindow()
      void desktopRuntimeIdleController.wakeIfHibernated('app-activate')
    })
  }).catch(handleStartupFailure)
}

function currentDesktopInstanceIdentity() {
  return captureDesktopInstanceIdentity({
    pid: process.pid,
    execPath: process.execPath,
    appPath: app.getAppPath(),
    appVersion: app.getVersion()
  })
}

function publishDesktopInstanceIdentity(): void {
  try {
    writeDesktopInstanceIdentity(app.getPath('userData'), currentDesktopInstanceIdentity())
  } catch (error) {
    logWarn('startup', 'Failed to record desktop instance identity.', {
      message: error instanceof Error ? error.message : String(error)
    })
  }
}

export async function exitSecondaryDesktopInstance(): Promise<void> {
  try {
    const current = currentDesktopInstanceIdentity()
    const recorded = readDesktopInstanceIdentity(app.getPath('userData'))
    const decision = decideDesktopInstanceLock(current, recorded)
    if (decision.action === 'conflict') {
      await app.whenReady()
      await dialog.showMessageBox({
        type: 'warning',
        title: 'Kun is already running',
        message: 'Kun is already running from a different app.',
        detail: formatDesktopInstanceConflictMessage(decision.current, decision.recorded),
        buttons: ['OK']
      })
    }
  } catch (error) {
    logWarn('startup', 'Failed to explain a conflicting Kun instance.', {
      message: error instanceof Error ? error.message : String(error)
    })
  } finally {
    // The primary received the activation. No owned services or shutdown barrier exist here.
    app.exit(0)
  }
}
