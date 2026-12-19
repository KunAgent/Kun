import { contextBridge, ipcRenderer, type IpcRendererEvent } from 'electron'
import type { DictationEvent, KundivePanelApi, KundiveState } from '../shared/kundive'

// Keep this sandboxed entry self-contained: no shared preload chunks or workbench bridge.
if ((process.platform === 'darwin' || process.platform === 'win32') && process.isMainFrame &&
    process.argv.includes(`--kundive-panel=${encodeURIComponent(location.href)}`)) {
  contextBridge.exposeInMainWorld('kundivePanel', {
    setLayout: layout => ipcRenderer.invoke('kundive:layout', layout),
    config: () => ipcRenderer.invoke('kundive:config'),
    select: selection => ipcRenderer.invoke('kundive:select', selection),
    permissions: kind => ipcRenderer.invoke('kundive:permissions', kind),
    windows: () => ipcRenderer.invoke('kundive:windows'),
    start: task => ipcRenderer.invoke('kundive:start', task),
    startDrive: input => ipcRenderer.invoke('kundive:drive-start', input),
    pauseDrive: () => ipcRenderer.invoke('kundive:drive-pause'),
    approve: id => ipcRenderer.invoke('kundive:approve', id),
    resume: () => ipcRenderer.invoke('kundive:resume'),
    stop: () => ipcRenderer.invoke('kundive:stop'),
    close: () => ipcRenderer.invoke('kundive:close'),
    openSettings: section => ipcRenderer.invoke('kundive:open-settings', section),
    dictate: command => ipcRenderer.invoke('kundive:dictate', command),
    onDictation(listener) {
      const wrapped = (_event: IpcRendererEvent, event: DictationEvent) => listener(event)
      ipcRenderer.on('kundive:dictation', wrapped)
      return () => { ipcRenderer.removeListener('kundive:dictation', wrapped) }
    },
    transcribe: request => ipcRenderer.invoke('kundive:transcribe', request),
    onState(listener) {
      const wrapped = (_event: IpcRendererEvent, state: KundiveState) => listener(state)
      ipcRenderer.on('kundive:state', wrapped)
      return () => { ipcRenderer.removeListener('kundive:state', wrapped) }
    },
    onConfigChange(listener) {
      const wrapped = () => listener()
      ipcRenderer.on('kundive:config-change', wrapped)
      return () => { ipcRenderer.removeListener('kundive:config-change', wrapped) }
    }
  } satisfies KundivePanelApi)
}
