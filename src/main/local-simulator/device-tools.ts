import type { BrowserWindow } from 'electron'
import { z } from 'zod'
import { bindMobile, executeStep } from './mobile-bridge'
import type { LocalSimulatorSession } from './session'

const schema = z.strictObject({ viewId: z.uuid(), action: z.enum(['enable','disable','detect','run','logs','locate']), value: z.string().trim().min(1).max(256).optional() })
type Register = (name: string, callback: (payload: unknown, current: () => boolean) => Promise<unknown>) => void

export function registerDeviceTools(handle: Register, session: LocalSimulatorSession, window: () => BrowserWindow | null) {
  let unbind: (() => void) | undefined
  let version = 0
  let busy = false
  const cancel = () => { version++; unbind?.(); unbind = undefined }
  handle('inspect', async payload => {
    const { viewId, source } = z.strictObject({ viewId: z.uuid(), source: z.enum(['tree', 'ocr']) }).parse(payload)
    const device = session.device(viewId)
    if (busy) throw new Error('SIMULATOR_BUSY')
    busy = true
    try {
      const { observe } = await import('./observe')
      const frame = device.frame()
      const nodes = await observe(device.target, frame, source, device.current)
      if (!device.current() || frame.width !== device.frame().width || frame.height !== device.frame().height) throw new Error('SIMULATOR_SESSION_ENDED')
      return nodes
    } finally { busy = false }
  })
  handle('tools', async payload => {
    const { viewId, action, value } = schema.parse(payload)
    const device = session.device(viewId)
    cancel()
    if (action === 'disable') return ''
    const epoch = version
    const current = () => version === epoch && device.current()
    const { dialog, app } = await import('electron')
    const win = window()
    if (!win || !current()) throw new Error('SIMULATOR_SESSION_ENDED')
    const zh = app.getLocale().startsWith('zh')
    const approve = async (message: string, detail: string) => {
      const answer = await dialog.showMessageBox(win, { type: 'warning', message, detail: `${device.target.id}\n${detail}`,
        buttons: zh ? ['取消', '允许'] : ['Cancel', 'Allow'], defaultId: 0, cancelId: 0 })
      if (!current() || answer.response !== 1) throw new Error('SIMULATOR_CANCELLED')
    }
    if (action === 'enable' && value) {
      await approve(zh ? '允许本对话读取屏幕文字并操作设备？' : 'Allow this chat to read screen text and operate the device?', value)
      unbind = bindMobile(async (thread, step, signal) => {
        const live = () => current() && !signal.aborted && win.isFocused()
        if (!live() || thread !== value || busy) throw new Error('SIMULATOR_NOT_ALLOWED')
        busy = true
        try {
          const { observe } = await import('./observe')
          const notify = (text: string) => { if (live()) win.webContents.send('local-simulator:step', viewId, text) }
          notify(`AI · ${step.action} · ${step.target ?? step.expect ?? step.source}`)
          const result = await executeStep(step, async () => {
            const before = device.frame()
            const nodes = await observe(device.target, before, step.source, live)
            const after = device.frame()
            if (before.width !== after.width || before.height !== after.height ||
              (step.source === 'ocr' && step.action === 'tap' && before.image !== after.image)) throw new Error('SIMULATOR_SCREEN_CHANGED')
            return nodes
          }, async n => {
            if (!live()) throw new Error('SIMULATOR_SESSION_ENDED')
            await device.tap(n.x + n.width / 2, n.y + n.height / 2)
          }, live)
          notify(`AI · ${step.action} ${result.ok ? '✓' : '?'}`)
          return result
        } catch (error) {
          if (live()) win.webContents.send('local-simulator:step', viewId, `AI · ${step.action} ?`)
          throw error
        } finally { busy = false }
      })
      return 'enabled'
    }
    if (action === 'enable' || (action === 'locate' && !value)) throw new Error('SIMULATOR_INVALID_REQUEST')
    const choice = await dialog.showOpenDialog(win, { properties: ['openDirectory'] })
    const root = choice.filePaths[0]
    if (!current() || choice.canceled || !root) throw new Error('SIMULATOR_CANCELLED')
    if (action === 'run') await approve(zh ? '执行项目脚本、构建、安装并启动应用？仅运行可信项目。' : 'Run project scripts, build, install and launch? Only run trusted projects.', root)
    const { projectAction } = await import('./project')
    return projectAction(device.target, root, action, value ?? '', current)
  })
  return cancel
}
