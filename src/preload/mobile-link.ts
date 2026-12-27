import { ACCOUNT_COMPUTERS_CHANNELS as accountComputers } from '../shared/account-computers'
import { CONTROL_PACKAGE_CHANNELS as control } from '../shared/control-package'
import { ipcRenderer } from 'electron'
import { COMPUTER_ACCESS_CHANNELS as computers } from '../shared/computer-access'
import { DIRECT_LINK_CHANNELS as direct } from '../shared/direct-link'
import { HTML_SYNC_CHANNELS as htmlSync } from '../shared/html-file-sync'
import {
  MOBILE_LINK_CHANNELS as channels,
  type MobileLinkApi
} from '../shared/mobile-link'
export const mobileLink: MobileLinkApi = {
  onQueueChanged(listener) {
    const forward = (_event: Electron.IpcRendererEvent, threadId: string) => listener(threadId)
    ipcRenderer.on(channels.queueChanged, forward)
    return () => { ipcRenderer.removeListener(channels.queueChanged, forward) }
  },
  onCompletionRead(listener) {
    const forward = (_event: Electron.IpcRendererEvent, threadId: string, turnId: string) => listener(threadId, turnId)
    ipcRenderer.on(channels.completionRead, forward)
    return () => { ipcRenderer.removeListener(channels.completionRead, forward) }
  },
  accountComputers: {
    list: () => ipcRenderer.invoke(accountComputers.list),
    addCurrent: () => ipcRenderer.invoke(accountComputers.addCurrent),
    remove: id => ipcRenderer.invoke(accountComputers.remove, id)
  },
  htmlSync: {
    targets: () => ipcRenderer.invoke(htmlSync.targets),
    prepare: (target, selection) => ipcRenderer.invoke(htmlSync.command, { target, command: { ...selection, action: 'prepare' } }),
    send: (target, selection, version) => navigator.userActivation.isActive
      ? ipcRenderer.invoke(htmlSync.command, { target, command: { ...selection, version, action: 'send' } })
      : Promise.reject(Error('DESKTOP_WINDOW_INACTIVE')),
    status: (target, offerId) => ipcRenderer.invoke(htmlSync.command, { target, command: { action: 'status', offerId } }),
    cancel: (target, offerId) => ipcRenderer.invoke(htmlSync.command, { target, command: { action: 'cancel', offerId } })
  },
  computers: {
    status: () => ipcRenderer.invoke(computers.status), refresh: () => ipcRenderer.invoke(computers.refresh),
    pair: id => ipcRenderer.invoke(computers.pair, id),
    open: (id, options) => ipcRenderer.invoke(computers.open, id, options),
    systemLogin: (id, address) => navigator.userActivation.isActive ? ipcRenderer.invoke(computers.systemLogin, id, address) : Promise.reject(Error('DESKTOP_WINDOW_INACTIVE')),
    close: () => ipcRenderer.invoke(computers.close), confirmClosed: () => ipcRenderer.invoke(computers.confirmClosed),
    enableHost: value => ipcRenderer.invoke(computers.host, value)
  },
  controlPackage: {
    status: () => ipcRenderer.invoke(control.status),
    onStatusChanged: handler => {
      const listener = () => handler()
      ipcRenderer.on(control.changed, listener)
      return () => { ipcRenderer.removeListener(control.changed, listener) }
    },
    check: () => ipcRenderer.invoke(control.check),
    install: () => ipcRenderer.invoke(control.install),
    apply: () => ipcRenderer.invoke(control.apply)
  },
  direct: {
    retry: () => ipcRenderer.invoke(direct.retry),
    status: () => ipcRenderer.invoke(direct.status),
    configure: value => ipcRenderer.invoke(direct.configure, value),
    pair: (scopes, relay) => ipcRenderer.invoke(direct.pair, scopes, relay),
    revoke: id => ipcRenderer.invoke(direct.revoke, id)
  },
  reconnect: () => ipcRenderer.invoke(channels.reconnect),
  entitlements: mode => ipcRenderer.invoke(channels.entitlements, mode),
  status: (passive?: boolean) => ipcRenderer.invoke(channels.status, passive),
  enable: (value) => ipcRenderer.invoke(channels.enable, value),
  resetIdentity: () => ipcRenderer.invoke(channels.resetIdentity),
  confirm: (id, scopes) => ipcRenderer.invoke(channels.confirm, id, scopes),
  setScopes: (id, scopes) => ipcRenderer.invoke(channels.setScopes, id, scopes),
  desktopStatus: () => ipcRenderer.invoke(channels.desktopStatus),
  desktopConfigure: value => ipcRenderer.invoke(channels.desktopConfigure, value),
  desktopStop: () => ipcRenderer.invoke(channels.desktopStop),
  revoke: (id) => ipcRenderer.invoke(channels.revoke, id)
}
