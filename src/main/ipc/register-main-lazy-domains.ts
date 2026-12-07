import { app, ipcMain } from 'electron'
import { createHash } from 'node:crypto'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import type { AppSettingsV1 } from '../../shared/app-settings'
import { appEnvironment, mainState } from '../main-app-context'
import { logError } from '../logger'
import { runtimeShutdown } from '../main-lifecycle'
import {
  interruptStorageRelocationWork,
  listStorageRelocationActiveWork,
  shutdownServiceManagerAndWait
} from '../main-migrations'
import { ensureRuntime } from '../main-runtime-startup'
import { relaunchApp } from '../relaunch-app'
import { getRuntimeBaseUrlForSettings, runtimeAuthHeaders } from '../runtime/kun-adapter'
import type { MainServices } from '../main-ready-services'
import { registerLazyIpcGroup } from './lazy-ipc-group'

const DATA_MIGRATION_CHANNELS = [
  'data-migration:pick-export', 'data-migration:pick-import', 'data-migration:pick-destination',
  'data-migration:estimate-export', 'data-migration:inspect', 'data-migration:plan-import',
  'data-migration:start-export', 'data-migration:start-import', 'data-migration:cancel',
  'data-migration:recover', 'data-migration:status', 'data-migration:reports:list',
  'data-migration:reports:get', 'data-migration:reports:delete', 'data-migration:renderer-response'
] as const

const STORAGE_RELOCATION_CHANNELS = [
  'storage-relocation:status', 'storage-relocation:pick-destination',
  'storage-relocation:preflight', 'storage-relocation:schedule',
  'storage-relocation:restore-default', 'storage-relocation:cancel',
  'storage-relocation:retry', 'storage-relocation:rollback'
] as const

const UNINSTALL_CHANNELS = ['uninstall:status', 'uninstall:perform'] as const

const REMOTE_SSH_CHANNELS = [
  'remote-ssh:hosts:list', 'remote-ssh:hosts:create', 'remote-ssh:hosts:update',
  'remote-ssh:hosts:remove', 'remote-ssh:host-key:confirm', 'remote-ssh:host-key:reset',
  'remote-ssh:disconnect', 'remote-ssh:pick-identity-file', 'remote-ssh:connect',
  'remote-ssh:terminal:create', 'remote-ssh:terminal:write', 'remote-ssh:terminal:resize',
  'remote-ssh:terminal:dispose'
] as const

/**
 * Registers infrequently used desktop administration and SSH domains behind
 * lazy IPC placeholders so their modules stay out of the startup V8 heap.
 */
export function registerMainLazyDomains(
  services: Pick<MainServices, 'productionSettingsUserDataPath' | 'serviceManager'>
): void {
  const { productionSettingsUserDataPath, serviceManager } = services

  registerLazyIpcGroup({
    ipcMain,
    channels: DATA_MIGRATION_CHANNELS,
    register: async () => {
      const [{ DataMigrationController }, { resolveDataMigrationFeatureEnabled }] = await Promise.all([
        import('../data-migration/data-migration-controller'),
        import('../data-migration/feature-policy')
      ])
      new DataMigrationController({
        userDataPath: app.getPath('userData'),
        store: mainState.store,
        getMainWindow: () => mainState.mainWindow,
        runtimeFetch: async (path, init = {}) => {
          const settings: AppSettingsV1 = await mainState.store.load()
          const ensured = await ensureRuntime(settings)
          const requestSettings = ensured ?? settings
          const headers = runtimeAuthHeaders(requestSettings)
          new Headers(init.headers).forEach((value, key) => headers.set(key, value))
          const normalizedPath = path.startsWith('/') ? path : `/${path}`
          return fetch(`${getRuntimeBaseUrlForSettings(requestSettings)}${normalizedPath}`, {
            ...init,
            headers
          } as RequestInit)
        },
        sourceInstallationId: `installation_${createHash('sha256').update(app.getPath('userData')).digest('hex').slice(0, 24)}`,
        sourceAppVersion: app.getVersion(),
        sourceRuntimeVersion: app.getVersion(),
        featureEnabled: resolveDataMigrationFeatureEnabled()
      }).registerIpc()
    }
  })

  registerLazyIpcGroup({
    ipcMain,
    channels: STORAGE_RELOCATION_CHANNELS,
    register: async () => {
      const [
        { StorageRelocationController },
        { StorageRelocationEngine },
        { storageRelocationFeatureEnabled }
      ] = await Promise.all([
        import('../storage-relocation/controller'),
        import('../storage-relocation/engine'),
        import('../storage-relocation/feature-policy')
      ])
      const storageRelocationEngine = new StorageRelocationEngine({
        homeDir: homedir(),
        userDataPath: productionSettingsUserDataPath,
        installPath: dirname(process.execPath),
        platform: process.platform,
        featureEnabled: storageRelocationFeatureEnabled({
          platform: process.platform,
          flavor: appEnvironment.flavor,
          isPackaged: app.isPackaged,
          environment: process.env
        }),
        listActiveWork: () => listStorageRelocationActiveWork(serviceManager),
        onProgress: (progress) => {
          if (mainState.mainWindow && !mainState.mainWindow.isDestroyed()) {
            mainState.mainWindow.webContents.send('storage-relocation:progress', progress)
          }
        }
      })
      new StorageRelocationController({
        engine: storageRelocationEngine,
        getMainWindow: () => mainState.mainWindow,
        loadSettings: () => mainState.store.load(),
        prepareForRestart: async () => {
          await interruptStorageRelocationWork(serviceManager)
          runtimeShutdown.setStorageRelocationQuit(true)
          await runtimeShutdown.stopForQuit()
          await shutdownServiceManagerAndWait(serviceManager)
          if (mainState.activeServiceManager === serviceManager) mainState.activeServiceManager = null
          mainState.mainWindow?.destroy()
          relaunchApp()
          app.exit(0)
        }
      }).registerIpc()
    }
  })

  registerLazyIpcGroup({
    ipcMain,
    channels: UNINSTALL_CHANNELS,
    register: async () => {
      const { UninstallController } = await import('../uninstall/controller')
      new UninstallController({
        getMainWindow: () => mainState.mainWindow,
        getUserDataPath: () => app.getPath('userData'),
        getExecPath: () => process.execPath,
        isPackaged: () => app.isPackaged,
        getAppImageEnv: () => process.env.APPIMAGE,
        loadSettings: () => mainState.store.load(),
        prepareForUninstall: async () => {
          await interruptStorageRelocationWork(serviceManager)
          await runtimeShutdown.stopForQuit()
          await shutdownServiceManagerAndWait(serviceManager)
          if (mainState.activeServiceManager === serviceManager) mainState.activeServiceManager = null
          mainState.mainWindow?.destroy()
        }
      }).registerIpc()
    }
  })

  registerLazyIpcGroup({
    ipcMain,
    channels: REMOTE_SSH_CHANNELS,
    register: async () => {
      const [
        { JsonRemoteSshHostStore },
        { RemoteSshKnownHostStore },
        { registerRemoteSshIpc }
      ] = await Promise.all([
        import('../remote-ssh/host-store'),
        import('../remote-ssh/known-host-store'),
        import('../remote-ssh/register-remote-ssh-ipc')
      ])
      const remoteSshDataDir = join(app.getPath('userData'), 'remote-ssh')
      mainState.remoteSshController = registerRemoteSshIpc({
        ipcMain,
        getMainWindow: () => mainState.mainWindow,
        hosts: new JsonRemoteSshHostStore(join(remoteSshDataDir, 'hosts.json')),
        knownHosts: new RemoteSshKnownHostStore(join(remoteSshDataDir, 'known-hosts.json')),
        logError
      })
    }
  })
}
