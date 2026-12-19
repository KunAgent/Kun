import { personalRemoteFetch, routeControllerRelay } from '../regional-api'
import { app, ipcMain } from 'electron'
import { hostname } from 'node:os'
import { join } from 'node:path'
import type { ArtAccountAccess } from '../art-assets/account-access'
import type { RegisterAppIpcHandlersOptions } from '../ipc/app-ipc-handler-options'
import { assertTrustedWorkbenchSender } from '../ipc/app-ipc-handler-utils'
import { COMPUTER_ACCESS_CHANNELS as channels } from '../../shared/computer-access'
import { loadIdentity, resetIdentity } from '../mobile-link/identity'
import { MobileLinkSockets } from '../mobile-link/socket'
import type { MobileLinkStatus } from '../../shared/mobile-link'
import { controllerSupported } from '../remote-desktop/platform'
import { ComputerAccessService } from './service'
import { ComputerViewerWindow } from './viewer-window'
import { registerComputerSession } from './lifecycle'
import { openSystemLogin } from './system-login'

export function registerComputerAccess(options: RegisterAppIpcHandlersOptions, account: ArtAccountAccess, setHost: (enabled: boolean) => Promise<MobileLinkStatus>) {
  const links = join(app.getPath('userData'), 'mobile-link'), sockets = new MobileLinkSockets()
  let viewer: ComputerViewerWindow
  const service = new ComputerAccessService({ account, name: hostname(), origin: 'https://api-kun-server.com',
    supported: controllerSupported(), openSystemLogin,
    identity: (owner, role) => loadIdentity(join(links, owner, role === 'host' ? 'identity.enc' : 'computer-controller.enc')),
    fetch: personalRemoteFetch, routeRelay: routeControllerRelay,
    socket: (url, headers) => sockets.open(url, headers), event: value => viewer?.event(value) })
  viewer = new ComputerViewerWindow(service)
  const unregister = registerComputerSession(viewer)
  const handle = (channel: string, run: (...args: any[]) => unknown) => ipcMain.handle(channel, (event, ...args) => {
    assertTrustedWorkbenchSender(event, options.getMainWindow); return run(...args)
  })
  handle(channels.status, () => service.status())
  handle(channels.refresh, () => service.refresh())
  handle(channels.pair, id => service.pair(id))
  handle(channels.open, (id, preferences) => viewer.open(id, preferences))
  handle(channels.systemLogin, (id, address) => service.systemLogin(id, address, () => options.getMainWindow()?.isFocused() === true))
  handle(channels.close, async () => { await viewer.close(); return service.status() })
  handle(channels.confirmClosed, () => service.confirmClosed())
  handle(channels.host, value => { if (typeof value !== 'boolean') throw Error('INVALID_REQUEST'); return setHost(value) })
  app.once('will-quit', () => { unregister(); void viewer.dispose(); void service.dispose(); sockets.dispose() })
  return {
    async stopRemovedComputer() {
      await Promise.all([viewer.close('device_removed'), service.reset()])
    },
    async resetIdentity(owner: string) {
      await viewer.close('identity_reset'); await service.reset()
      try { await resetIdentity(join(links, owner, 'computer-controller.enc')) }
      catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error }
    }
  }
}
