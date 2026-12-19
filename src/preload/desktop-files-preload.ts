import { contextBridge, ipcRenderer } from 'electron'

const channel = 'kun:desktop-files:1'
export function exposeDesktopFiles(viewer = true) {
  if (!viewer) throw Error('USE_CAPTURE_BRIDGE')
  let dropped: File | undefined, sending: File | undefined, generation = 0
  window.addEventListener('drop', event => {
    dropped = undefined
    if (!event.isTrusted || event.dataTransfer?.files.length !== 1) return
    const file = dropped = event.dataTransfer.files[0]
    setTimeout(() => { if (dropped === file) dropped = undefined }, 0)
  }, true)
  contextBridge.exposeInMainWorld('kunDesktopFiles', {
    saveOnAccept: true,
    async call(op: string, arg?: unknown) {
      if (op === 'reset') { generation++; dropped = sending = undefined }
      const id = generation
      if (op === 'pick' && arg !== undefined) {
        const file = dropped; dropped = undefined
        if (!file) throw Error('INVALID_DROP')
        // Only the isolated world retains the OS drop. No input path crosses IPC.
        const meta = await ipcRenderer.invoke(channel, 'drop', { name: file.name, size: file.size })
        if (id !== generation || !meta) return null
        sending = file
        return meta
      }
      if (op === 'read' && sending) {
        const file = sending
        const length = await ipcRenderer.invoke(channel, 'read', arg)
        if (id !== generation || typeof arg !== 'number' || !Number.isSafeInteger(length) || length < 1 || length > 16380)
          throw Error('INVALID_READ')
        const bytes = await file.slice(arg, arg + length).arrayBuffer()
        if (generation !== id || bytes.byteLength !== length) throw Error('INVALID_READ')
        return new Uint8Array(bytes)
      }
      if (!['pick', 'accept', 'accept-save', 'reset', 'write', 'read', 'finish', 'save'].includes(op)) throw Error('INVALID_OPERATION')
      if (['pick', 'accept', 'accept-save', 'save'].includes(op) && !navigator.userActivation.isActive) throw Error('GESTURE_REQUIRED')
      return ipcRenderer.invoke(channel, op, arg)
    },
    drag() { if (navigator.userActivation.isActive) ipcRenderer.send(channel + ':drag') },
    onCancel(cancel: () => void) {
      const listener = () => cancel()
      ipcRenderer.on(channel + ':cancel', listener)
      return () => { ipcRenderer.removeListener(channel + ':cancel', listener) }
    }
  })
}
