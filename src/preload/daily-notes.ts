import { contextBridge, ipcRenderer } from 'electron'
import type { DailyNotesOrganizationChangedEvent } from '../shared/daily-notes-organization-ipc'
import {
  DAILY_NOTES_CHANNELS as channels,
  type DailyNoteChangedEvent,
  type DailyNoteLinkSummary,
  type DailyNotesApi
} from '../shared/daily-notes'

const api: DailyNotesApi = {
  attachments: {
    add: (scope, files) => ipcRenderer.invoke(channels.attachmentAdd, scope, files),
    read: (scope, id) => ipcRenderer.invoke(channels.attachmentRead, scope, id),
    readFull: (scope, id) => ipcRenderer.invoke(channels.attachmentReadFull, scope, id),
    saveAs: (scope, id) => ipcRenderer.invoke(channels.attachmentSaveAs, scope, id)
  },
  organization: {
    readOrganization: request => ipcRenderer.invoke(channels.organizationRead, request),
    mutateOrganization: request => ipcRenderer.invoke(channels.organizationMutate, request),
    adoptTaskOrganization: request => ipcRenderer.invoke(channels.organizationAdoptTask, request),
    onOrganizationChanged: listener => {
      const wrapped = (_event: Electron.IpcRendererEvent, payload: DailyNotesOrganizationChangedEvent) => listener(payload)
      ipcRenderer.on(channels.organizationChanged, wrapped)
      return () => { ipcRenderer.removeListener(channels.organizationChanged, wrapped) }
    }
  },
  windowMode: { setWindowMode: request => ipcRenderer.invoke(channels.windowMode, request) },
  cloudStatus: () => ipcRenderer.invoke(channels.cloudStatus),
  configureCloud: (action, identity) => ipcRenderer.invoke(channels.configureCloud, action, identity),
  onCloudScopeChanged: handler => {
    const listener = () => handler()
    ipcRenderer.on(channels.cloudScope, listener)
    return () => { ipcRenderer.removeListener(channels.cloudScope, listener) }
  },
  context: () => ipcRenderer.invoke(channels.context),
  listDays: scope => ipcRenderer.invoke(channels.listDays, scope),
  read: (day, scope) => ipcRenderer.invoke(channels.read, day, scope),
  save: (day, markdown, expectedRevision, scope) => ipcRenderer.invoke(channels.save, day, markdown, expectedRevision, scope),
  setPinned: enabled => ipcRenderer.invoke(channels.pin, enabled),
  rollover: (fromDay, toDay, scope) => ipcRenderer.invoke(channels.rollover, fromDay, toDay, scope),
  moveTask: (fromDay, toDay, task, revision, scope) => ipcRenderer.invoke(channels.moveTask, fromDay, toDay, task, revision, scope),
  sendToKun: request => ipcRenderer.invoke(channels.sendToKun, request),
  startThread: request => ipcRenderer.invoke(channels.startThread, request),
  listTargets: () => ipcRenderer.invoke(channels.listTargets),
  dockToWorkbench: payload => ipcRenderer.invoke(channels.dockToWorkbench, payload),
  openLink: url => ipcRenderer.invoke(channels.openLink, url),
  watchLinks: urls => ipcRenderer.invoke(channels.watchLinks, urls),
  onCloseRequest: finishEditing => {
    const listener = (): void => {
      void finishEditing().catch(() => false).then(saved => ipcRenderer.invoke(channels.finishClose, saved))
    }
    ipcRenderer.on(channels.requestClose, listener)
    return () => { ipcRenderer.removeListener(channels.requestClose, listener) }
  },
  onExternalChange: listener => {
    const wrapped = (_event: Electron.IpcRendererEvent, payload: DailyNoteChangedEvent): void => listener(payload)
    ipcRenderer.on(channels.externalChange, wrapped)
    return () => { ipcRenderer.removeListener(channels.externalChange, wrapped) }
  },
  onLinkSummaries: listener => {
    const wrapped = (_event: Electron.IpcRendererEvent, payload: Record<string, DailyNoteLinkSummary>): void => listener(payload)
    ipcRenderer.on(channels.linkSummaries, wrapped)
    return () => { ipcRenderer.removeListener(channels.linkSummaries, wrapped) }
  }
}
contextBridge.exposeInMainWorld('kunDailyNotes', api)
