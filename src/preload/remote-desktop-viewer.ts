import { contextBridge, ipcRenderer } from 'electron'
import type { ComputerViewerBridge, ComputerViewerEvent } from '../shared/computer-access'
import { COMPUTER_VIEWER_CHANNELS as channels } from '../shared/computer-viewer-channels'
import { mountMacRecovery } from './remote-desktop-recovery'
import { exposeDesktopFiles } from './desktop-files-preload'
import { installViewerMicrophone } from './viewer-microphone'

if (process.isMainFrame) exposeDesktopFiles()
installViewerMicrophone()

const bridge: ComputerViewerBridge = {
  configuration: async () => {
    const config = await ipcRenderer.invoke(channels.configuration)
    if (config.systemLogin === 'vnc') mountMacRecovery(
      () => ipcRenderer.invoke(channels.lockStatus), () => ipcRenderer.invoke(channels.unlock)
    )
    return config
  },
  ready: api => ipcRenderer.send(channels.ready, api),
  invoke: (method, params) => ipcRenderer.invoke(channels.invoke, method, params),
  ice: () => ipcRenderer.invoke(channels.ice),
  restart: () => ipcRenderer.invoke(channels.restart),
  resumeAfterLogin: () => ipcRenderer.invoke(channels.restart, true),
  systemLogin: address => navigator.userActivation.isActive ? ipcRenderer.invoke(channels.systemLogin, address) : Promise.reject(Error('DESKTOP_WINDOW_INACTIVE')),
  onEvent(listener) {
    const receive = (_event: Electron.IpcRendererEvent, value: ComputerViewerEvent) => listener(value)
    ipcRenderer.on(channels.event, receive)
    return () => ipcRenderer.removeListener(channels.event, receive)
  },
  heartbeat: () => ipcRenderer.send(channels.heartbeat),
  close: () => ipcRenderer.invoke(channels.close),
  mini: active => ipcRenderer.invoke(channels.mini, active),
  fullscreen: (active?: boolean) => ipcRenderer.invoke(channels.fullscreen, active)
}
contextBridge.exposeInMainWorld('kunComputerViewer', bridge)
