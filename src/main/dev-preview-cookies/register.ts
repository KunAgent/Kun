import {
  session, webContents, type BrowserWindow, type IpcMain, type IpcMainInvokeEvent
} from 'electron'
import { z } from 'zod'
import { DEV_PREVIEW_PARTITION } from '../../shared/dev-preview-capture'
import { DEV_PREVIEW_COOKIE_MENU_CHANNEL, type DevPreviewCookieResult } from '../../shared/dev-preview-cookies'
import type { NativeDialogCoordinator } from '../native-dialog-coordinator'
import { trustedRendererSenderIsCurrent } from '../renderer-trust-policy'

const request = z.strictObject({
  guestWebContentsId: z.number().int().positive(),
  origin: z.string().min(1).max(2048),
  x: z.number().int().min(0).max(65535),
  y: z.number().int().min(0).max(65535)
})

type Options = {
  ipcMain: Pick<IpcMain, 'handle'>
  getMainWindow: () => BrowserWindow | null
  getTrustedRendererUrl: () => string
  getLocale: () => string
  nativeDialogs: NativeDialogCoordinator
}

async function showCookieMenu(
  options: Options, event: IpcMainInvokeEvent, raw: unknown
): Promise<DevPreviewCookieResult> {
  const window = options.getMainWindow()
  const { sender, senderFrame } = event
  if (!window || window.isDestroyed() || sender !== window.webContents ||
      !senderFrame || senderFrame !== sender.mainFrame || !window.isFocused() ||
      !trustedRendererSenderIsCurrent(event, window, {
        trustedRendererUrl: options.getTrustedRendererUrl(), surface: 'workbench'
      })) return { status: 'changed' }
  const input = request.parse(raw)
  const guest = webContents.fromId(input.guestWebContentsId)
  if (!guest || guest.isDestroyed() || guest.getType() !== 'webview' ||
      guest.hostWebContents !== sender || guest.session !== session.fromPartition(DEV_PREVIEW_PARTITION)) {
    return { status: 'changed' }
  }
  const frame = guest.mainFrame
  let navigated = false
  const invalidate = (details: { isMainFrame: boolean; isSameDocument: boolean }) => {
    if (details.isMainFrame && !details.isSameDocument) navigated = true
  }
  const current = (): boolean => !navigated && options.getMainWindow() === window &&
    !window.isDestroyed() && window.isVisible() && !window.isMinimized() &&
    !sender.isDestroyed() && sender.mainFrame === senderFrame && !senderFrame.detached &&
    !guest.isDestroyed() && guest.hostWebContents === sender &&
    guest.mainFrame === frame && !frame.detached && !guest.isLoadingMainFrame() &&
    new URL(guest.getURL()).origin === input.origin
  guest.on('did-start-navigation', invalidate)
  try {
    const { cookieSite } = await import('./site')
    const site = cookieSite(guest.getURL())
    if (!site || !current()) return { status: 'changed' }
    const { runCookieMenu } = await import('./menu')
    return await options.nativeDialogs.run(sender, async () => {
      if (!current() || !window.isFocused()) return { status: 'changed' }
      const result = await runCookieMenu(window, guest, site, input, options.getLocale().startsWith('zh'), current)
      if ((result.status === 'imported' || result.status === 'cleared') && current()) {
        guest.reloadIgnoringCache()
      }
      return result
    })
  } finally {
    guest.removeListener('did-start-navigation', invalidate)
  }
}

export function registerDevPreviewCookieIpc(options: Options): void {
  let pending = false
  options.ipcMain.handle(DEV_PREVIEW_COOKIE_MENU_CHANNEL, async (event, raw): Promise<DevPreviewCookieResult> => {
    if (pending) return { status: 'cancelled' }
    pending = true
    try {
      return await showCookieMenu(options, event, raw)
    } catch {
      return { status: 'failed' }
    } finally {
      pending = false
    }
  })
}
