import { randomUUID } from 'node:crypto'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { join, posix } from 'node:path'
import { BrowserWindow, session, type IpcMain, type IpcMainInvokeEvent } from 'electron'
import { z } from 'zod'

type Options = {
  parent: BrowserWindow
  files: Map<string, Buffer>
  entry: string
  id: string
  title: string
  supportedMethods?: string[]
  request: (method: string, args: unknown[]) => Promise<unknown>
  onClose: () => void
}

type Panel = { close(): void; post(message: unknown): void }

const channel = 'kun:orca-panel:v1'
const maxInput = 64 * 1024
const bridgeName = z.string().regex(/^[A-Za-z0-9_.:-]{1,128}$/)
const domainEvents = ['workspace.created', 'workspace.removed', 'workspace.changed', 'agent.status.changed', 'editor.typography.changed'] as const
const key = z.string().min(1).max(256).refine(k => !['__proto__', 'prototype', 'constructor'].includes(k))
const read = z.strictObject({ key })
const write = z.strictObject({ key, value: z.json() })
const empty = z.strictObject({}).optional()
// The broker still authorizes each capability for the plugin bound to this panel.
// In particular neither plugin identity nor the caller's panel id comes from HTML.
const methods = new Map<string, z.ZodType>([
  ['plugin.request', z.strictObject({ name: bridgeName, input: z.json().optional(),
    timeoutMs: z.number().int().min(1).max(120_000).optional() })],
  ['events.subscribe', z.strictObject({ event: z.enum(domainEvents) })],
  ['workspace.readContext', empty], ['workspace.list', empty],
  ['agents.list', z.strictObject({ workspaceId: z.string().max(128).optional() }).optional()],
  ['notifications.show', z.strictObject({ title: z.string().max(120), body: z.string().max(1000).optional() })],
  ['storage.get', read], ['storage.set', write], ['storage.delete', read], ['storage.keys', empty],
  ['settings.get', empty], ['settings.set', write],
  ['secrets.get', read], ['secrets.set', z.strictObject({ key, value: z.string() })],
  ['secrets.delete', read], ['secrets.protection', empty]
])

const mime = new Map(Object.entries({
  '.html': 'text/html', '.htm': 'text/html', '.css': 'text/css', '.js': 'text/javascript',
  '.mjs': 'text/javascript', '.json': 'application/json', '.txt': 'text/plain', '.svg': 'image/svg+xml',
  '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp',
  '.avif': 'image/avif', '.gif': 'image/gif', '.ico': 'image/x-icon', '.woff': 'font/woff',
  '.woff2': 'font/woff2', '.otf': 'font/otf', '.ttf': 'font/ttf', '.mp3': 'audio/mpeg',
  '.wav': 'audio/wav', '.ogg': 'audio/ogg', '.mp4': 'video/mp4', '.webm': 'video/webm'
}))
const headers = {
  'Content-Security-Policy': [
    "default-src 'none'", "script-src 'self' 'unsafe-inline'", "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data:", "font-src 'self' data:", "media-src 'self'", "connect-src 'self'",
    "worker-src 'none'", "frame-src 'none'", "frame-ancestors 'none'", "object-src 'none'",
    "base-uri 'none'", "form-action 'none'", 'sandbox allow-scripts allow-same-origin'
  ].join('; '),
  'X-DNS-Prefetch-Control': 'off', 'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer', 'Cache-Control': 'no-store'
}

function safePart(s: string) {
  return s.length > 0 && !/[. ]$/.test(s) && !/[\\/:%?#]/.test(s) && !/\p{Cc}/u.test(s)
}

function resources(files: Map<string, Buffer>, entry: string, origin: string) {
  if (!/\.html?$/i.test(entry) || !files.has(entry)) throw Error('Invalid Orca panel entry')
  const assets = new Map<string, { bytes: Buffer; type: string }>()
  let total = 0
  for (const [path, bytes] of files) {
    if (path.length > 4096 || !path.split('/').every(safePart) || !Buffer.isBuffer(bytes)) {
      throw Error('Invalid Orca package path')
    }
    const type = mime.get(posix.extname(path).toLowerCase())
    if (!type || (type === 'text/html' && path !== entry)) continue
    total += bytes.length
    if (total > 128 * 1024 * 1024 || assets.size >= 4096) throw Error('Orca panel package too large')
    assets.set(path, { bytes: Buffer.from(bytes), type })
  }
  if (!assets.has(entry)) throw Error('Invalid Orca panel entry')
  const prefix = origin + '/'
  // Check raw segments before URL normalization. No filesystem lookup, fallback or redirect.
  function find(url: string) {
    if (!url.startsWith(prefix) || url.length > 16384) return
    try {
      const parts = url.slice(prefix.length).split(/[?#]/, 1)[0].split('/').map(decodeURIComponent)
      if (parts.every(safePart)) return assets.get(parts.join('/'))
    } catch { /* malformed escape */ }
  }
  return {
    url: prefix + entry.split('/').map(encodeURIComponent).join('/'),
    find,
    serve(request: Request) {
      const asset = request.method === 'GET' && find(request.url)
      if (!asset) return new Response(null, { status: 404, headers })
      const type = asset.type.startsWith('text/') ? asset.type + '; charset=utf-8' : asset.type
      return new Response(Buffer.from(asset.bytes), { headers: { ...headers, 'Content-Type': type } })
    }
  }
}

// Static sandboxed CJS, independent of the main bundle's location/minification. Only
// JSON strings cross the bridge; AbortSignal and disposable listeners stay in the page.
const preloadSource = (available: string[]) => String.raw`
'use strict'
const { contextBridge, ipcRenderer } = require('electron')
const channel = ${JSON.stringify(channel)}
if (process.isMainFrame) {
  const invoke = text => typeof text === 'string' && text.length <= ${maxInput}
    ? ipcRenderer.invoke(channel, text) : Promise.resolve('{"error":"too_large"}')
  const subscribe = fn => { ipcRenderer.on(channel, (_event, text) => fn(text)) }
  contextBridge.executeInMainWorld({
    args: [invoke, subscribe, ${JSON.stringify(available)}, ${JSON.stringify(domainEvents)}],
    func: (invoke, subscribe, methods, domainEvents) => {
      for (const name of ['RTCPeerConnection', 'webkitRTCPeerConnection']) {
        Object.defineProperty(window, name, { value: undefined, writable: false, configurable: false })
      }
      window.navigation?.addEventListener('navigate', e => { if (e.cancelable) e.preventDefault() })
      const listeners = new Map(), messages = new Map(), changes = new Map(), subscribed = new Set()
      function listen(map, name, fn) {
        if (typeof fn !== 'function') throw new TypeError('Expected a listener')
        const set = map.get(name) || new Set()
        const entry = value => fn(value)
        map.set(name, set.add(entry))
        return Object.freeze({ dispose() {
          if (set.delete(entry) && !set.size) map.delete(name)
        } })
      }
      subscribe(text => {
        const p = JSON.parse(text)
        const map = p.kind === 'event' ? listeners : p.kind === 'changed' ? changes : messages
        const payload = p.kind === 'changed' ? Object.freeze({ key: p.key }) : p.payload
        for (const fn of Array.from(map.get(p.area || p.event) || [])) {
          try { Promise.resolve(fn(payload)).catch(console.error) } catch (e) { console.error(e) }
        }
      })
      function failure(code) {
        return Object.assign(new Error(code), { code, retryable: ['timeout', 'rate_limited'].includes(code) })
      }
      async function call(method, params, options) {
        const signal = options?.signal
        if (signal?.aborted) throw failure('cancelled')
        if (!methods.includes(method)) throw failure('unknown_method')
        const text = JSON.stringify({ method, params })
        let abort
        try {
          const result = invoke(text)
          const reply = JSON.parse(await (signal ? Promise.race([result, new Promise((_, reject) => {
            abort = () => reject(failure('cancelled'))
            signal.addEventListener('abort', abort, { once: true })
          })]) : result))
          if (reply.error) throw failure(reply.error)
          return reply.value
        } finally { if (abort) signal.removeEventListener('abort', abort) }
      }
      const write = async (method, params) => { await call(method, params) }
      const orca = {
        api: Object.freeze({ major: 1, minor: 2 }), locale: navigator.language,
        host: Object.freeze({ call, has: method => methods.includes(method) }),
        on(event, fn) {
          const sub = listen(listeners, event, fn)
          if (domainEvents.includes(event) && !subscribed.has(event)) {
            subscribed.add(event)
            call('events.subscribe', { event }).catch(() => subscribed.delete(event))
          }
          return sub
        },
        plugin: Object.freeze({
          async request(name, input, options) {
            const params = { name: String(name), input }
            if (typeof options?.timeoutMs === 'number' && options.timeoutMs > 0)
              params.timeoutMs = Math.min(120000, Math.ceil(options.timeoutMs))
            return (await call('plugin.request', params, options))?.output
          },
          on: (event, fn) => listen(messages, String(event), fn)
        }),
        storage: Object.freeze({
          get: async key => (await call('storage.get', { key: String(key) }))?.value ?? null,
          set: (key, value) => write('storage.set', { key: String(key), value }),
          delete: key => write('storage.delete', { key: String(key) }),
          keys: async () => (await call('storage.keys'))?.keys,
          onDidChange: fn => listen(changes, 'storage', fn)
        }),
        settings: Object.freeze({
          async get(key) {
            const all = (await call('settings.get'))?.settings ?? {}
            return key === undefined ? all : Object.hasOwn(all, key) ? all[key] : undefined
          },
          set: (key, value) => write('settings.set', { key: String(key), value }),
          onDidChange: fn => listen(changes, 'settings', fn)
        }),
        secrets: Object.freeze({
          get: async key => (await call('secrets.get', { key: String(key) }))?.value,
          set: (key, value) => write('secrets.set', { key: String(key), value: String(value) }),
          delete: key => write('secrets.delete', { key: String(key) })
        })
      }
      Object.defineProperty(window, 'orca', { value: Object.freeze(orca) })
    }
  })
  ipcRenderer.invoke(channel, 'ready').catch(() => {})
}
`

function push(message: unknown, id: string) {
  if (!message || typeof message !== 'object') return
  const { panel, kind, event, payload, area, key: changed } = message as Record<string, unknown>
  if (panel !== undefined && panel !== id) return
  if (kind === 'changed') {
    if ((area === 'storage' || area === 'settings') && key.safeParse(changed).success)
      return { kind, area, key: changed }
  } else if (bridgeName.safeParse(event).success) {
    return { kind: kind === 'event' ? 'event' : 'message', event, payload }
  }
}

export async function openOrcaPanel(opts: Options): Promise<Panel> {
  if (opts.parent.isDestroyed() || !opts.id || opts.id.length > 256) throw Error('Invalid Orca panel owner')
  const available = [...methods.keys()].filter(method => !opts.supportedMethods || opts.supportedMethods.includes(method))
  const token = 'orca-' + randomUUID()
  const pkg = resources(opts.files, opts.entry, 'kun-app://' + token)
  const isolated = session.fromPartition(token, { cache: false })
  // CSP/webRequest don't cover speculative connections or TURN over TCP. Own the
  // refusing endpoint until the guest is gone, including for loopback destinations.
  const proxy = createServer(socket => { socket.on('error', () => {}); socket.destroy() })
  let win: BrowserWindow | undefined
  let ipc: IpcMain | undefined
  let directory: string | undefined
  let registered = false, closed = false, ready = false, loaded = false
  let budget = 200, resetAt = Date.now() + 10_000
  let opening: ReturnType<typeof setTimeout> | undefined
  const pending = new Set<() => void>()
  const prevent = (e: { preventDefault(): void }) => e.preventDefault()
  const denyDevice = (e: Electron.Event, _details: unknown, reply: () => void) => { prevent(e); reply() }
  function denySerial(e: Electron.Event, _ports: unknown, _wc: unknown, reply: (port: string) => void) {
    prevent(e)
    reply('')
  }

  function close() {
    if (closed) return
    closed = true
    clearTimeout(opening)
    opts.parent.off('closed', close)
    ipc?.removeHandler(channel)
    for (const cancel of pending) cancel()
    if (win && !win.isDestroyed()) win.destroy()
    if (registered) isolated.protocol.unhandle('kun-app')
    isolated.webRequest.onBeforeRequest(null)
    isolated.off('will-download', prevent)
    isolated.off('preconnect', prevent)
    isolated.off('select-hid-device', denyDevice)
    isolated.off('select-usb-device', denyDevice)
    isolated.off('select-serial-port', denySerial)
    isolated.setPermissionCheckHandler(null)
    isolated.setPermissionRequestHandler(null)
    isolated.setDevicePermissionHandler(null)
    isolated.setDisplayMediaRequestHandler(null)
    void isolated.closeAllConnections().catch(() => {}).finally(() => proxy.close())
    void isolated.clearStorageData().catch(() => {})
    void isolated.clearCache().catch(() => {})
    if (directory) void rm(directory, { recursive: true, force: true }).catch(() => {})
    opts.onClose()
  }

  function receive(event: IpcMainInvokeEvent, text: unknown) {
    const deny = (error: string) => JSON.stringify({ error })
    if (closed || !win || win.isDestroyed() || event.sender !== win.webContents ||
        event.senderFrame !== event.sender.mainFrame || event.senderFrame.url !== pkg.url) return deny('not_permitted')
    if (text === 'ready') { ready = true; return '{}' }
    if (!ready || typeof text !== 'string' || Buffer.byteLength(text) > maxInput) return deny('too_large')
    if (Date.now() >= resetAt) { budget = 200; resetAt = Date.now() + 10_000 }
    if (--budget < 0 || pending.size >= 64) return deny('rate_limited')
    try {
      const { method, params } = JSON.parse(text)
      const schema = methods.get(method)
      if (!schema || !available.includes(method)) return deny('unknown_method')
      const parsed = schema.safeParse(params)
      if (!parsed.success) return deny('invalid_params')
      const args = parsed.data === undefined ? [] : [parsed.data]
      const timeout = method === 'plugin.request' ? params.timeoutMs ?? 30_000 : 30_000
      return new Promise<string>(resolve => {
        const cancel = () => finish(deny('cancelled'))
        const timer = setTimeout(() => finish(deny('timeout')), timeout)
        function finish(reply: string) {
          if (!pending.delete(cancel)) return
          clearTimeout(timer)
          resolve(reply)
        }
        pending.add(cancel)
        void Promise.resolve().then(() => {
          if (!closed) return opts.request(method, args)
        }).then(value => {
          if (!pending.has(cancel)) return
          const reply = JSON.stringify({ value })
          finish(Buffer.byteLength(reply) > 1024 * 1024 ? deny('too_large') : reply)
        }).catch(() => finish(deny('action_failed')))
      })
    } catch { return deny('invalid_params') }
  }

  try {
    directory = await mkdtemp(join(tmpdir(), 'kun-orca-panel-'))
    const preload = join(directory, 'panel.cjs')
    await writeFile(preload, preloadSource(available), { flag: 'wx', mode: 0o600 })
    await new Promise<void>((resolve, reject) => {
      proxy.once('error', reject)
      proxy.listen(0, '127.0.0.1', () => { proxy.off('error', reject); resolve() })
    })
    proxy.unref()
    proxy.on('error', close)
    const address = proxy.address()
    if (!address || typeof address === 'string') throw Error('Orca isolation unavailable')
    await isolated.setProxy({ mode: 'fixed_servers', proxyRules: `127.0.0.1:${address.port}`, proxyBypassRules: '<-loopback>' })
    if (closed || opts.parent.isDestroyed()) throw Error('Orca panel parent closed')
    isolated.setSpellCheckerEnabled(false)
    isolated.setPermissionCheckHandler(() => false)
    isolated.setPermissionRequestHandler((_wc, _permission, reply) => reply(false))
    isolated.setDevicePermissionHandler(() => false)
    isolated.setDisplayMediaRequestHandler((_req, reply) => reply(null))
    isolated.on('will-download', prevent)
    isolated.on('preconnect', prevent)
    isolated.on('select-hid-device', denyDevice)
    isolated.on('select-usb-device', denyDevice)
    isolated.on('select-serial-port', denySerial)
    isolated.webRequest.onBeforeRequest((d, reply) => {
      const owner = !closed && win && !win.isDestroyed() &&
        (d.webContentsId === undefined || d.webContentsId === win.webContents.id)
      const main = d.resourceType === 'mainFrame'
      const allowed = owner && d.method === 'GET' && (main ? !loaded && d.url === pkg.url :
        ['script', 'stylesheet', 'image', 'font', 'media', 'xhr', 'other'].includes(d.resourceType) && !!pkg.find(d.url))
      if (main && allowed) loaded = true
      reply({ cancel: !allowed })
    })
    isolated.protocol.handle('kun-app', pkg.serve)
    registered = true
    win = new BrowserWindow({
      parent: opts.parent, title: opts.title, width: 860, height: 620, show: false, autoHideMenuBar: true,
      webPreferences: {
        session: isolated, preload, sandbox: true, contextIsolation: true,
        nodeIntegration: false, nodeIntegrationInWorker: false, nodeIntegrationInSubFrames: false,
        webviewTag: false, webSecurity: true, allowRunningInsecureContent: false,
        devTools: false, plugins: false, spellcheck: false, disableDialogs: true, navigateOnDragDrop: false,
        additionalArguments: ['--blink-settings=dnsPrefetchingEnabled=false']
      }
    })
    opts.parent.once('closed', close)
    win.once('closed', close)
    win.setMenu(null)
    const wc = win.webContents
    wc.setWebRTCIPHandlingPolicy('disable_non_proxied_udp')
    wc.setWindowOpenHandler(() => ({ action: 'deny' }))
    wc.on('will-navigate', prevent)
    wc.on('will-frame-navigate', prevent)
    wc.on('will-redirect', prevent)
    wc.on('will-attach-webview', prevent)
    wc.on('will-prevent-unload', prevent)
    wc.on('page-title-updated', prevent)
    wc.on('select-bluetooth-device', (event, _list, reply) => { event.preventDefault(); reply('') })
    // srcdoc/about:blank frames and history changes need not reach webRequest.
    wc.on('frame-created', (_event, { frame }) => { if (frame?.parent) queueMicrotask(close) })
    wc.on('did-navigate-in-page', close)
    wc.on('did-navigate', (_event, url) => { if (url !== pkg.url) close() })
    wc.once('render-process-gone', close)
    wc.once('preload-error', close)
    wc.once('unresponsive', close)
    ipc = wc.ipc
    ipc.handle(channel, receive)
    opening = setTimeout(close, 15_000)
    await win.loadURL(pkg.url)
    clearTimeout(opening)
    if (closed || !ready || wc.getURL() !== pkg.url) throw Error('Orca panel bridge unavailable')
    win.show()
    return {
      close,
      post(message) {
        if (closed || wc.isDestroyed() || wc.mainFrame.url !== pkg.url) return
        const packet = push(message, opts.id)
        if (!packet) return
        try {
          const text = JSON.stringify(packet)
          if (Buffer.byteLength(text) <= 256 * 1024) wc.mainFrame.send(channel, text)
        } catch { /* not a serializable worker post, or already detached */ }
      }
    }
  } catch (error) {
    close()
    throw error
  }
}
