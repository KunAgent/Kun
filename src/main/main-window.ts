import { app, BrowserWindow, nativeTheme } from 'electron'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { reloadRenderer } from './dev-renderer-cache'
import { resolveNamedPreloadPath } from './main-paths'
import {
  MAIN_WINDOW_RENDERER_RECOVERY_DELAY_MS,
  MAIN_WINDOW_RENDERER_RECOVERY_MAX_ATTEMPTS,
  MAIN_WINDOW_RENDERER_RECOVERY_WINDOW_MS,
  MainWindowRendererRecoveryBudget,
  shouldRecoverMainFrameLoad,
  shouldRecoverRendererProcess
} from './main-window-renderer-recovery'
import { logError, logInfo, logWarn } from './logger'
import { appWindowTitleForFlavor } from '../shared/app-environment'
import { resolveDesktopTitleBarMode, usesWindowsFusedTitleBar } from '../shared/desktop-title-bar'
import {
  applyWindowsTitleBarOverlay,
  isWindowsOverlayDarkTheme,
  resolveWindowsTitleBarOverlay
} from './windows-title-bar-overlay'
import { isMiniWindowMode } from './window-mini-mode'
import {
  __dirname,
  appEnvironment,
  appIcon,
  developmentRendererUrl,
  mainState,
  traceStartup
} from './main-app-context'
import { isAppQuitInProgress } from './main-lifecycle'
import { attachDesktopPetWindow } from './pets/pet-service'
import {
  handleMainWindowClose,
  showRendererContextMenu
} from './main-tray'
import { runtimeSupervisor } from './main-runtime-health'
import {
  isTrustedRendererSurfaceUrl,
  type RendererSurface
} from './renderer-trust-policy'

export function trustedWorkbenchRendererUrl(): string {
  return developmentRendererUrl() ?? pathToFileURL(join(__dirname, '../renderer/index.html')).href
}

const WORKSPACE_PREVIEW_URL_PREFIX = 'kun-workspace-preview:'

function sameDocumentUrl(candidate: string, current: string): boolean {
  try {
    const nextUrl = new URL(candidate)
    const currentUrl = new URL(current)
    nextUrl.hash = ''
    currentUrl.hash = ''
    return nextUrl.href === currentUrl.href
  } catch {
    return false
  }
}

export function hardenTrustedRendererWindow(window: BrowserWindow, surface: RendererSurface): void {
  const trustedRendererUrl = trustedWorkbenchRendererUrl()
  window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
  const preventUntrustedNavigation = (event: Electron.Event, targetUrl: string): void => {
    if (!isTrustedRendererSurfaceUrl(targetUrl, trustedRendererUrl, surface)) {
      event.preventDefault()
    }
  }
  window.webContents.on('will-navigate', preventUntrustedNavigation)
  window.webContents.on('will-redirect', preventUntrustedNavigation)
  window.webContents.on('will-frame-navigate', (event) => {
    if (event.isMainFrame) {
      if (!isTrustedRendererSurfaceUrl(event.url, trustedRendererUrl, surface)) {
        event.preventDefault()
      }
      return
    }
    // Keep interactive HTML previews pinned to their leased document so inline
    // scripts cannot navigate the iframe to external sites or sibling pages.
    const frameUrl = event.frame?.url ?? ''
    if (frameUrl.startsWith(WORKSPACE_PREVIEW_URL_PREFIX)) {
      if (!sameDocumentUrl(event.url, frameUrl)) {
        event.preventDefault()
      }
    }
  })
}

export function createWindow(options: {
  suppressInitialShow?: boolean
  useSystemTitleBar?: boolean
} = {}): void {
  traceStartup('createWindow:start')
  const preloadPath = resolveNamedPreloadPath(app.getAppPath(), 'index')
  const desktopTitleBarMode = resolveDesktopTitleBarMode(
    process.platform,
    options.useSystemTitleBar === true
  )
  const usesCustomDesktopTitleBar = desktopTitleBarMode === 'custom'
  const usesWindowsOverlay = usesWindowsFusedTitleBar(process.platform, desktopTitleBarMode)
  const initialTheme = mainState.settledRuntimeSettings?.theme
  const windowTitle = appWindowTitleForFlavor(appEnvironment.flavor)
  const window = new BrowserWindow({
    width: 1280,
    height: 840,
    // Allow the normal workbench to reach the single-column layout without entering mini mode.
    minWidth: 360,
    minHeight: 640,
    title: windowTitle,
    icon: appIcon.isEmpty() ? undefined : appIcon,
    titleBarStyle: process.platform === 'darwin' ? 'hiddenInset' : usesCustomDesktopTitleBar ? 'hidden' : 'default',
    trafficLightPosition: process.platform === 'darwin' ? { x: 31, y: 22 } : undefined,
    ...(usesWindowsOverlay
      ? {
          titleBarOverlay: resolveWindowsTitleBarOverlay({
            isDark: isWindowsOverlayDarkTheme(initialTheme),
            mini: false
          })
        }
      : {}),
    // The sidebar ground is painted translucent over the native material; the
    // under-window material lets a faint, blurred trace of what is behind the
    // window through (the light sidebar material is nearly opaque). The
    // renderer drops the alpha when "reduce transparency" is on.
    ...(process.platform === 'darwin'
      ? { vibrancy: 'under-window' as const, visualEffectState: 'followWindow' as const, backgroundColor: '#00000000' }
      : {}),
    autoHideMenuBar: usesCustomDesktopTitleBar || process.platform === 'linux',
    show: false,
    webPreferences: {
      preload: preloadPath,
      contextIsolation: true,
      sandbox: true,
      webviewTag: true,
      // Pass the home dir to the sandboxed preload (it can't require node:os).
      additionalArguments: [
        `--kun-home-dir=${homedir()}`,
        ...(['darwin', 'win32'].includes(process.platform) ? [`--kundive-workbench=${encodeURIComponent(trustedWorkbenchRendererUrl())}`] : []),
        `--kun-app-environment=${encodeURIComponent(JSON.stringify(appEnvironment))}`,
        `--kun-desktop-title-bar-mode=${desktopTitleBarMode}`
      ]
    }
  })
  window.on('page-title-updated', (event) => {
    event.preventDefault()
    window.setTitle(windowTitle)
  })
  mainState.mainWindow = window
  attachDesktopPetWindow(window)
  hardenTrustedRendererWindow(window, 'workbench')
  mainState.bindExtensionMainWindow?.(window)
  if (usesCustomDesktopTitleBar) {
    window.setMenu(null)
    window.setMenuBarVisibility(false)
  }
  const recoveryBudget = new MainWindowRendererRecoveryBudget()
  let recoveryTimer: ReturnType<typeof setTimeout> | null = null
  let rendererProcessId = 0
  const scheduleRendererRecovery = (trigger: string, detail: unknown): void => {
    if (
      recoveryTimer ||
      isAppQuitInProgress() ||
      window.isDestroyed() ||
      window.webContents.isDestroyed()
    ) return

    const attempt = recoveryBudget.reserve()
    if (attempt === null) {
      logError('renderer', 'Automatic main-window recovery stopped after repeated failures.', {
        trigger,
        detail,
        maxAttempts: MAIN_WINDOW_RENDERER_RECOVERY_MAX_ATTEMPTS,
        windowMs: MAIN_WINDOW_RENDERER_RECOVERY_WINDOW_MS
      })
      return
    }

    logWarn('renderer', 'Scheduling a main-window reload after renderer failure.', {
      trigger,
      detail,
      attempt,
      maxAttempts: MAIN_WINDOW_RENDERER_RECOVERY_MAX_ATTEMPTS
    })
    recoveryTimer = setTimeout(() => {
      recoveryTimer = null
      if (
        isAppQuitInProgress() ||
        window.isDestroyed() ||
        window.webContents.isDestroyed()
      ) return
      logWarn('renderer', 'Reloading the main window after renderer failure.', {
        trigger,
        attempt
      })
      reloadRenderer(window.webContents, developmentRendererUrl())
    }, MAIN_WINDOW_RENDERER_RECOVERY_DELAY_MS)
    recoveryTimer.unref?.()
  }

  window.webContents.on('preload-error', (_event, preloadPath, error) => {
    const message = error instanceof Error ? error.message : String(error)
    console.error(`[kun-gui] failed to load preload ${preloadPath}:`, error)
    logError('preload', 'Failed to load preload script', { preloadPath, message })
  })
  window.webContents.on('render-process-gone', (_event, details) => {
    if (isAppQuitInProgress() || !shouldRecoverRendererProcess(details.reason)) return
    const detail = {
      reason: details.reason,
      exitCode: details.exitCode,
      rendererProcessId
    }
    console.error('[kun-gui] main renderer process exited unexpectedly:', detail)
    logError('renderer', 'Main renderer process exited unexpectedly.', detail)
    scheduleRendererRecovery('render-process-gone', detail)
  })
  window.webContents.on(
    'did-fail-load',
    (_event, errorCode, errorDescription, validatedURL, isMainFrame, frameProcessId) => {
      if (
        isAppQuitInProgress() ||
        !shouldRecoverMainFrameLoad(errorCode, isMainFrame)
      ) return
      const detail = {
        errorCode,
        errorDescription,
        validatedURL,
        frameProcessId
      }
      console.error('[kun-gui] main renderer failed to load:', detail)
      logError('renderer', 'Main renderer failed to load.', detail)
      scheduleRendererRecovery('did-fail-load', detail)
    }
  )
  window.webContents.on('unresponsive', () => {
    if (isAppQuitInProgress()) return
    logWarn('renderer', 'Main renderer became unresponsive.', { rendererProcessId })
  })
  window.webContents.on('responsive', () => {
    logInfo('renderer', `Main renderer became responsive again (pid=${rendererProcessId}).`)
  })
  window.webContents.on('context-menu', (event, params) => {
    event.preventDefault()
    if (window.isDestroyed()) return
    showRendererContextMenu(window, params)
  })
  const showWindow = (): void => {
    if (options.suppressInitialShow) return
    if (window.isDestroyed() || window.isVisible()) return
    window.show()
  }
  const isMac = process.platform === 'darwin'
  const suspendVisualEffects = (): void => {
    if (isMac && !window.isDestroyed()) window.setVibrancy(null)
  }
  const restoreVisualEffects = (): void => {
    if (isMac && !window.isDestroyed()) window.setVibrancy('under-window')
  }
  window.on('hide', suspendVisualEffects)
  window.on('minimize', suspendVisualEffects)
  window.on('show', restoreVisualEffects)
  window.on('restore', restoreVisualEffects)
  window.on('close', (event) => {
    if (window.isDestroyed()) return
    handleMainWindowClose(window, event)
  })
  const onNativeThemeUpdated = (): void => {
    if (!usesWindowsOverlay) return
    applyWindowsTitleBarOverlay(window, { mini: isMiniWindowMode(window) })
  }
  if (usesWindowsOverlay) {
    nativeTheme.on('updated', onNativeThemeUpdated)
  }
  window.on('closed', () => {
    if (usesWindowsOverlay) {
      nativeTheme.removeListener('updated', onNativeThemeUpdated)
    }
    if (recoveryTimer) {
      clearTimeout(recoveryTimer)
      recoveryTimer = null
    }
    if (mainState.mainWindow === window) mainState.mainWindow = null
  })
  const devUrl = developmentRendererUrl()
  traceStartup('createWindow:load', { devUrl: devUrl ?? 'file' })
  if (devUrl) {
    void window.loadURL(devUrl)
  } else {
    void window.loadFile(join(__dirname, '../renderer/index.html'))
  }
  window.once('ready-to-show', () => {
    traceStartup('window:ready-to-show')
    showWindow()
  })
  window.webContents.on('did-finish-load', () => {
    traceStartup('window:did-finish-load')
    rendererProcessId = window.webContents.getOSProcessId()
    if (runtimeSupervisor.lastStatus && !window.isDestroyed()) {
      window.webContents.send('runtime:status', runtimeSupervisor.lastStatus)
    }
    if (!window.isDestroyed()) {
      window.webContents.send('runtime:settings-sync-status', mainState.runtimeSettingsSyncStatus)
    }
    showWindow()
  })
  setTimeout(() => {
    traceStartup('window:fallback-show-timeout')
    showWindow()
  }, 1500)
}

export function createStorageRelocationWindow(): BrowserWindow {
  const window = new BrowserWindow({
    width: 760,
    height: 620,
    minWidth: 680,
    minHeight: 520,
    title: 'Kun Storage Migration',
    icon: appIcon.isEmpty() ? undefined : appIcon,
    autoHideMenuBar: true,
    show: false,
    webPreferences: {
      preload: resolveNamedPreloadPath(app.getAppPath(), 'storage-relocation-recovery'),
      contextIsolation: true,
      sandbox: true,
      webviewTag: false,
      additionalArguments: [
        `--kun-home-dir=${homedir()}`,
        `--kun-app-environment=${encodeURIComponent(JSON.stringify(appEnvironment))}`
      ]
    }
  })
  mainState.mainWindow = window
  window.setMenu(null)
  hardenTrustedRendererWindow(window, 'storage-relocation')
  window.on('closed', () => {
    if (mainState.mainWindow === window) mainState.mainWindow = null
  })
  const devUrl = developmentRendererUrl()
  if (devUrl) {
    const target = new URL(devUrl)
    target.searchParams.set('storageRelocation', '1')
    void window.loadURL(target.toString())
  } else {
    void window.loadFile(join(__dirname, '../renderer/index.html'), {
      query: { storageRelocation: '1' }
    })
  }
  window.once('ready-to-show', () => window.show())
  return window
}

export function createRuntimeDataRecoveryWindow(): BrowserWindow {
  const window = new BrowserWindow({
    width: 820,
    height: 700,
    minWidth: 700,
    minHeight: 560,
    title: 'Kun Runtime Data Recovery',
    icon: appIcon.isEmpty() ? undefined : appIcon,
    autoHideMenuBar: true,
    show: false,
    webPreferences: {
      preload: resolveNamedPreloadPath(app.getAppPath(), 'runtime-data-recovery'),
      contextIsolation: true,
      sandbox: true,
      webviewTag: false,
      additionalArguments: [
        `--kun-home-dir=${homedir()}`,
        `--kun-app-environment=${encodeURIComponent(JSON.stringify(appEnvironment))}`
      ]
    }
  })
  mainState.mainWindow = window
  window.setMenu(null)
  hardenTrustedRendererWindow(window, 'runtime-data-recovery')
  window.on('closed', () => {
    if (mainState.mainWindow === window) mainState.mainWindow = null
  })
  window.once('ready-to-show', () => window.show())
  return window
}

export async function loadRuntimeDataRecoveryWindow(window: BrowserWindow): Promise<void> {
  const devUrl = developmentRendererUrl()
  if (devUrl) {
    const target = new URL(devUrl)
    target.searchParams.set('runtimeMigrationRecovery', '1')
    await window.loadURL(target.toString())
    return
  }
  await window.loadFile(join(__dirname, '../renderer/index.html'), {
    query: { runtimeMigrationRecovery: '1' }
  })
}
