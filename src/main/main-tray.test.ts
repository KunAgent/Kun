import { beforeEach, describe, expect, it, vi } from 'vitest'
import { app, dialog } from 'electron'

const state = vi.hoisted(() => {
  class FakeTray {
    readonly destroy = vi.fn()
    readonly isDestroyed = vi.fn(() => false)
    readonly on = vi.fn()
    readonly setToolTip = vi.fn()
    readonly setContextMenu = vi.fn()
    readonly getBounds = vi.fn()
    readonly popUpContextMenu = vi.fn()

    constructor(_image: unknown) {
      state.createdTrays.push(this)
    }
  }

  const state = { createdTrays: [] as FakeTray[] }
  return { FakeTray, ...state }
})

vi.mock('electron', () => ({
  app: { quit: vi.fn(), getAppPath: () => '/app' },
  BrowserWindow: class {},
  dialog: { showMessageBox: vi.fn() },
  Menu: { buildFromTemplate: vi.fn(() => ({})) },
  nativeImage: { createEmpty: vi.fn(() => ({ isEmpty: () => true })) },
  Notification: { isSupported: vi.fn() },
  screen: { getCursorScreenPoint: vi.fn(), getDisplayMatching: vi.fn() },
  Tray: state.FakeTray
}))

vi.mock('./app-icon', () => ({
  notificationIconOptions: vi.fn(),
  pickTrayIcon: vi.fn(() => ({ isEmpty: () => false })),
  prepareTrayIcon: vi.fn((icon) => icon)
}))
vi.mock('./tray-session-menu', () => ({
  buildTrayMenuTemplate: vi.fn(() => []),
  parseTrayThreads: vi.fn(() => [])
}))
vi.mock('./tray-quota-position', () => ({
  resolveTrayQuotaAnchorBounds: vi.fn(),
  resolveTrayQuotaPopoverPosition: vi.fn()
}))
vi.mock('./tray-quota-window-options', () => ({
  resolveTrayQuotaWindowPlatformOptions: vi.fn(),
  resolveTrayQuotaWorkspaceOptions: vi.fn()
}))
vi.mock('./desktop-behavior', () => ({ syncLoginItemSettings: vi.fn() }))
vi.mock('./main-paths', () => ({ resolveNamedPreloadPath: vi.fn() }))
vi.mock('./runtime/kun-adapter', () => ({
  getRuntimeBaseUrlForSettings: vi.fn(),
  kunRuntimeAdapter: { resolveConnection: vi.fn() },
  runtimeAuthHeaders: vi.fn()
}))
vi.mock('./logger', () => ({ logError: vi.fn(), logWarn: vi.fn() }))
vi.mock('./window-close-behavior', () => ({ resolveMainWindowCloseDecision: vi.fn() }))
vi.mock('./notification-preferences', () => ({ turnCompleteNotificationDisabledReason: vi.fn() }))
vi.mock('./main-lifecycle', () => ({ runtimeShutdown: { requestQuit: vi.fn() } }))
vi.mock('./app-quit-signal', () => ({
  notifyApplicationQuitting: vi.fn(),
  throwIfApplicationQuitting: vi.fn()
}))
vi.mock('./main-app-context', () => ({
  __dirname: '/tmp',
  appEnvironment: { appName: 'Kun', flavor: 'development' },
  appIcon: { isEmpty: () => false },
  developmentRendererUrl: () => undefined,
  mainState: {
    appBehavior: {}, tray: null, trayAvailable: false, trayMenu: null, trayMenuOpenPromise: null,
    trayQuotaWindow: null, trayQuotaWindowReady: null, trayQuotaToggleGeneration: 0,
    closeWindowPromptOpen: false, settledRuntimeSettings: null,
    mainWindow: null, createWindow: vi.fn(), store: { load: vi.fn(), patch: vi.fn() }
  },
  nativeDialogCoordinator: { run: vi.fn((_wc, fn: () => unknown) => fn()) },
  trayIcon: { isEmpty: () => false }
}))

import { mainState, nativeDialogCoordinator } from './main-app-context'
import { runtimeShutdown } from './main-lifecycle'
import { notifyApplicationQuitting } from './app-quit-signal'
import {
  handleMainWindowClose,
  hideTrayQuotaPopover,
  resetHiddenToTrayNoticeForTests,
  syncTray,
  TRAY_QUOTA_IDLE_DESTROY_MS
} from './main-tray'
import { buildTrayMenuTemplate } from './tray-session-menu'
import { resolveMainWindowCloseDecision } from './window-close-behavior'

function settings(closeAction: 'ask' | 'tray' | 'quit') {
  return { locale: 'en', appBehavior: { closeAction } } as never
}

describe('syncTray', () => {
  beforeEach(() => {
    state.createdTrays.length = 0
    mainState.tray = null
    mainState.trayAvailable = false
    mainState.trayMenu = null
    mainState.trayQuotaWindow = null
    mainState.trayQuotaWindowReady = null
    mainState.trayQuotaToggleGeneration = 0
    mainState.closeWindowPromptOpen = false
    mainState.settledRuntimeSettings = null
    resetHiddenToTrayNoticeForTests()
    vi.mocked(app.quit).mockClear()
    vi.mocked(dialog.showMessageBox).mockReset()
    vi.mocked(mainState.store.load).mockReset()
    vi.mocked(mainState.store.patch).mockReset()
    vi.mocked(nativeDialogCoordinator.run).mockImplementation((_wc, fn: () => unknown) => fn() as never)
    vi.mocked(runtimeShutdown.requestQuit).mockClear()
    vi.mocked(notifyApplicationQuitting).mockClear()
    vi.mocked(resolveMainWindowCloseDecision).mockReset()
  })

  it('enters the real quit barrier for a saved quit close action', () => {
    vi.mocked(resolveMainWindowCloseDecision).mockReturnValue('quit-app')
    const event = { preventDefault: vi.fn() }
    const window = { isDestroyed: () => false, hide: vi.fn() }

    handleMainWindowClose(window as never, event as never)

    expect(event.preventDefault).toHaveBeenCalledOnce()
    expect(notifyApplicationQuitting).toHaveBeenCalledWith(window)
    expect(app.quit).toHaveBeenCalledOnce()
  })

  it('hides the main window and tray popover without quitting for a saved tray close action', () => {
    vi.mocked(resolveMainWindowCloseDecision).mockReturnValue('hide-to-tray')
    const quotaWindow = {
      isDestroyed: () => false,
      isVisible: () => true,
      hide: vi.fn(),
      destroy: vi.fn(),
      webContents: { isDevToolsOpened: () => false }
    }
    mainState.trayQuotaWindow = quotaWindow as never
    const event = { preventDefault: vi.fn() }
    const window = { isDestroyed: () => false, hide: vi.fn() }

    handleMainWindowClose(window as never, event as never)

    expect(event.preventDefault).toHaveBeenCalledOnce()
    expect(quotaWindow.hide).toHaveBeenCalledOnce()
    expect(window.hide).toHaveBeenCalledOnce()
    expect(notifyApplicationQuitting).not.toHaveBeenCalled()
    expect(app.quit).not.toHaveBeenCalled()
  })

  it('prompts on ask close action, remembers tray choice, and hides to tray', async () => {
    vi.mocked(resolveMainWindowCloseDecision).mockReturnValue('prompt')
    mainState.trayAvailable = true
    vi.mocked(mainState.store.load).mockResolvedValueOnce(settings('ask'))
    vi.mocked(mainState.store.patch).mockResolvedValueOnce(settings('tray'))
    vi.mocked(dialog.showMessageBox).mockResolvedValueOnce({ response: 0, checkboxChecked: true })
    const event = { preventDefault: vi.fn() }
    const window = { isDestroyed: () => false, hide: vi.fn(), webContents: {} }

    handleMainWindowClose(window as never, event as never)
    await vi.waitFor(() => {
      expect(window.hide).toHaveBeenCalledOnce()
    })

    expect(event.preventDefault).toHaveBeenCalledOnce()
    expect(mainState.store.patch).toHaveBeenCalledWith({ appBehavior: { closeAction: 'tray' } })
    expect(app.quit).not.toHaveBeenCalled()
    expect(mainState.closeWindowPromptOpen).toBe(false)
  })

  it('prompts on ask close action, remembers quit choice, and triggers real quit', async () => {
    vi.mocked(resolveMainWindowCloseDecision).mockReturnValue('prompt')
    mainState.trayAvailable = true
    vi.mocked(mainState.store.load).mockResolvedValueOnce(settings('ask'))
    vi.mocked(mainState.store.patch).mockResolvedValueOnce(settings('quit'))
    vi.mocked(dialog.showMessageBox).mockResolvedValueOnce({ response: 1, checkboxChecked: true })
    const event = { preventDefault: vi.fn() }
    const window = { isDestroyed: () => false, hide: vi.fn(), webContents: {} }

    handleMainWindowClose(window as never, event as never)
    await vi.waitFor(() => {
      expect(app.quit).toHaveBeenCalledOnce()
    })

    expect(mainState.store.patch).toHaveBeenCalledWith({ appBehavior: { closeAction: 'quit' } })
    expect(notifyApplicationQuitting).toHaveBeenCalledWith(window)
    expect(mainState.closeWindowPromptOpen).toBe(false)
  })

  it('creates a quota tray entry when closing the window quits the app', () => {
    syncTray(settings('quit'))

    expect(state.createdTrays).toHaveLength(1)
    expect(mainState.tray).toBe(state.createdTrays[0])
    expect(mainState.trayAvailable).toBe(true)
    expect(state.createdTrays[0].setToolTip).toHaveBeenCalledWith('Kun')
    expect(state.createdTrays[0].on).toHaveBeenCalledWith('click', expect.any(Function))
    expect(state.createdTrays[0].on).toHaveBeenCalledWith('double-click', expect.any(Function))
    expect(state.createdTrays[0].on).toHaveBeenCalledWith('right-click', expect.any(Function))
  })

  it('keeps the existing tray and quota popover through close-action changes', () => {
    syncTray(settings('tray'))
    const tray = state.createdTrays[0]
    const quotaWindow = {
      isDestroyed: () => false,
      destroy: vi.fn(),
      webContents: { isLoadingMainFrame: () => false, send: vi.fn() }
    }
    mainState.trayQuotaWindow = quotaWindow as never

    syncTray(settings('ask'))
    syncTray(settings('quit'))

    expect(mainState.tray).toBe(tray)
    expect(mainState.trayAvailable).toBe(true)
    expect(tray.destroy).not.toHaveBeenCalled()
    expect(quotaWindow.destroy).not.toHaveBeenCalled()
  })

  it('keeps daily notes accessible from the tray if recent sessions cannot be loaded', async () => {
    mainState.openDailyNotes = vi.fn(async () => undefined)
    syncTray(settings('quit'))
    const menu = mainState.trayMenu
    const tray = state.createdTrays[0]
    vi.mocked(mainState.store.load).mockRejectedValueOnce(new Error('offline'))
    const rightClick = tray.on.mock.calls.find(([event]) => event === 'right-click')![1]
    rightClick()
    await mainState.trayMenuOpenPromise
    expect(tray.popUpContextMenu).toHaveBeenCalledWith(menu)
    vi.mocked(buildTrayMenuTemplate).mock.lastCall![0].actions.openDailyNotes()
    expect(mainState.openDailyNotes).toHaveBeenCalledOnce()
  })

  it('destroys the hidden tray quota window after the idle delay', () => {
    vi.useFakeTimers()
    try {
      const quotaWindow = {
        isDestroyed: () => false,
        isVisible: () => false,
        hide: vi.fn(),
        destroy: vi.fn(),
        webContents: { isDevToolsOpened: () => false }
      }
      mainState.trayQuotaWindow = quotaWindow as never

      hideTrayQuotaPopover()
      expect(quotaWindow.hide).toHaveBeenCalledOnce()
      vi.advanceTimersByTime(TRAY_QUOTA_IDLE_DESTROY_MS - 1)
      expect(quotaWindow.destroy).not.toHaveBeenCalled()

      vi.advanceTimersByTime(1)
      expect(quotaWindow.destroy).toHaveBeenCalledOnce()
      expect(mainState.trayQuotaWindow).toBeNull()
    } finally {
      vi.useRealTimers()
    }
  })
})
