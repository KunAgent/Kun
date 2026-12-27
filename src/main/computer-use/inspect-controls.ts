import type { HostActionContext } from '../../../kun/src/adapters/computer-use/host-control'
import type { KundiveNative } from '../kundive/protocol'
import { desktopInputArbiter } from '../remote-desktop/input-arbiter'

export type ControlReader = {
  open(invalidate: () => void): KundiveNative
  permitted(): Promise<boolean>
  confirm(app: string, title: string, signal: AbortSignal): Promise<boolean>
}

/** A read-only, one-shot grant. No global enumeration, values, native handles, tokens or
 * actionable refs are returned. A screenshot does not grant accessibility access. */
export async function readControls(reader: ControlReader, app: string, title: string, context: HostActionContext) {
  if (!context.sessionId || !app.trim() || !title.trim() || /[\p{Cc}\u202a-\u202e\u2066-\u2069]/u.test(app + title)) throw Error('invalid_window')
  const generation = desktopInputArbiter.idleGeneration()
  const abort = new AbortController()
  const invalidate = () => abort.abort()
  const check = () => {
    if (abort.signal.aborted || context.signal?.aborted || desktopInputArbiter.idleGeneration() !== generation) throw Error('stale')
  }
  check()
  const native = reader.open(invalidate)
  const stop = () => { invalidate(); native.stop() }
  const timeout = setTimeout(stop, 30000)
  context.signal?.addEventListener('abort', stop, { once: true })
  try {
    if (!await reader.permitted() || !(await native.request('permissions')).accessibility) throw Error('permissions')
    check()
    if (!await reader.confirm(app, title, abort.signal)) throw Error('denied')
    check()
    const matches = (await native.request('windows')).filter(w => w.app === app && w.title === title)
    if (matches.length !== 1) throw Error('ambiguous_window')
    check()
    const observed = await native.request('observe', { mode: 'guide', windowId: matches[0].id, controls: true, image: false })
    if (!await reader.permitted()) throw Error('permissions')
    check()
    return observed.controls.filter(c => c.label && !/secure|password|edit|text|input/i.test(c.role) && c.actions.includes('press'))
      .slice(0, 60).map(c => ({ role: c.role.slice(0, 48), label: c.label.slice(0, 100), enabled: c.enabled }))
  } finally {
    clearTimeout(timeout)
    context.signal?.removeEventListener('abort', stop)
    stop()
  }
}

export async function inspectControls(appName: string, title: string, context: HostActionContext) {
  const { app, dialog } = await import('electron')
  const { createKundiveNative } = await import('../kundive/native')
  const { getComputerUsePermissions } = await import('../services/computer-use-permissions')
  const { withFileConsent } = await import('../remote-desktop/file-consent')
  return readControls({
    open: invalidate => createKundiveNative(invalidate),
    permitted: async () => (await getComputerUsePermissions()).accessibility === 'granted',
    confirm: (name, caption, signal) => withFileConsent(async () => {
      if (signal.aborted) return false
      const zh = app.getLocale().startsWith('zh')
      const result = await dialog.showMessageBox({ type: 'question', title: 'Kun', defaultId: 0, cancelId: 0, signal,
        message: zh ? '允许 AI 读取这个窗口的控件名称和状态一次？' : 'Allow AI to read control labels and states in this window once?',
        detail: `${name}\n${caption}`,
        buttons: zh ? ['取消', '仅允许一次'] : ['Cancel', 'Allow once'] })
      return !signal.aborted && result.response === 1
    })
  }, appName, title, context)
}
