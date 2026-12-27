import { app, dialog, Notification } from 'electron'
import { join } from 'node:path'
import type { RegisterExtensionIpcHandlersOptions, ExtensionWorkbenchEnvironment } from '../ipc/extension-ipc-handler-options'
import type { ProtectedRoomDialogContent } from '../protected-room-dialog-html'
import { confirmWorkbenchAction } from '../workbench-confirmation'
import { orcaApproval, orcaImportApproval } from './approval'
import { OrcaStore } from './store'
import { OrcaService } from './service'

export function createOrcaService(options: RegisterExtensionIpcHandlersOptions) {
  const parent = () => {
    const win = options.getMainWindow()
    if (!win || win.isDestroyed() || win.webContents.isDestroyed()) throw Error('Missing Orca workbench')
    return win
  }
  // Bind before entering the shared queue: neither a reload nor a replacement
  // workbench can take over a pending decision or a folder selection.
  function modal<T>(
    canceled: T,
    operation: (win: Electron.BrowserWindow, env: ExtensionWorkbenchEnvironment, current: () => boolean) => Promise<T>
  ) {
    const win = parent()
    const frame = win.webContents.mainFrame
    const current = () => options.getMainWindow() === win && !win.isDestroyed() &&
      !win.webContents.isDestroyed() && win.webContents.mainFrame === frame && !frame.detached
    const run = async () => {
      if (!current()) return canceled
      const env = await options.getWorkbenchEnvironment()
      if (!current()) return canceled
      return operation(win, env, current)
    }
    return options.nativeDialogs ? options.nativeDialogs.run(win.webContents, run) : run()
  }
  const approve = (content: (env: ExtensionWorkbenchEnvironment) => ProtectedRoomDialogContent) =>
    modal(false, (win, env, current) => confirmWorkbenchAction(win, content(env), current))
  const pick = (zh: string, en: string) =>
    modal<string | undefined>(undefined, async (win, env, current) => {
      const result = await dialog.showOpenDialog(win, {
        title: env.locale.language.toLowerCase().startsWith('zh') ? zh : en,
        properties: ['openDirectory']
      })
      return result.canceled || !current() ? undefined : result.filePaths[0]
    })
  return new OrcaService(new OrcaStore(join(app.getPath('userData'), 'orca-extensions')), {
    appData: app.getPath('appData'),
    pickPlugins: () => pick('未检测到插件，请选择 Orca 的 plugins 目录', 'Choose the Orca plugins folder'),
    pick: () => pick('选择包含 orca-plugin.json 的目录', 'Choose the folder containing orca-plugin.json'),
    approveImport: (...args) => approve((env) => orcaImportApproval(env, ...args)),
    approve: (...args) => approve((env) => orcaApproval(env, ...args)),
    notify: (title, body) => {
      if (!Notification.isSupported()) return false
      new Notification({ title, body }).show()
      return true
    },
    publish: (update) => {
      const win = options.getMainWindow()
      if (win && !win.isDestroyed() && !win.webContents.isDestroyed())
        win.webContents.send('extension:orca-update', update)
    },
    panel: async (opts) => (await import('./panel')).openOrcaPanel({ ...opts, parent: parent() })
  })
}
