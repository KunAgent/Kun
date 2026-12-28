import {
  BrowserWindow,
  type IpcMain,
  type IpcMainInvokeEvent
} from 'electron'
import {
  BrowserUseControlInputSchema,
  BrowserUseDecisionInputSchema,
  BrowserUseMountInputSchema,
  BrowserUseNavigationInputSchema,
  BrowserUseZoomInputSchema,
  BrowserUseThreadInputSchema
} from '../../shared/browser-use'
import { CanvasBrowserCommand } from '../../shared/canvas-browser'
import type { CanvasBrowserHost } from './canvas-browser-host'
import type { BrowserUseManager } from './browser-use-manager'
import { trustedRendererSenderIsCurrent } from '../renderer-trust-policy'
import { trustedWorkbenchRendererUrl } from '../main-window'

const CHANNELS = [
  'browser-use:state:get',
  'browser-use:mount',
  'browser-use:origin:decide',
  'browser-use:action:decide',
  'browser-use:control',
  'browser-use:navigate',
  'browser-use:zoom',
  'browser-use:stop',
  'browser-use:clear'
] as const

export function registerBrowserUseIpc(options: {
  ipcMain: IpcMain
  manager: BrowserUseManager
  canvas?: CanvasBrowserHost
  getMainWindow: () => BrowserWindow | null
}): () => void {
  const { ipcMain, manager, getMainWindow } = options
  const { canvas } = options
  if (canvas) ipcMain.handle('browser-use:canvas', (event, raw) => {
    const owner = assertTrustedWorkbenchSender(event, getMainWindow)
    if (event.sender !== owner.webContents || event.senderFrame !== owner.webContents.mainFrame) {
      throw new Error('Canvas requires the owning workbench.')
    }
    return canvas.command(owner, CanvasBrowserCommand.parse(raw))
  })
  ipcMain.handle('browser-use:state:get', (event, raw) => {
    assertTrustedWorkbenchSender(event, getMainWindow)
    const input = BrowserUseThreadInputSchema.parse(raw)
    return manager.stateForThread(input.threadId, input.expectedTurnId)
  })
  ipcMain.handle('browser-use:mount', (event, raw) => {
    const window = assertTrustedWorkbenchSender(event, getMainWindow)
    const input = BrowserUseMountInputSchema.parse(raw)
    return manager.mount(
      input.threadId,
      window,
      input.bounds,
      input.visible,
      input.supervisionActive,
      input.expectedTurnId,
      input.cornerRadius,
      ...(input.fitWidth !== undefined ? [input.fitWidth] : [])
    )
  })
  ipcMain.handle('browser-use:origin:decide', (event, raw) => {
    const window = assertTrustedWorkbenchSender(event, getMainWindow)
    const input = BrowserUseDecisionInputSchema.parse(raw)
    assertBoundSession(manager, input.threadId, window)
    return manager.decideOrigin(input)
  })
  ipcMain.handle('browser-use:action:decide', (event, raw) => {
    const window = assertTrustedWorkbenchSender(event, getMainWindow)
    const input = BrowserUseDecisionInputSchema.parse(raw)
    assertBoundSession(manager, input.threadId, window)
    return manager.decideAction(input)
  })
  ipcMain.handle('browser-use:control', (event, raw) => {
    const window = assertTrustedWorkbenchSender(event, getMainWindow)
    const input = BrowserUseControlInputSchema.parse(raw)
    assertBoundSession(manager, input.threadId, window)
    return manager.setControlOwner(input.threadId, input.controlOwner, input.expectedTurnId)
  })
  ipcMain.handle('browser-use:navigate', (event, raw) => {
    const window = assertTrustedWorkbenchSender(event, getMainWindow)
    const input = BrowserUseNavigationInputSchema.parse(raw)
    assertBoundSession(manager, input.threadId, window)
    return manager.navigate(input.threadId, input.command, input.expectedTurnId)
  })
  ipcMain.handle('browser-use:zoom', (event, raw) => {
    const window = assertTrustedWorkbenchSender(event, getMainWindow)
    const input = BrowserUseZoomInputSchema.parse(raw)
    assertBoundSession(manager, input.threadId, window)
    return manager.setZoom(input.threadId, input.zoomPercent, input.expectedTurnId)
  })
  ipcMain.handle('browser-use:stop', (event, raw) => {
    const window = assertTrustedWorkbenchSender(event, getMainWindow)
    const input = BrowserUseThreadInputSchema.parse(raw)
    assertBoundSession(manager, input.threadId, window)
    return manager.stop(input.threadId, input.expectedTurnId)
  })
  ipcMain.handle('browser-use:clear', async (event, raw) => {
    const window = assertTrustedWorkbenchSender(event, getMainWindow)
    const input = BrowserUseThreadInputSchema.parse(raw)
    assertBoundSession(manager, input.threadId, window)
    await manager.clear(input.threadId, 'cleared', input.expectedTurnId)
    return manager.stateForThread(input.threadId, input.expectedTurnId)
  })
  return () => {
    if (canvas) ipcMain.removeHandler('browser-use:canvas')
    for (const channel of CHANNELS) ipcMain.removeHandler(channel)
  }
}

function assertTrustedWorkbenchSender(
  event: Pick<IpcMainInvokeEvent, 'sender' | 'senderFrame'>,
  getMainWindow: () => BrowserWindow | null
): BrowserWindow {
  const window = getMainWindow()
  if (!trustedRendererSenderIsCurrent(event, window, {
    trustedRendererUrl: trustedWorkbenchRendererUrl(),
    surface: 'workbench'
  })) {
    throw new Error('Browser Use IPC sender is not the trusted workbench frame.')
  }
  return window as BrowserWindow
}

function assertBoundSession(
  manager: BrowserUseManager,
  threadId: string,
  window: BrowserWindow
): void {
  if (!manager.isBoundToWindow(threadId, window)) {
    throw new Error('Browser Use session is not bound to this workbench window.')
  }
}
