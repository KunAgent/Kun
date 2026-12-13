import type { BrowserWindow, IpcMain, IpcMainInvokeEvent } from 'electron'
import { trustedRendererSenderIsCurrent } from '../renderer-trust-policy'
import { XcodeSimulatorBackend } from '../remote-simulator/adapter'
import { encodeSimulatorFrame } from '../remote-simulator/engine'
import { AndroidSimulatorBackend } from './android'
import { IosSimulatorBackend } from './ios'
import { registerDeviceTools } from './device-tools'
import { LocalSimulatorSession } from './session'

interface Options {
  ipcMain: Pick<IpcMain, 'handle'>
  getMainWindow(): BrowserWindow | null
  getTrustedRendererUrl(): string
}

export function registerLocalSimulatorIpc(options: Options, session = new LocalSimulatorSession({
  ios: new IosSimulatorBackend(new XcodeSimulatorBackend(encodeSimulatorFrame), encodeSimulatorFrame),
  android: new AndroidSimulatorBackend(encodeSimulatorFrame)
})) {
  let owner: BrowserWindow | undefined
  let generation = 0
  let disposed = false
  let cancelTools = () => {}
  const revoke = () => {
    cancelTools()
    generation++
    void session.close().catch(() => console.warn('SIMULATOR_CLOSE_FAILED'))
  }
  const navigation = (event: { isMainFrame: boolean; isSameDocument: boolean }) => {
    if (event.isMainFrame && !event.isSameDocument) revoke()
  }
  function monitor(window: BrowserWindow) {
    if (owner === window) return
    if (owner) revoke()
    owner = window
    window.on('hide', revoke)
    window.on('minimize', revoke)
    const contents = window.webContents
    contents.on('did-start-navigation', navigation)
    contents.on('render-process-gone', revoke)
    contents.once('destroyed', () => {
      if (owner === window) {
        owner = undefined
        revoke()
      }
    })
  }

  function authorize(event: IpcMainInvokeEvent) {
    const window = options.getMainWindow()
    const { sender, senderFrame } = event
    // The general workbench guard also accepts auxiliary windows and RemoteClientSender.
    // Neither is a local simulator owner, even if its renderer URL matches exactly.
    if (!window || window.isDestroyed() || sender !== window.webContents || !senderFrame ||
        senderFrame !== sender.mainFrame || !trustedRendererSenderIsCurrent(
          event, window, { trustedRendererUrl: options.getTrustedRendererUrl(), surface: 'workbench' }
        )) throw new Error('SIMULATOR_NOT_ALLOWED')
    monitor(window)
    const epoch = generation
    return () => !disposed && generation === epoch && options.getMainWindow() === window &&
      !window.isDestroyed() && window.isVisible() && !window.isMinimized() &&
      !sender.isDestroyed() && sender.mainFrame === senderFrame && !senderFrame.detached
  }

  function handle(operation: string, run: (payload: unknown, current: () => boolean) => Promise<unknown>) {
    options.ipcMain.handle(`local-simulator:${operation}`, async (event, payload: unknown) => {
      const current = authorize(event)
      if (!current()) throw new Error('SIMULATOR_NOT_ALLOWED')
      try {
        const result = await run(payload, current)
        if (!current()) throw new Error('SIMULATOR_SESSION_ENDED')
        return result
      } catch (error) {
        const code = error instanceof Error && /^SIMULATOR_[A-Z_]+$/.test(error.message)
          ? error.message : 'SIMULATOR_COMMAND_FAILED'
        throw new Error(code)
      }
    })
  }
  handle('list', (p, current) => session.list(p, current))
  handle('start', (p, current) => session.start(p, current, async (id, launch) => {
    const { dialog, app } = await import('electron')
    const zh = app.getLocale().startsWith('zh')
    const win = options.getMainWindow()
    if (!win || !current()) throw new Error('SIMULATOR_NOT_ALLOWED')
    let wdaProject: string | undefined
    if (launch) {
      const choice = await dialog.showOpenDialog(win, { title: 'WebDriverAgent.xcodeproj', properties: ['openFile', 'openDirectory'] })
      if (choice.canceled || !choice.filePaths[0] || !current()) throw new Error('SIMULATOR_CANCELLED')
      wdaProject = choice.filePaths[0]
    }
    const result = await dialog.showMessageBox(win, {
      type: 'warning', defaultId: 0, cancelId: 0,
      buttons: zh ? ['取消', '允许本次连接'] : ['Cancel', 'Allow once'],
      message: zh ? '允许查看并操作这台真机？' : 'Allow viewing and controlling this physical device?',
      detail: id + (wdaProject ? `\n${zh ? '将执行所选工程的构建脚本并启动已安装的 WDA' : 'Run build scripts and start the installed WDA runner'}: ${wdaProject}` : '')
    })
    if (!current() || result.response !== 1) throw new Error('SIMULATOR_CANCELLED')
    return { wdaProject }
  }))
  handle('frame', p => session.frame(p))
  cancelTools = registerDeviceTools(handle, session, options.getMainWindow)
  handle('input', p => { cancelTools(); return session.input(p) })
  handle('stop', p => { cancelTools(); return session.stop(p) })
  return async () => {
    cancelTools()
    disposed = true
    await session.close()
  }
}
