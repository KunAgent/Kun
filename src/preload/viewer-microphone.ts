import { contextBridge, ipcRenderer } from 'electron'
import { viewerMicrophoneChannel } from '../shared/viewer-microphone'

/** Capture activation in the isolated world. Synthetic clicks and unrelated gestures never arm it. */
export function installViewerMicrophone() {
  if (!process.isMainFrame) return
  let click: MouseEvent | undefined
  window.addEventListener('click', event => {
    const button = event.target instanceof Element ? event.target.closest('button#microphone-toggle') : null
    if (!event.isTrusted || event.button !== 0 || !(button instanceof HTMLButtonElement) || button.disabled ||
        button.hidden || button.dataset.microphone !== 'off' || button.getClientRects().length === 0) return
    click = event
    setTimeout(() => { if (click === event) click = undefined }, 0)
  }, true)
  const cancel = () => {
    click = undefined
    void ipcRenderer.invoke(viewerMicrophoneChannel, 'cancel').catch(() => {})
  }
  window.addEventListener('blur', cancel)
  window.addEventListener('pagehide', cancel)
  window.addEventListener('kun-viewer-release', cancel)
  contextBridge.exposeInMainWorld('kunViewerMicrophone', {
    consume: async () => {
      if (!click || click.eventPhase === Event.NONE || !navigator.userActivation.isActive || !document.hasFocus() ||
          document.hidden || document.body.dataset.controlling !== 'true') return false
      click = undefined
      return await ipcRenderer.invoke(viewerMicrophoneChannel, 'open') === true
    }, cancel
  })
}
