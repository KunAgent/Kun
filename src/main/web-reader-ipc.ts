import { ipcMain, type BrowserWindow, type WebContents } from 'electron'
import { ReaderRequest, type ReaderResponse } from '../shared/web-reader'
import type { AppSettingsV1 } from '../shared/app-settings'
import type { BrowserUseManager } from './browser-use/browser-use-manager'
import { assertTrustedWorkbenchSender } from './ipc/app-ipc-handler-utils'
import { authorizedReaderGuest } from './dev-preview-capture'
import { validateUrlPolicy } from '../../kun/src/adapters/tool/web-request-support.js'
import { projectReaderDocument } from './web-reader-dom'
import { readerPolicy, runReaderJob } from './web-reader-service'

type ReaderTarget = { guest: WebContents; generation?: number }
export async function captureReaderPage(resolve: () => ReaderTarget, signal: AbortSignal) {
  signal.throwIfAborted()
  const { guest, generation } = resolve()
  const url = guest.getURL()
  const frame = guest.mainFrame
  let changed = false
  const invalidate = (): void => { changed = true }
  const assertCurrent = (): void => {
    signal.throwIfAborted()
    const next = resolve()
    if (changed || next.guest !== guest || next.generation !== generation || guest.mainFrame !== frame || guest.getURL() !== url) {
      throw new Error('Page changed. Please read again.')
    }
  }
  const release = (): void => { guest.off('did-start-navigation', invalidate) }
  // A frozen guest may never settle its evaluation. Do not permanently occupy an
  // IPC slot or accept a late result from a guest that has since navigated.
  const deadline = AbortSignal.any([signal, AbortSignal.timeout(8_000)])
  let abort!: () => void
  const cancelled = new Promise<never>((_, reject) => {
    abort = () => reject(new Error('Reader capture cancelled or timed out'))
    deadline.addEventListener('abort', abort, { once: true })
  })
  guest.on('did-start-navigation', invalidate)
  try {
    const html: unknown = await Promise.race([
      guest.executeJavaScriptInIsolatedWorld(1212, [{ code: `(${projectReaderDocument.toString()})()` }]),
      cancelled
    ])
    assertCurrent()
    if (typeof html !== 'string' || !html || html.length > 2_000_000) throw new Error('Page exceeds the reader limit')
    return { html, assertCurrent, release }
  } catch (error) { release(); throw error }
  finally { deadline.removeEventListener('abort', abort) }
}

export function registerReaderIpc(options: {
  manager: BrowserUseManager
  getMainWindow: () => BrowserWindow | null
  getSettings: () => Promise<AppSettingsV1>
}): () => void {
  const controller = new AbortController()
  let active = 0
  ipcMain.handle('web-reader:read', async (event, raw): Promise<ReaderResponse> => {
    const win = options.getMainWindow()
    // Workbench IPC also supports auxiliary windows. Reader capture must be
    // requested by the local window that owns the browser, never a sibling.
    const assertOwner = (): void => {
      assertTrustedWorkbenchSender(event, options.getMainWindow)
      if (!win || options.getMainWindow() !== win || win.webContents.id !== event.sender.id) {
        throw new Error('Reader requires the owning workbench window')
      }
    }
    assertOwner()
    const input = ReaderRequest.parse(raw)
    if (active >= 3) return { ok: false, message: 'Web reader busy' }
    active++
    const signal = controller.signal
    let capture: Awaited<ReturnType<typeof captureReaderPage>> | undefined
    try {
      const config = await readerPolicy(await options.getSettings())
      const policy = validateUrlPolicy(input.url, config)
      if (!policy.ok) throw new Error(policy.reason)
      assertOwner()
      if (!win) throw new Error('Window unavailable')
      if (input.kind !== 'url') {
        capture = await captureReaderPage(() => input.kind === 'browser'
          ? options.manager.readerTarget(input, win)
          : { guest: authorizedReaderGuest(event, input, options.getMainWindow) }, signal)
      }
      const url = capture ? policy.url.origin + policy.url.pathname : policy.url.href
      const page = await runReaderJob({ url, html: capture?.html, config, mode: input.mode }, signal)
      capture?.assertCurrent()
      assertOwner()
      return { ok: true, page }
    } catch (error) {
      return { ok: false, message: error instanceof Error ? error.message.slice(0, 320) : 'Cannot read this page' }
    } finally {
      capture?.release()
      active--
    }
  })
  return () => { controller.abort(); ipcMain.removeHandler('web-reader:read') }
}
