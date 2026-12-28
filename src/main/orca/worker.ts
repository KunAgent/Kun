import { fork } from 'node:child_process'
import { mkdtemp, realpath, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { isAbsolute, join, relative, resolve, sep } from 'node:path'
import { workerSource } from './worker-runtime'

type Options = {
  root: string
  capabilities?: string[]
  supportedMethods?: string[]
  main: string
  id: string
  request: (method: string, args: unknown[]) => Promise<unknown>
  onExit: (error?: string) => void
}

type Worker = {
  command(id: string): Promise<unknown>
  message(panelId: string, data: unknown): Promise<unknown>
  event(name: string, payload: unknown): void
  stop(): Promise<void>
}

// Orca's worker surface, not a grant of permissions. In particular, never map
// user input to an executable or arguments. Broker must authorize each call.
const methods = [
  'workspace.readContext', 'workspace.list', 'workspace.open', 'workspace.rename', 'workspace.create',
  'project.list', 'project.setHidden', 'terminal.sendText', 'terminal.read', 'terminal.create',
  'terminal.list', 'terminal.focus', 'terminal.close', 'notifications.show', 'statusBar.update',
  'editor.open', 'commands.run', 'appearance.read', 'appearance.apply', 'agent.launch',
  'agent.resume', 'agent.listSessions', 'agents.list', 'automation.list', 'automation.create', 'automation.update',
  'automation.delete', 'storage.get', 'storage.set', 'storage.keys', 'storage.delete',
  'settings.get', 'settings.set', 'secrets.get', 'secrets.set', 'secrets.delete', 'secrets.protection'
]
const allowed = new Set([...methods, 'log', 'panel.post'])
const maxBytes = 1024 * 1024
const timeoutMs = 30_000

function describe(error: unknown) {
  return ((error instanceof Error ? error.message : String(error)) || 'Orca worker error').slice(0, 4096)
}

async function launch(file: string, cwd: string) {
  const env: NodeJS.ProcessEnv = { LANG: 'en_US.UTF-8' }
  if (process.platform === 'win32') env.SystemRoot = process.env.SystemRoot ?? 'C:\\Windows'
  const options = { cwd, env, execArgv: [] }
  if (process.versions.electron) {
    // Never fork the packaged app as Node: RunAsNode may be fused off.
    const { utilityProcess } = await import('electron')
    const child = utilityProcess.fork(file, [], { ...options, stdio: 'pipe', serviceName: 'Orca Worker' })
    child.stdout?.resume()
    child.stderr?.resume()
    return {
      child,
      send: (text: string) => child.postMessage(text),
      kill() {
        if (child.pid) {
          try { process.kill(child.pid, 'SIGKILL'); return } catch { /* already exiting */ }
        }
        child.kill()
      }
    }
  }
  const child = fork(file, [], { ...options, stdio: ['ignore', 'ignore', 'ignore', 'ipc'] })
  return {
    child,
    send: (text: string) => child.send(text),
    kill: () => child.kill('SIGKILL')
  }
}

type Pending = {
  resolve: (value: unknown) => void
  reject: (error: Error) => void
  timer: ReturnType<typeof setTimeout>
}

/** Trusted, explicitly authorized, pinned plugin code only. Process isolation
 * protects responsiveness, NOT files, credentials or OS access from hostile Node code.
 * message(panelId, { name, input }) maps to orca.panels.handle(name, ...).
 * request receives the wire method and [] or [params], not an arbitrary RPC target.
 */
export async function startOrcaWorker(opts: Options): Promise<Worker> {
  const root = await realpath(opts.root)
  const entry = await realpath(resolve(opts.root, opts.main))
  const path = relative(root, entry)
  if (isAbsolute(path) || path.startsWith('..' + sep) || !/\.m?[jt]s$/.test(opts.main) ||
      !/\.m?[jt]s$/.test(path) || !(await stat(entry)).isFile()) {
    throw Error('Invalid Orca worker entry')
  }
  const dir = await mkdtemp(join(tmpdir(), 'kun-orca-'))
  const file = join(dir, 'worker.cjs')
  const cleanup = () => rm(dir, { recursive: true, force: true })
  let transport: Awaited<ReturnType<typeof launch>>
  try {
    await writeFile(file, workerSource, { flag: 'wx', mode: 0o600 })
    transport = await launch(file, root)
  } catch (error) {
    await cleanup()
    throw error
  }

  const { child, send, kill } = transport
  const calls = new Map<number, Pending>()
  const broker = new Map<number, ReturnType<typeof setTimeout>>()
  let sequence = 0
  let stopping = false
  let terminating = false
  let exited = false
  let failure: string | undefined
  let finish!: () => void
  const closed = new Promise<void>(resolve => { finish = resolve })

  function clear() {
    for (const pending of calls.values()) {
      clearTimeout(pending.timer)
      pending.reject(Error(failure ?? 'Orca worker stopped'))
    }
    calls.clear()
    for (const timer of broker.values()) clearTimeout(timer)
    broker.clear()
  }
  function terminate(error?: string) {
    if (terminating || exited) return
    terminating = true
    failure = error
    clear()
    kill()
  }
  async function exit(code: number | null) {
    if (exited) return
    exited = true
    if (!terminating) failure = `Orca worker ${opts.id} exited unexpectedly (${code})`
    clear()
    try { await cleanup() } catch (error) { failure ??= describe(error) }
    finish()
    opts.onExit(failure)
  }

  function call(op: string, name?: string, data?: unknown): Promise<unknown> {
    return new Promise((resolve, reject) => {
      if (exited || terminating || (stopping && op !== 'stop')) throw Error(failure ?? 'Orca worker stopped')
      if (calls.size >= 128 && op !== 'stop') throw Error('Too many Orca worker calls')
      const id = ++sequence
      const text = JSON.stringify({ op, name, data, id })
      if (Buffer.byteLength(text) > maxBytes) throw Error('Orca IPC message too large')
      const timeout = op === 'stop' ? 2000 : op === 'start' ? 10_000 : timeoutMs
      const timer = setTimeout(() => terminate(`Orca ${op} timeout`), timeout)
      calls.set(id, { resolve, reject, timer })
      try { send(text) } catch (error) { terminate(describe(error)) }
    })
  }

  function reply(id: number, value?: unknown, error?: string) {
    if (!broker.has(id)) return // Already closed or timed out
    clearTimeout(broker.get(id))
    broker.delete(id)
    try {
      const text = JSON.stringify({ type: 'reply', id, value, error })
      if (Buffer.byteLength(text) > maxBytes) throw Error('Orca broker result too large')
      send(text)
    } catch (cause) { terminate(describe(cause)) }
  }
  async function request(id: number, method: string, args: unknown[]) {
    if (!allowed.has(method)) return reply(id, undefined, 'Unsupported Orca method: ' + method.slice(0, 128))
    try { reply(id, await opts.request(method, args)) }
    catch (error) { reply(id, undefined, describe(error)) }
  }
  function receive(text: unknown) {
    if (exited || terminating) return
    try {
      if (typeof text !== 'string' || Buffer.byteLength(text) > maxBytes) throw Error('Invalid Orca packet')
      const { type, id, value, error, method, args } = JSON.parse(text)
      if (!Number.isSafeInteger(id)) throw Error('Invalid Orca packet id')
      if (type === 'result') {
        const pending = calls.get(id)
        if (!pending) return
        calls.delete(id)
        clearTimeout(pending.timer)
        if (error) pending.reject(Error(String(error)))
        else pending.resolve(value)
      } else if (type === 'cancel') {
        // The Broker signature is not cancellable. Drop its late result and timer.
        clearTimeout(broker.get(id))
        broker.delete(id)
      } else if (type === 'request' && typeof method === 'string' && Array.isArray(args) &&
                 args.length <= 1 && !broker.has(id) && broker.size < 128) {
        broker.set(id, setTimeout(() => terminate('Orca broker timeout'), timeoutMs))
        void request(id, method, args)
      } else throw Error('Invalid Orca request')
    } catch (error) { terminate(describe(error)) }
  }

  child.on('message', receive)
  if ('postMessage' in child) {
    child.once('exit', exit)
    child.on('error', type => terminate(type))
  } else {
    child.once('exit', exit)
    child.once('close', exit) // failed spawn may emit close without exit
    child.on('error', error => terminate(describe(error)))
    child.once('disconnect', () => terminate('Orca worker disconnected'))
  }
  try {
    await call('start', undefined, { root, entry, methods: opts.supportedMethods ?? methods, capabilities: opts.capabilities ?? [] })
  } catch (error) {
    terminate(describe(error))
    await closed
    throw error
  }
  return {
    command: id => call('command', id),
    message: (panelId, data) => call('message', panelId, data),
    event: (name, payload) => { void call('event', name, payload).catch(() => {}) },
    async stop() {
      if (!stopping && !terminating && !exited) {
        stopping = true
        try { await call('stop'); terminate() }
        catch (error) { terminate(describe(error)) }
      }
      await closed
    }
  }
}
