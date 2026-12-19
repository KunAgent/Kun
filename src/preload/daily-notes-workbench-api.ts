import { ipcRenderer } from 'electron'
import type { DidaStatusChangedEvent } from '../shared/daily-notes-dida365'
import type { DailyNotesOrganizationChangedEvent } from '../shared/daily-notes-organization-ipc'
import type {
  DailyNoteChangedEvent,
  DailyNotesWorkbenchBridge,
  DailyNotesWorkbenchCommand
} from '../shared/daily-notes'
import { DAILY_NOTES_WORKBENCH_IPC as channels } from './daily-notes-workbench-channels'

export const dailyNotesWorkbenchApi: DailyNotesWorkbenchBridge = {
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
  didaSync: {
    getStatus: scope => ipcRenderer.invoke(channels.didaStatus, scope),
    connectApiToken: request => ipcRenderer.invoke(channels.didaConnectToken, request),
    startOAuth: request => ipcRenderer.invoke(channels.didaStartOAuth, request),
    completeOAuthManual: request => ipcRenderer.invoke(channels.didaCompleteOAuthManual, request),
    cancelOAuth: scope => ipcRenderer.invoke(channels.didaCancelOAuth, scope),
    updateConfig: request => ipcRenderer.invoke(channels.didaUpdateConfig, request),
    refreshProjects: scope => ipcRenderer.invoke(channels.didaRefreshProjects, scope),
    syncNow: scope => ipcRenderer.invoke(channels.didaSyncNow, scope),
    resolveConflict: request => ipcRenderer.invoke(channels.didaResolveConflict, request),
    disconnect: scope => ipcRenderer.invoke(channels.didaDisconnect, scope),
    onStatusChanged: listener => {
      const wrapped = (_event: Electron.IpcRendererEvent, payload: DidaStatusChangedEvent) => listener(payload)
      ipcRenderer.on(channels.didaStatusChanged, wrapped)
      return () => { ipcRenderer.removeListener(channels.didaStatusChanged, wrapped) }
    }
  },
  cloudStatus: () => ipcRenderer.invoke(channels.cloudStatus),
  configureCloud: (action, identity) => ipcRenderer.invoke(channels.configureCloud, action, identity),
  onCloudScopeChanged: handler => {
    const listener = () => handler()
    ipcRenderer.on(channels.cloudScope, listener)
    return () => { ipcRenderer.removeListener(channels.cloudScope, listener) }
  },
  getDirectory: () => ipcRenderer.invoke(channels.workbenchDirectory),
  toggleWindow: () => ipcRenderer.invoke(channels.workbenchToggleWindow),
  closeWindow: () => ipcRenderer.invoke(channels.workbenchCloseWindow),
  listDays: scope => ipcRenderer.invoke(channels.workbenchListDays, scope),
  read: (day, scope) => ipcRenderer.invoke(channels.workbenchRead, day, scope),
  save: (day, markdown, expectedRevision, scope) => ipcRenderer.invoke(channels.workbenchSave, day, markdown, expectedRevision, scope),
  rollover: (fromDay, toDay, scope) => ipcRenderer.invoke(channels.workbenchRollover, fromDay, toDay, scope),
  moveTask: (fromDay, toDay, task, revision, scope) => ipcRenderer.invoke(channels.workbenchMoveTask, fromDay, toDay, task, revision, scope),
  appendTask: input => ipcRenderer.invoke(channels.workbenchAppendTask, input),
  setTaskDone: input => ipcRenderer.invoke(channels.workbenchSetDone, input),
  getTaskStatus: input => ipcRenderer.invoke(channels.workbenchGetTaskStatus, input),
  bindDispatchLink: input => ipcRenderer.invoke(channels.workbenchBindDispatch, input),
  publishLinkSummaries: summaries => {
    ipcRenderer.send(channels.workbenchPublishSummaries, summaries)
  },
  onExternalChange: listener => {
    const wrapped = (_event: Electron.IpcRendererEvent, payload: DailyNoteChangedEvent): void => listener(payload)
    ipcRenderer.on(channels.workbenchExternalChange, wrapped)
    return () => { ipcRenderer.removeListener(channels.workbenchExternalChange, wrapped) }
  },
  onCommand: handler => {
    const wrapped = (_event: Electron.IpcRendererEvent, command: DailyNotesWorkbenchCommand): void => {
      handler(command, response => {
        ipcRenderer.send(channels.workbenchReply, { requestId: command.requestId, response })
      })
    }
    ipcRenderer.on(channels.workbenchCommand, wrapped)
    return () => { ipcRenderer.removeListener(channels.workbenchCommand, wrapped) }
  }
}
