import { ipcRenderer } from 'electron'
import type { StorageCleanupApi } from '../shared/storage-cleanup'

export function createStorageCleanupApi(): StorageCleanupApi {
  return {
    getStatus: () => ipcRenderer.invoke('storage-cleanup:status'),
    scan: () => ipcRenderer.invoke('storage-cleanup:scan'),
    enable: (input) => ipcRenderer.invoke('storage-cleanup:enable', input),
    disable: () => ipcRenderer.invoke('storage-cleanup:disable'),
    updateConfig: (patch) => ipcRenderer.invoke('storage-cleanup:update-config', patch),
    preview: (input) => ipcRenderer.invoke('storage-cleanup:preview', input),
    run: (input) => ipcRenderer.invoke('storage-cleanup:run', input),
    clearCaches: () => ipcRenderer.invoke('storage-cleanup:clear-caches'),
    clearBrowserCachesOnly: () => ipcRenderer.invoke('system-resources:clear-browser-caches'),
    removeMigrationBackups: () => ipcRenderer.invoke('storage-cleanup:remove-migration-backups'),
    skipPendingRun: () => ipcRenderer.invoke('storage-cleanup:skip-pending'),
    history: () => ipcRenderer.invoke('storage-cleanup:history'),
    restoreTrashRun: (runId, alternate) => ipcRenderer.invoke('storage-cleanup:restore-trash-run', alternate ? { runId, alternate } : runId),
    emptyTrash: () => ipcRenderer.invoke('storage-cleanup:empty-trash'),
    reveal: (itemId) => ipcRenderer.invoke('storage-cleanup:reveal', itemId),
    runWorkspaces: (input) => ipcRenderer.invoke('storage-cleanup:run-workspaces', input),
    previewWorkspaces: (rules) => ipcRenderer.invoke('storage-cleanup:preview-workspaces', rules),
    saveWorkspaceCleanup: (input) => ipcRenderer.invoke('storage-cleanup:save-workspaces', input),
    onWorkspaceProbe: (snapshot) => {
      const listener = (event: Electron.IpcRendererEvent): void => {
        const port = event.ports[0]
        if (!port) return
        void Promise.resolve().then(snapshot).then(
          value => port.postMessage(value), () => port.postMessage(null)
        ).finally(() => port.close())
      }
      ipcRenderer.on('storage-cleanup:workspace-probe', listener)
      return () => ipcRenderer.removeListener('storage-cleanup:workspace-probe', listener)
    },
    onNoticeClicked: (handler) => {
      const listener = (): void => handler()
      ipcRenderer.on('storage-cleanup:notice-clicked', listener)
      return () => ipcRenderer.removeListener('storage-cleanup:notice-clicked', listener)
    }
  }
}
