// This static CJS bootstrap travels *inside* the main bundle. Do not interpolate plugin
// data, stringify bundled functions (Vite rewrites import()), or depend on a source tree.
// Only the forked process evaluates it. Node is NOT a sandbox for malicious plugins.
export const workerSource = String.raw`
'use strict'
const { readFileSync, statSync } = require('node:fs')
const { registerHooks, stripTypeScriptTypes } = require('node:module')
const { relative, isAbsolute, sep } = require('node:path')
const { fileURLToPath, pathToFileURL } = require('node:url')
const port = process.parentPort
// Electron may add or inherit environment variables despite fork({ env }).
for (const name of Object.keys(process.env)) {
  if (!/^(LANG|SystemRoot)$/i.test(name)) delete process.env[name]
}
const send = port ? value => port.postMessage(value) : process.send.bind(process)
const errorText = error => String(error?.message || error || 'Worker error').slice(0, 4096)
function post(packet) {
  const text = JSON.stringify(packet)
  if (Buffer.byteLength(text) > 1048576) throw Error('Orca IPC message too large')
  send(text)
}

// Load reviewed sources as ESM regardless of the enclosing package.json. Keep the
// native file URL (import.meta.url, relative modules); no compiler in the main process.
function installLoader(root) {
  function local(url) {
    if (!url?.startsWith('file:')) return false
    const path = relative(root, fileURLToPath(url))
    return path !== '..' && !path.startsWith('..' + sep) && !isAbsolute(path) && !path.split(sep).includes('node_modules')
  }
  registerHooks({
    resolve(specifier, context, next) {
      try { return next(specifier, context) } catch (error) {
        if (!local(context.parentURL) || !/^\.\.?\//.test(specifier) ||
            !['ERR_MODULE_NOT_FOUND', 'ERR_UNSUPPORTED_DIR_IMPORT'].includes(error.code)) throw error
        const target = new URL(specifier, context.parentURL)
        const base = target.pathname
        const candidates = /\.m?js$/.test(base) ? [base.replace(/js$/, 'ts')] :
          ['.ts', '.mts', '.js', '.mjs'].flatMap(ext => [base + ext, base + '/index' + ext])
        for (const path of candidates) {
          target.pathname = path
          if (local(target.href) && statSync(target, { throwIfNoEntry: false })?.isFile()) {
            return { url: target.href, shortCircuit: true }
          }
        }
        throw error
      }
    },
    load(url, context, next) {
      if (!local(url)) return next(url, context)
      const path = fileURLToPath(url)
      if (!/\.m?[jt]s$/.test(path)) return next(url, context)
      let source = readFileSync(path, 'utf8')
      if (path.endsWith('ts')) source = stripTypeScriptTypes(source, { mode: 'transform', sourceUrl: url })
      return { format: 'module', source, shortCircuit: true }
    }
  })
}

let sequence = 0
const pending = new Map()
function request(method, args, signal) {
  return new Promise((resolve, reject) => {
    signal?.throwIfAborted()
    if (typeof method !== 'string') throw TypeError('Expected Orca method name')
    if (pending.size >= 128) throw Error('Too many Orca host calls')
    const id = ++sequence
    function finish(value, error) {
      pending.delete(id)
      signal?.removeEventListener('abort', cancel)
      if (error) reject(error)
      else resolve(value)
    }
    function cancel() {
      finish(undefined, signal.reason || Error('Aborted'))
      post({ type: 'cancel', id })
    }
    pending.set(id, finish)
    signal?.addEventListener('abort', cancel, { once: true })
    try { post({ type: 'request', id, method, args }) }
    catch (error) { finish(undefined, error) }
  })
}
const notify = (method, ...args) => { void request(method, args).catch(() => {}) }
const call = (method, params, options) => request(method, params === undefined ? [] : [params], options?.signal)
const write = async (method, params) => { await call(method, params) }
const commands = new Map(), panels = new Map(), events = new Map()
const aliases = new Map([['worktree.created', 'workspace.created'], ['worktree.removed', 'workspace.removed']])
function register(table, name, handler) {
  if (typeof handler !== 'function') throw TypeError('Expected handler function')
  const entry = (...args) => handler(...args)
  table.set(name, entry)
  return { dispose() { if (table.get(name) === entry) table.delete(name) } }
}
function on(event, handler) {
  if (typeof handler !== 'function') throw TypeError('Expected event handler')
  const name = aliases.get(event) ?? event
  const set = events.get(name) ?? new Set()
  events.set(name, set)
  function listener(payload) {
    if ((event !== name || event === 'agent.status.changed') && payload?.workspaceId !== undefined &&
        payload.worktreeId === undefined) payload = { ...payload, worktreeId: payload.workspaceId }
    return handler(payload)
  }
  set.add(listener)
  if (name === 'workspace.changed') {
    void call('workspace.readContext').then(context => {
      if (set.has(listener)) return listener({ context })
    }).catch(() => {})
  }
  return { dispose() { set.delete(listener) } }
}
function bridgeName(name) {
  if (typeof name !== 'string' || !/^[A-Za-z0-9_.:-]{1,128}$/.test(name)) throw Error('Invalid panel method')
  return name
}
function api(methods, capabilities) {
  return Object.freeze({
    api: Object.freeze({ major: 1, minor: 9 }),
    grantedCapabilities: Object.freeze(capabilities), // the parent gates every request
    commands: { register: (id, handler) => register(commands, id, handler) },
    events: { on },
    host: { call, has: method => methods.includes(method) },
    panels: {
      handle: (name, handler) => register(panels, bridgeName(name), handler),
      post: (event, payload, options) => notify('panel.post', { event: bridgeName(event), payload,
        ...(options?.panel ? { panel: options.panel } : {}) })
    },
    storage: {
      get: async key => (await call('storage.get', { key }))?.value ?? null,
      set: (key, value) => write('storage.set', { key, value }),
      delete: key => write('storage.delete', { key }),
      keys: async () => {
        const keys = (await call('storage.keys'))?.keys
        return Array.isArray(keys) ? keys.filter(k => typeof k === 'string') : []
      },
      onDidChange: handler => on('storage.changed', handler)
    },
    settings: {
      get: async key => {
        const settings = (await call('settings.get'))?.settings ?? {}
        if (key === undefined) return settings
        return Object.hasOwn(settings, key) ? settings[key] : undefined
      },
      set: (key, value) => write('settings.set', { key, value }),
      onDidChange: handler => on('settings.changed', handler)
    },
    secrets: {
      get: async key => {
        const value = (await call('secrets.get', { key }))?.value
        return typeof value === 'string' ? value : null
      },
      set: (key, value) => write('secrets.set', { key, value }),
      delete: key => write('secrets.delete', { key })
    },
    log: message => notify('log', String(message))
  })
}

let deactivate
const lifetime = new AbortController()
async function dispatch({ op, name, data }) {
  const signal = lifetime.signal
  switch (op) {
    case 'start': {
      installLoader(data.root)
      const mod = await import(pathToFileURL(data.entry).href)
      if (typeof mod.default !== 'function') throw Error('Expected export default function activate(orca)')
      if (mod.deactivate !== undefined && typeof mod.deactivate !== 'function') throw Error('Invalid deactivate export')
      const activate = mod.default
      await activate(api(data.methods, data.capabilities))
      deactivate = mod.deactivate
      return
    }
    case 'command': {
      const handler = commands.get(name)
      if (!handler) throw Error('Unknown command: ' + name)
      return handler(undefined, { signal })
    }
    case 'message': {
      const handler = panels.get(data?.name)
      if (!handler) throw Error('Unknown panel request: ' + data?.name)
      const panel = { id: name, contributionId: name, surface: 'panel' }
      return handler(data.input, { panel, signal })
    }
    case 'event': {
      if (name === 'data.changed' && (data?.area === 'storage' || data?.area === 'settings')) {
        name = data.area + '.changed'
        data = { key: data.key }
      }
      const handlers = events.get(aliases.get(name) ?? name)
      for (const handler of handlers ?? []) {
        try { await handler(data) } catch (error) { notify('log', errorText(error)) }
      }
      return
    }
    case 'stop':
      lifetime.abort()
      await deactivate?.()
      return
  }
}
async function receive(text) {
  const packet = JSON.parse(text)
  if (packet.type === 'reply') {
    pending.get(packet.id)?.(packet.value, packet.error && Error(packet.error))
    return
  }
  const id = packet.id
  try { post({ type: 'result', id, value: await dispatch(packet) }) }
  catch (error) { post({ type: 'result', id, error: errorText(error) }) }
}
if (port) port.on('message', event => receive(event.data))
else {
  process.on('disconnect', () => process.exit(1))
  process.on('message', receive)
}
`
