import { app, ipcMain, powerMonitor, type BrowserWindow, type IpcMainInvokeEvent } from 'electron'
import { isDeepStrictEqual } from 'node:util'
import type { AppSettingsV1 } from '../../shared/app-settings'
import type { KundiveSelection } from '../../shared/kundive'
import { logWarn } from '../logger'
import { isRemoteClientSender } from '../remote/remote-sender'
import { isTrustedRendererSurfaceUrl } from '../renderer-trust-policy'
import type { RuntimeRequestLease } from '../runtime/kun-adapter'

export interface KundiveHost {
  workbench(): BrowserWindow | null
  entry(): string
  load(): Promise<AppSettingsV1>
  acquire(settings: AppSettingsV1): Promise<RuntimeRequestLease>
  project(settings: AppSettingsV1, ids: readonly string[], options: { refreshOAuth: boolean }): Promise<AppSettingsV1>
  liveKey?(settings: AppSettingsV1, providerId: string, accountId: string): Promise<string>
  save(selection: KundiveSelection, guard: (current: AppSettingsV1) => void): Promise<AppSettingsV1>
}

export function enabled(settings: AppSettingsV1) {
  return settings.agents.kun.lab.kundive?.enabled !== false
}

// Do not tear down an active task for unrelated saves (e.g. sidebar or theme).
export function authorityChanged(before: AppSettingsV1, after: AppSettingsV1) {
  function authority(settings: AppSettingsV1) {
    const kun = settings.agents.kun
    return [kun.lab.kundive, settings.provider, kun.speechToText, kun.port, kun.dataDir, kun.runtimeToken,
      kun.binaryPath, kun.sandboxMode, kun.approvalPolicy, kun.approvalReviewer, kun.computerUse]
  }
  return !enabled(after) || !isDeepStrictEqual(authority(before), authority(after))
}

export function currentFrame(window: BrowserWindow, event: Pick<IpcMainInvokeEvent, 'sender' | 'senderFrame'>, url: string, panel: boolean) {
  try {
    if (window.isDestroyed() || event.sender !== window.webContents || event.sender.isDestroyed() || isRemoteClientSender(event.sender)) return false
    const frame = event.senderFrame
    if (!frame || frame.detached || frame !== event.sender.mainFrame || frame.url !== event.sender.getURL()) return false
    return panel ? frame.url === url : isTrustedRendererSurfaceUrl(frame.url, url, 'workbench')
  } catch { return false }
}

export function registerKundive(host: KundiveHost) {
  if (process.platform !== 'darwin' && process.platform !== 'win32') return undefined
  let active: { close(): void; show(): Promise<void> } | undefined
  let generation = 0
  const blocked = new Set<string>()
  function close() {
    ++generation
    active?.close()
    active = undefined
  }
  function block(reason: string) { blocked.add(reason); close() }
  powerMonitor.on('lock-screen', () => block('locked'))
  powerMonitor.on('unlock-screen', () => blocked.delete('locked'))
  powerMonitor.on('suspend', () => block('sleep'))
  powerMonitor.on('resume', () => blocked.delete('sleep'))
  powerMonitor.on('user-did-resign-active', () => block('inactive'))
  powerMonitor.on('user-did-become-active', () => blocked.delete('inactive'))
  powerMonitor.on('shutdown', () => block('shutdown'))
  app.on('before-quit', close)
  app.on('will-quit', () => block('quit'))

  ipcMain.handle('kundive:open', async (event, ...args) => {
    let stage = 'workbench'
    try {
      const owner = host.workbench()
      const entry = host.entry()
      const url = new URL(entry)
      const local = url.protocol === 'file:' ? !url.host : !app.isPackaged && url.protocol === 'http:' &&
        ['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname) && !url.username && !url.password
      const epoch = generation
      function valid() {
        return owner && host.workbench() === owner && !blocked.size && generation === epoch && currentFrame(owner, event, entry, false)
      }
      if (args.length || !local || !owner || !valid()) throw new Error()
      stage = 'load'
      const [{ createPanel }, settings] = await Promise.all([import('./panel'), host.load()])
      stage = 'availability'
      if (!valid() || !enabled(settings) || powerMonitor.getSystemIdleState(1) === 'locked') throw new Error()
      if (!active) {
        stage = 'create'
        const panel = createPanel(host, owner, entry, new URL('kundive.html', entry).href, () => {
          if (active === panel) { ++generation; active = undefined }
        })
        active = panel
      }
      stage = 'show'
      await active.show()
    } catch {
      // Do not expose settings, file paths or renderer URLs to logs or the caller.
      logWarn('kundive', 'Could not open the panel.', { stage })
      throw new Error('kundive: unavailable')
    }
  })
  return (before: AppSettingsV1, after: AppSettingsV1) => {
    if (authorityChanged(before, after)) close()
  }
}
