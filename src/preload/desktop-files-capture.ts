import { contextBridge, ipcRenderer } from 'electron'

// No shared Rollup chunk: the sandbox can require only electron.
const channel = 'kun:desktop-files:1'
export function exposeCaptureFiles() {
  contextBridge.exposeInMainWorld('kunDesktopFiles', {
    async call(op: string, arg?: unknown) {
      if (!['pick', 'accept', 'reset', 'write', 'read', 'finish'].includes(op)) throw Error('INVALID_OPERATION')
      if (op === 'pick' && arg !== undefined) throw Error('INVALID_PICK')
      return ipcRenderer.invoke(channel, op, arg)
    },
    onCancel(cancel: () => void) {
      const listener = () => cancel()
      ipcRenderer.on(channel + ':cancel', listener)
      return () => { ipcRenderer.removeListener(channel + ':cancel', listener) }
    }
  })
}
