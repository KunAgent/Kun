import { contextBridge, ipcRenderer, type IpcRendererEvent } from 'electron'
import type { DictationEvent, KundiveLiveStatus, KundivePanelApi, KundiveState } from '../shared/kundive'
import { createLivePeer } from './kundive-live'

// Keep this sandboxed entry self-contained: no shared preload chunks or workbench bridge.
if ((process.platform === 'darwin' || process.platform === 'win32') && process.isMainFrame &&
    process.argv.includes(`--kundive-panel=${encodeURIComponent(location.href)}`)) {
  const listeners = new Set<(status: KundiveLiveStatus) => void>()
  let active: ReturnType<typeof createLivePeer> | undefined
  function release() {
    active?.dispose()
    active = undefined
    ipcRenderer.removeListener('kundive:state', onState)
  }
  function onState(_event: IpcRendererEvent, state: KundiveState) {
    if (!state.live) release()
  }
  contextBridge.exposeInMainWorld('kundivePanel', {
    annotate: input => ipcRenderer.invoke('kundive:annotate', input),
    setLayout: layout => ipcRenderer.invoke('kundive:layout', layout),
    config: () => ipcRenderer.invoke('kundive:config'),
    select: selection => ipcRenderer.invoke('kundive:select', selection),
    permissions: kind => ipcRenderer.invoke('kundive:permissions', kind),
    windows: mode => ipcRenderer.invoke(mode === 'live' ? 'kundive:live-windows' : 'kundive:windows'),
    onLive(listener) {
      listeners.add(listener)
      return () => { listeners.delete(listener) }
    },
    async startLive(request) {
      if (active || !listeners.size) throw new Error('kundive: unavailable')
      const id = crypto.randomUUID()
      let opened = false
      const peer = createLivePeer({
        async open(input) {
          await ipcRenderer.invoke('kundive:live-start', { ...input, id })
          opened = true
        },
        answer: sdp => ipcRenderer.invoke('kundive:live-exchange', { id, sdp }),
        frame: () => ipcRenderer.invoke('kundive:live-frame', id),
        mention: request.drive?.matchTarget ? text => {
          if (active === peer) void ipcRenderer.invoke('kundive:live-mention', { id, text }).catch(() => {})
        } : undefined,
        status(status) {
          if (active === peer) for (const notify of listeners) notify(status)
        },
        end(code) {
          if (active !== peer) return
          release()
          void ipcRenderer.invoke('kundive:live-end', { id, code }).catch(() => {})
        }
      })
      active = peer
      ipcRenderer.on('kundive:state', onState)
      await peer.start(request)
      if (!opened) throw new Error('kundive: unavailable')
    },
    interruptLive: () => active?.interrupt(),
    start: task => ipcRenderer.invoke('kundive:start', task),
    startDrive: input => ipcRenderer.invoke('kundive:drive-start', input),
    pauseDrive: () => ipcRenderer.invoke('kundive:drive-pause'),
    approve: id => ipcRenderer.invoke('kundive:approve', id),
    resume: () => ipcRenderer.invoke('kundive:resume'),
    stop: () => { release(); return ipcRenderer.invoke('kundive:stop') },
    close: () => { release(); return ipcRenderer.invoke('kundive:close') },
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
