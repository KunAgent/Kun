import type { BrowserWindow, WebContents } from 'electron'
import { viewerMicrophoneChannel } from '../../shared/viewer-microphone'

/** Per-window, short-lived permission. Neither a probe nor an arbitrary webContents can open it. */
export function bindViewerMicrophone(window: BrowserWindow, url: string, controlling: () => boolean) {
  const contents = window.webContents
  let until = 0
  let consumed = false
  const revoke = () => { until = 0; consumed = false }
  const trusted = (sender: WebContents | null) => sender === contents && !window.isDestroyed() &&
    !contents.isDestroyed() && contents.getURL() === url && contents.mainFrame.url === url &&
    window.isFocused() && window.isVisible() && !window.isMinimized() && controlling() === true
  contents.ipc.handle(viewerMicrophoneChannel, (event, action: unknown) => {
    if (event.sender !== contents || !event.senderFrame || event.senderFrame !== contents.mainFrame ||
        event.senderFrame.url !== url) return false
    revoke()
    if (action !== 'open' || !trusted(event.sender)) return false
    until = performance.now() + 1500
    return true
  })
  window.on('blur', revoke)
  window.on('hide', revoke)
  window.on('minimize', revoke)
  contents.on('did-start-navigation', revoke)
  contents.on('render-process-gone', revoke)
  const allowed = (sender: WebContents | null, details: { isMainFrame: boolean; requestingUrl?: string }) =>
    performance.now() < until && details.isMainFrame === true && details.requestingUrl === url && trusted(sender)
  return {
    revoke,
    check(sender: WebContents | null, details: Electron.PermissionCheckHandlerHandlerDetails) {
      return details.mediaType === 'audio' && !details.embeddingOrigin && allowed(sender, details)
    },
    request(sender: WebContents, details: Electron.PermissionRequest) {
      const types = (details as Electron.MediaAccessPermissionRequest).mediaTypes
      if (consumed || !Array.isArray(types) || types.length !== 1 || types[0] !== 'audio' || !allowed(sender, details)) return false
      consumed = true
      return true
    }
  }
}
