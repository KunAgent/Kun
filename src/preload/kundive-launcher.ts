import { contextBridge, ipcRenderer, type IpcRendererEvent } from 'electron'
import type { KundiveLauncherApi } from '../shared/kundive'

export function exposeKundiveLauncher(): void {
  if ((process.platform !== 'darwin' && process.platform !== 'win32') || !process.isMainFrame) return
  const prefix = '--kundive-workbench='
  const entry = process.argv.find(arg => arg.startsWith(prefix))?.slice(prefix.length)
  if (!entry) return
  const url = new URL(location.href)
  if (url.protocol !== 'file:' && !(url.protocol === 'http:' && ['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname))) return
  if (url.searchParams.has('storageRelocation') || url.searchParams.has('runtimeMigrationRecovery')) return
  const expected = new URL(decodeURIComponent(entry))
  url.hash = expected.hash = ''
  if (url.href !== expected.href) return
  function listen<T>(channel: string, listener: (value: T) => void) {
    const wrapped = (_event: IpcRendererEvent, value: T) => listener(value)
    ipcRenderer.on(channel, wrapped)
    return () => { ipcRenderer.removeListener(channel, wrapped) }
  }
  contextBridge.exposeInMainWorld('kundiveLauncher', {
    open: () => ipcRenderer.invoke('kundive:open'),
    onState: listener => listen('kundive:phase', listener),
    onSettings: listener => listen('kundive:settings', listener),
    onSelection: listener => listen('kundive:selection', listener)
  } satisfies KundiveLauncherApi)
}
