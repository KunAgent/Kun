import { kunFetch } from '../kun-client-http'
import { ipcMain } from 'electron'
import { CONTROL_PACKAGE_CHANNELS as channels } from '../../shared/control-package'
import { assertTrustedWorkbenchSender, trustedWorkbenchSenderIsCurrent } from '../ipc/app-ipc-handler-utils'
import type { ArtAccountAccess } from '../art-assets/account-access'
import { ControlPackageUpdates } from '../control-host/package-updates'
import type { RegisterAppIpcHandlersOptions } from '../ipc/app-ipc-handler-options'
import { controlRuntimeHost } from '../control-host/runtime-host'
export function registerControlPackage(options: RegisterAppIpcHandlersOptions, account: ArtAccountAccess) {
  const host = controlRuntimeHost()
  host.configurePackageUpdates(new ControlPackageUpdates(account, kunFetch), () => {
    const window = options.getMainWindow()
    if (!window || window.isDestroyed() || window.webContents.isDestroyed()) return
    const sender = window.webContents
    if (trustedWorkbenchSenderIsCurrent({ sender, senderFrame: sender.mainFrame }, window)) sender.send(channels.changed)
  })
  for (const operation of ['status', 'check', 'install', 'apply'] as const) {
    ipcMain.handle(channels[operation], async event => {
      assertTrustedWorkbenchSender(event, options.getMainWindow)
      return operation === 'status' ? host.manager.status() : host.packageOperation(operation)
    })
  }
}
