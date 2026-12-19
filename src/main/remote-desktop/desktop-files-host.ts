import { app, BrowserWindow, dialog, nativeImage } from 'electron'
import { constants } from 'node:fs'
import { link, lstat, mkdtemp, open, rm, writeFile, type FileHandle } from 'node:fs/promises'
import { basename, dirname, isAbsolute, join } from 'node:path'
import { markProtectedWindowContents } from '../protected-window-contents'
import { withFileConsent } from './file-consent'

const channel = 'kun:desktop-files:1'
const block = 16380
const max = 32 * 1024 ** 2
type Meta = { name: string; size: number }
function check(ok: unknown): asserts ok { if (!ok) throw Error('INVALID_TRANSFER') }
function validate(value: unknown): asserts value is Meta {
  check(value && typeof value === 'object' && Object.keys(value).sort().join() === 'name,size')
  const { name, size } = value as Meta
  check(typeof name === 'string' && !!name && name === name.trim() && !name.endsWith('.') && Buffer.byteLength(name) <= 200 &&
    !/[<>:"/\\|?*\p{Cc}\p{Cf}\p{Cs}]/u.test(name) && !/^(con|aux|prn|nul|com[1-9¹²³]|lpt[1-9¹²³]) *(\.|$)/i.test(name) &&
    Number.isSafeInteger(size) && size >= 0 && size <= max)
}
function local(path: string) {
  check(isAbsolute(path) && !/^[\\/]{2}/.test(path) && !/[\p{Cc}\p{Cf}]/u.test(path))
}
const clean = (dir: string) => rm(dir, { recursive: true, force: true, maxRetries: 3 }).catch(() => {})

// Stage in the destination filesystem. Never truncate or unlink a user-selected path.
async function save(path: string, bytes: Buffer, verify: () => void) {
  verify()
  const stage = await mkdtemp(join(dirname(path), '.kun-transfer-'))
  try {
    const source = join(stage, 'data')
    verify(); await writeFile(source, bytes, { mode: 0o600, flag: 'wx' }); verify()
    await link(source, path)
  } finally { await clean(stage) }
}

export function bindDesktopFiles(window: BrowserWindow, role: 'capture' | 'viewer', url: string, active: () => boolean) {
  const contents = window.webContents, ipc = contents.ipc
  const viewer = role === 'viewer'
  let epoch = 0, count = 0, total = 0, offset = 0, busy = false, disposed = false
  let mode: 'source' | 'drop' | 'target' | 'ready' | undefined
  let file: Meta | undefined, data: Buffer | undefined, destination: string | undefined
  let directory: string | undefined, dragPath: string | undefined, source: FileHandle | undefined
  let modified = 0, prompt: BrowserWindow | undefined, abort = new AbortController()
  function live() {
    try { return !disposed && !window.isDestroyed() && !contents.isDestroyed() && contents.getURL() === url && active() }
    catch { return false }
  }
  function trusted(event: Electron.IpcMainInvokeEvent | Electron.IpcMainEvent) {
    return live() && event.sender === contents && event.senderFrame === contents.mainFrame && event.senderFrame.url === url
  }
  function reset() {
    epoch++; abort.abort(); abort = new AbortController()
    if (prompt && !prompt.isDestroyed()) prompt.destroy()
    prompt = undefined
    if (source) void source.close().catch(() => {})
    source = undefined
    mode = file = data = destination = dragPath = undefined; offset = 0
    if (directory) void clean(directory)
    directory = undefined
  }
  function reserve(meta: Meta) {
    validate(meta); check((total += meta.size) <= 4 * max); file = meta
  }
  function parent(id: number) {
    if (viewer) return window
    if (prompt) return prompt
    // A visible parent is required for asynchronous, abortable sheets on macOS.
    const sheet = prompt = new BrowserWindow({ width: 440, height: 140, title: 'Kun · 远程桌面文件互传',
      resizable: false, minimizable: false, maximizable: false, autoHideMenuBar: true,
      webPreferences: { sandbox: true, nodeIntegration: false, contextIsolation: true } })
    markProtectedWindowContents(sheet.webContents)
    sheet.setContentProtection(true)
    sheet.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
    sheet.webContents.on('will-navigate', event => event.preventDefault())
    sheet.once('closed', () => {
      if (id !== epoch || !live()) return
      reset(); contents.send(channel + ':cancel')
    })
    return sheet
  }
  function progress(id: number, text: string) {
    if (viewer) return
    const signal = abort.signal
    void dialog.showMessageBox(parent(id), { type: 'info', message: text, detail: file!.name + ' · ' + file!.size + ' B',
      buttons: ['取消传输'], cancelId: 0, signal }).then(() => {
      if (id !== epoch || signal.aborted || !live()) return
      reset(); contents.send(channel + ':cancel')
    }).catch(() => { if (id === epoch && live()) { reset(); contents.send(channel + ':cancel') } })
  }
  function update() {
    if (!prompt || !file) return
    const fraction = offset / (file.size || 1)
    prompt.setTitle(`文件互传 · ${Math.floor(fraction * 100)}%`); prompt.setProgressBar(fraction)
  }
  async function chooseDestination(meta: Meta, verify: () => void) {
    verify()
    const answer = await dialog.showSaveDialog(parent(epoch), { title: `另存远程文件 · ${meta.size} B（仅限新文件）`,
      defaultPath: join(app.getPath('downloads'), meta.name), buttonLabel: '保存新文件', properties: ['showOverwriteConfirmation'] })
    verify(); if (answer.canceled) return
    const path = answer.filePath
    check(path); local(path); validate({ name: basename(path), size: meta.size })
    try { await lstat(path); throw Error('EXISTS') } catch (e) { check((e as NodeJS.ErrnoException).code === 'ENOENT') }
    verify(); return path
  }
  async function operation(op: string, arg: unknown, id: number) {
    const verify = () => check(id === epoch && live())
    verify()
    if (op === 'pick' || op === 'drop' || op === 'accept' || op === 'accept-save') {
      check(!mode && ++count <= 32)
      if (op === 'accept' || op === 'accept-save') {
        check(viewer || op === 'accept')
        const temporary = viewer && op === 'accept'
        validate(arg); reserve(arg)
        const decision = await withFileConsent(async () => {
          verify()
          const result = await dialog.showMessageBox(parent(id), { type: 'question', message: '接收来自远程桌面的文件？',
            detail: `${arg.name}\n${arg.size} B · 请仅接收可信文件`, buttons: ['拒绝', temporary ? '接收至临时区' : '选择位置并接收'],
            defaultId: 0, cancelId: 0, noLink: true, signal: abort.signal })
          verify(); if (result.response !== 1) return false
          if (temporary) return true
          destination = await chooseDestination(arg, verify); return !!destination
        })
        verify(); if (!decision) return false
        mode = 'target'; data = Buffer.alloc(arg.size); progress(id, '正在接收远程文件'); return true
      }
      return withFileConsent(async () => {
        verify()
        let path: string | undefined, meta: Meta
        if (op === 'drop') { check(viewer); validate(arg); meta = arg }
        else {
          check(arg === undefined)
          const result = await dialog.showOpenDialog(parent(id), { title: viewer ? '选择发送到远端的文件' : '对方请求文件 · 由你选择发回的文件',
            properties: ['openFile', 'noResolveAliases'], buttonLabel: '选择一个文件' })
          verify(); if (result.canceled || result.filePaths.length !== 1) return null
          path = result.filePaths[0]; local(path)
          const original = await lstat(path); verify(); check(original.isFile())
          meta = { name: basename(path), size: original.size }
          validate(meta)
          const handle = await open(path, constants.O_RDONLY | (constants.O_NOFOLLOW || 0) | (constants.O_NONBLOCK || 0))
          try {
            const stat = await handle.stat(); verify()
            check(stat.isFile() && stat.size === original.size && stat.dev === original.dev && stat.ino === original.ino && stat.ctimeMs === original.ctimeMs)
            source = handle; modified = stat.ctimeMs
          } catch (error) { await handle.close(); throw error }
        }
        reserve(meta); verify()
        const result = await dialog.showMessageBox(parent(id), { type: 'question', message: '将这个文件发送给远程桌面对端？',
          detail: `${path ?? meta.name}\n${meta.size} B`, buttons: ['取消', '确认发送'], cancelId: 0, defaultId: 0, noLink: true, signal: abort.signal })
        verify(); if (result.response !== 1) return null
        mode = path ? 'source' : 'drop'; progress(id, '等待对方接收或正在发送'); return meta
      })
    }
    check(file)
    if (op === 'read') {
      check(arg === offset && offset < file.size)
      const length = Math.min(block, file.size - offset)
      if (mode === 'drop') { check(viewer); offset += length; return length }
      check(mode === 'source' && source)
      const handle = source, chunk = new Uint8Array(length)
      const { bytesRead } = await handle.read(chunk, 0, length, offset)
      const stat = await handle.stat(); verify()
      check(bytesRead === length && stat.size === file.size && stat.ctimeMs === modified)
      offset += length; update(); return chunk
    }
    check(data)
    if (op === 'write') {
      check(mode === 'target' && arg instanceof Uint8Array && arg.byteLength > 0 && arg.byteLength === Math.min(block, file.size - offset))
      data.set(arg, offset); offset += arg.byteLength; update(); return
    }
    if (op === 'finish') {
      check(mode === 'target' && offset === file.size)
      if (viewer) {
        const dir = await mkdtemp(join(app.getPath('temp'), 'kun-received-'))
        try {
          verify(); directory = dir
          const path = join(dir, file.name)
          await writeFile(path, data, { flag: 'wx', mode: 0o600 }); verify()
          if (destination) await save(destination, data, verify)
          verify(); dragPath = path
        } catch (e) { await clean(dir); throw e }
      } else {
        check(destination); await save(destination, data, verify); verify(); abort.abort(); data = undefined
        prompt?.removeAllListeners('closed'); prompt?.destroy(); prompt = undefined
      }
      mode = 'ready'; return true
    }
    check(viewer && mode === 'ready' && op === 'save')
    const meta = file
    const path = await withFileConsent(() => chooseDestination(meta, verify))
    verify(); if (!path) return false
    await save(path, data, verify); return true
  }
  ipc.handle(channel, async (event, op, arg) => {
    check(trusted(event))
    if (op === 'reset') { reset(); return }
    check(!busy); busy = true
    if (mode === 'ready' && ['accept', 'accept-save', 'pick', 'drop'].includes(op)) reset()
    const id = epoch
    try {
      const result = await operation(op, arg, id); check(id === epoch && live())
      if (result === null || (result === false && op !== 'save')) reset()
      return result
    } catch {
      if (id === epoch && op !== 'save') reset()
      throw Error('FILE_TRANSFER_FAILED')
    } finally { busy = false }
  })
  const drag = (event: Electron.IpcMainEvent) => {
    if (!trusted(event) || !viewer || !window.isFocused() || mode !== 'ready' || !dragPath) return
    const icon = nativeImage.createFromBitmap(Buffer.alloc(4 * 20 * 24, Buffer.from([255,120,91,255])), { width: 20, height: 24 })
    try { contents.startDrag({ file: dragPath, icon }) } catch { /* Save As remains available */ }
  }
  ipc.on(channel + ':drag', drag)
  const timer = setInterval(() => { if ((busy || mode) && !live()) reset() }, 250)
  function dispose() {
    if (disposed) return
    disposed = true; clearInterval(timer); reset()
    ipc.removeHandler(channel); ipc.removeListener(channel + ':drag', drag)
  }
  contents.once('destroyed', dispose); contents.once('render-process-gone', dispose)
  return dispose
}
