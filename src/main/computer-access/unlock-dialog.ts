import { randomUUID } from 'node:crypto'
import { app, BrowserWindow, MessageChannelMain } from 'electron'
import { resolveNamedPreloadPath } from '../main-paths'
import { markProtectedWindowContents } from '../protected-window-contents'

// Only static application markup is loaded. The name and the one-shot reply port
// are delivered directly to this window's isolated preload after navigation.
const page = `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; form-action 'none'; base-uri 'none'">
<title>Kun · 解锁远端 Mac</title>
<style>
  :root { color-scheme: dark; font: 14px system-ui, sans-serif; background: #1d2834; color: #edf3fa }
  body { margin: 24px; line-height: 1.55 }
  h1 { font-size: 19px; margin: 0 0 8px; overflow: hidden; white-space: nowrap; text-overflow: ellipsis }
  p { margin: 0 0 18px; color: #bbc9d7 }
  input, button { font: inherit; color: inherit; background: transparent; border: 1px solid #637484; border-radius: 8px; padding: 8px 14px }
  input { box-sizing: border-box; width: 100%; margin-top: 6px; background: #111a24 }
  :focus-visible { outline: 2px solid #a5ead8; outline-offset: 1px }
  footer { display: flex; justify-content: flex-end; gap: 10px; margin-top: 22px }
  #submit { background: #a5ead8; border-color: #79c5b2; color: #102923; font-weight: 600 }
  button:disabled { opacity: .55 }
  #error { color: #ffb3a6; font-size: 13px }
</style></head><body>
<h1>解锁 <bdi id="device"></bdi></h1>
<p>Kun 会将密码加密发送给这台 Mac 验证，不保存密码。解锁后，Mac 本机也会显示桌面。</p>
<label for="password">Mac 登录密码</label>
<input id="password" type="password" maxlength="256" autocomplete="off" spellcheck="false" autocapitalize="none" disabled>
<div id="error" role="alert"></div>
<footer><button id="cancel">取消</button><button id="submit" disabled>解锁并查看桌面</button></footer>
</body></html>`
const url = 'data:text/html;charset=utf-8,' + encodeURIComponent(page)

export function promptMacPassword(parent: BrowserWindow, name: string): Promise<string | undefined> {
  const dialog = new BrowserWindow({
    parent, modal: true, show: false, width: 460, height: 305, useContentSize: true, resizable: false,
    backgroundColor: '#1d2834',
    autoHideMenuBar: true, title: 'Kun · 解锁远端 Mac',
    webPreferences: {
      preload: resolveNamedPreloadPath(app.getAppPath(), 'remote-desktop-unlock'),
      partition: 'kun-mac-unlock-' + randomUUID(), sandbox: true, contextIsolation: true,
      nodeIntegration: false, devTools: false, spellcheck: false, webviewTag: false
    }
  })
  dialog.setContentProtection(true)
  dialog.setMenu(null)
  const contents = dialog.webContents
  markProtectedWindowContents(contents)
  contents.setWindowOpenHandler(() => ({ action: 'deny' }))
  contents.on('will-navigate', event => event.preventDefault())
  contents.on('will-redirect', event => event.preventDefault())
  contents.session.setPermissionCheckHandler(() => false)
  contents.session.setPermissionRequestHandler((_wc, _permission, reply) => reply(false))
  contents.session.webRequest.onBeforeRequest((details, reply) => reply({ cancel: details.url !== url }))
  const { port1, port2 } = new MessageChannelMain()
  return new Promise(resolve => {
    let done = false
    const cancel = () => finish()
    const timer = setTimeout(cancel, 120_000)
    function finish(password?: string) {
      if (done) return
      done = true
      clearTimeout(timer)
      parent.removeListener('closed', cancel)
      port1.close()
      if (!dialog.isDestroyed()) dialog.destroy()
      resolve(password)
    }
    parent.once('closed', cancel)
    dialog.once('closed', cancel)
    dialog.once('blur', cancel)
    contents.once('render-process-gone', cancel)
    port1.on('message', ({ data }) => {
      if (done || dialog.isDestroyed() || !dialog.isFocused() || contents.getURL() !== url ||
          typeof data !== 'string' || !data || Buffer.byteLength(data) > 256) { cancel(); return }
      finish(data)
    })
    port1.start()
    void dialog.loadURL(url).then(() => {
      if (done || parent.isDestroyed() || contents.getURL() !== url) { cancel(); return }
      contents.postMessage('kun:mac-unlock-prompt', name, [port2])
      dialog.show()
    }).catch(cancel)
  })
}

export async function requestMacRecovery(parent: BrowserWindow, submit: boolean, current: () => boolean,
  getRecovery: () => Promise<ReturnType<typeof import('./mac-unlock').macUnlock>>) {
  try {
    const recovery = await getRecovery()
    const state = await recovery.status()
    if (!submit || state !== 'ready' || !current()) return state
    const password = await promptMacPassword(parent, recovery.name)
    if (!password) return 'cancelled'
    // A native modal can take a moment to return focus. Never bring a background viewer forward.
    for (let i = 0; i < 15 && !parent.isDestroyed() && !parent.isFocused(); i++)
      await new Promise(resolve => setTimeout(resolve, 50))
    if (!current()) return 'unavailable'
    // A user can spend longer in the dialog than the membership lease lasts.
    const fresh = await getRecovery()
    await fresh.submit(password)
    return current() ? 'unlocked' : 'unavailable'
  } catch (error) {
    // Only fixed status values cross back into the downloaded viewer.
    switch (error instanceof Error ? error.message : '') {
      case 'DESKTOP_UNLOCK_DENIED': return 'denied'
      case 'DESKTOP_UNLOCK_RATE_LIMITED': return 'limited'
      case 'INPUT_PERMISSION_REQUIRED': return 'accessibility'
      case 'DESKTOP_BUSY': return 'busy'
      case 'DESKTOP_CONTROL_REQUIRED': case 'REMOTE_SCOPE_REQUIRED': return 'permission'
      case 'DESKTOP_ALREADY_UNLOCKED': return 'unlocked'
      default: return 'unavailable'
    }
  }
}
