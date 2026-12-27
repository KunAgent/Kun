import { EventEmitter } from 'node:events'
import { describe, expect, it, vi } from 'vitest'
import type { IPty } from 'node-pty'

vi.mock('../../../kun/src/process/owned-process.js', () => ({
  registerOwnedProcessGroup: vi.fn(async () => ({ stop: vi.fn(async () => {}) }))
}))

import { registerTerminalPtyIpc, type RegisterTerminalPtyIpcOptions } from './terminal-pty-ipc'
import { registerOwnedProcessGroup } from '../../../kun/src/process/owned-process.js'
import { TERMINAL_MAX_SESSIONS } from '../../shared/terminal'
import { prepareWindowsOwnedPty, stopWindowsOwnedProcess } from '../../../kun/src/process/owned-process-windows.js'

vi.mock('../../../kun/src/process/owned-process-windows.js', () => ({
  prepareWindowsOwnedPty: vi.fn(), stopWindowsOwnedProcess: vi.fn(async () => undefined)
}))

type PtySpawn = Pick<typeof import('node-pty'), 'spawn'>['spawn']

type FakePtyModule = {
  spawn: PtySpawn
  written: string[]
  kill: () => void
  dataCb?: (chunk: string) => void
  exitCb?: (result: { exitCode: number; signal?: number }) => void
  spawnArgs?: { file: string; args: string[]; options: { env?: Record<string, string> } }
}

function fakePtyModule(): FakePtyModule {
  const exitCallbacks = new Set<(result: { exitCode: number; signal?: number }) => void>()
  const emitExit = (result: { exitCode: number; signal?: number }): void => {
    for (const cb of [...exitCallbacks]) cb(result)
  }
  const holder: FakePtyModule = {
    written: [],
    kill: vi.fn(() => emitExit({ exitCode: 1 })),
    spawn(file: string, args: string | string[], options): IPty {
      const argv = Array.isArray(args) ? args : [args]
      // POSIX gate wraps the spawn as `/bin/sh -c script kun-pty-gate
      // <marker> <token> <file> ...argv` — echo the marker back so the gate
      // opens, exactly like the real stty/printf handshake.
      const marker = argv[3] ?? ''
      const pty = {
        pid: 4242,
        onData: (cb: (chunk: string) => void) => {
          holder.dataCb = cb
          queueMicrotask(() => cb(`${marker}\n`))
          return { dispose: vi.fn() }
        },
        onExit: (cb: (result: { exitCode: number; signal?: number }) => void) => {
          exitCallbacks.add(cb)
          holder.exitCb = emitExit
          return { dispose: () => exitCallbacks.delete(cb) }
        },
        write: (data: string) => { holder.written.push(data) },
        resize: vi.fn(),
        kill: holder.kill,
        process: 'sh'
      } as unknown as IPty
      holder.spawnArgs = { file, args: argv, options: options as { env?: Record<string, string> } }
      return pty
    }
  }
  return holder
}

type RuntimeFetch = (path: string, init?: { method?: string; body?: string }) => Promise<Response>

function setup(
  runtimeFetch: RuntimeFetch,
  ptyModule: FakePtyModule = fakePtyModule(),
  extra: Pick<RegisterTerminalPtyIpcOptions, 'resolveKunCli' | 'loadPty'> = {}
) {
  const handlers = new Map<string, (...args: never[]) => unknown>()
  const mainFrame = { processId: 10, routingId: 20, detached: false, url: 'http://127.0.0.1:5173/index.html' }
  const sender = Object.assign(new EventEmitter(), {
    id: 7,
    mainFrame,
    isDestroyed: (): boolean => false,
    send: vi.fn()
  })
  const mainWindow = { isDestroyed: () => false, webContents: sender }
  const controller = registerTerminalPtyIpc({
    ipcMain: {
      handle: (name: string, handler: (...args: never[]) => unknown) => handlers.set(name, handler)
    } as never,
    getMainWindow: () => mainWindow as never,
    getTrustedRendererUrl: () => 'http://127.0.0.1:5173/index.html',
    logError: vi.fn(),
    runtimeFetch,
    loadPty: async () => ptyModule,
    ...extra
  })
  return {
    controller,
    sender,
    mainFrame,
    ptyModule,
    handlers,
    call: (name: string, args: unknown) =>
      handlers.get(name)!({ sender, senderFrame: mainFrame } as never, args as never)
  }
}

function fakeRuntime(calls: Array<{ path: string; body: unknown }>): RuntimeFetch {
  return async (path, init) => {
    calls.push({ path, body: init?.body ? JSON.parse(init.body) : undefined })
    if (path === '/v1/execution-units') {
      return new Response(JSON.stringify({
        unitId: 'tu_77',
        tokens: { workerCallback: 'kgw_worker', hookIngest: 'kgw_hook' },
        endpoint: 'http://127.0.0.1:18899',
        launch: { command: '/usr/local/bin/claude', argv: ['--dangerously-skip-permissions'], taskFlag: '-t', admissionId: 'proof_77',
          args: ['--settings', '/tmp/ade/hooks/tu_77.json'], env: { KUN_HOOK_DIR: '/tmp/ade/hooks/tu_77' } }
      }), { status: 200 })
    }
    if (path === '/v1/execution-units/tu_77/validate-launch') return new Response(JSON.stringify({ command: '/usr/local/bin/claude' }), { status: 200 })
    return new Response('{}', { status: 200 })
  }
}

describe.skipIf(process.platform === 'win32')('terminal session accounting', () => {
  it('reclaims 100 naturally exited sessions without killing dead PIDs or accumulating listeners', async () => {
    const modules: FakePtyModule[] = []
    const { controller, call, sender } = setup(fakeRuntime([]), undefined, {
      loadPty: async () => {
        const backend = fakePtyModule()
        modules.push(backend)
        return backend
      }
    })
    const stops = vi.fn(async () => {})
    for (let i = 0; i < 100; i++) {
      vi.mocked(registerOwnedProcessGroup).mockResolvedValueOnce({ stop: stops })
      expect(await call('terminal:create', { sessionId: `exit-${i}` })).toMatchObject({ ok: true })
      expect(controller.hasOpenOrPendingSessions()).toBe(true)
      modules[i].exitCb!({ exitCode: 0 })
    }
    await vi.waitFor(() => expect(controller.hasOpenOrPendingSessions()).toBe(false))
    expect(controller.listSessionIds()).toEqual([])
    expect(stops).toHaveBeenCalledTimes(100)
    expect(sender.listenerCount('destroyed')).toBe(1)
    expect(sender.send.mock.calls.filter(([name]) => name === 'terminal:exit')).toHaveLength(100)
    for (const backend of modules) expect(backend.kill).not.toHaveBeenCalled()
  })

  it('reserves distinct IDs before backend load and allows coalescing and live replay at capacity', async () => {
    let release!: () => void
    const blocked = new Promise<void>((resolve) => { release = resolve })
    const modules: FakePtyModule[] = []
    const loadPty = vi.fn(async () => {
      await blocked
      const backend = fakePtyModule()
      modules.push(backend)
      return backend
    })
    const { controller, call, sender } = setup(fakeRuntime([]), undefined, { loadPty })
    const create = (sessionId: string) => call('terminal:create', { sessionId })
    const requests = Array.from({ length: 32 }, (_, i) => create(`tab-${i}`))
    const duplicate = create('tab-0')
    expect(controller.hasOpenOrPendingSessions()).toBe(true)
    expect(controller.listSessionIds()).toEqual([])
    release()
    const results = await Promise.all(requests)
    expect(loadPty).toHaveBeenCalledTimes(TERMINAL_MAX_SESSIONS)
    for (const result of results.slice(0, 16)) expect(result).toMatchObject({ ok: true })
    for (const result of results.slice(16)) expect(result).toMatchObject({ ok: false, message: expect.stringContaining('limit 16') })
    expect(await duplicate).toEqual(results[0])
    expect(controller.listSessionIds()).toHaveLength(16)
    modules[0].dataCb!('live output')
    sender.send.mockClear()
    expect(await create('tab-0')).toMatchObject({ ok: true, replayed: true })
    expect(sender.send).toHaveBeenCalledWith('terminal:data', { sessionId: 'tab-0', data: expect.stringContaining('live output') })
    expect(await create('extra')).toMatchObject({ ok: false })
    modules[1].exitCb!({ exitCode: 0 })
    expect(await create('extra')).toMatchObject({ ok: true })
    await controller.disposeAllAndWait()
    expect(controller.hasOpenOrPendingSessions()).toBe(false)
  })

  it('releases failed reservations and cancels a replacement queued behind the old tree', async () => {
    let finish!: () => void
    const sweep = new Promise<void>((resolve) => { finish = resolve })
    vi.mocked(registerOwnedProcessGroup).mockResolvedValueOnce({ stop: () => sweep })
    const backend = fakePtyModule()
    const loadPty = vi.fn(async () => backend).mockRejectedValueOnce(new Error('load failed'))
    const { controller, call } = setup(fakeRuntime([]), undefined, { loadPty })
    const sessionId = 'retry'
    await expect(call('terminal:create', { sessionId })).rejects.toThrow('load failed')
    expect(controller.hasOpenOrPendingSessions()).toBe(false)
    expect(await call('terminal:create', { sessionId })).toMatchObject({ ok: true })
    backend.exitCb!({ exitCode: 0 })
    const replacement = call('terminal:create', { sessionId })
    await Promise.resolve()
    const closing = call('terminal:dispose', sessionId)
    finish()
    expect(await replacement).toMatchObject({ ok: false })
    expect(await closing).toBe(true)
    expect(loadPty).toHaveBeenCalledTimes(2)
    expect(controller.hasOpenOrPendingSessions()).toBe(false)
  })

  it.each(['dispose', 'exit'])('cleans up ownership acquired after %s during setup without releasing the gate', async (action) => {
    const stop = vi.fn(async () => {})
    let finish!: () => void
    const registration = new Promise<{ stop: typeof stop }>((resolve) => { finish = () => resolve({ stop }) })
    const register = vi.fn(() => registration)
    vi.mocked(registerOwnedProcessGroup).mockImplementationOnce(register)
    const { controller, call, ptyModule } = setup(fakeRuntime([]))
    const sessionId = 'registering'
    const creating = call('terminal:create', { sessionId })
    await vi.waitFor(() => expect(register).toHaveBeenCalledOnce())
    const closing = action === 'dispose' ? call('terminal:dispose', sessionId) : ptyModule.exitCb!({ exitCode: 1 })
    expect(controller.hasOpenOrPendingSessions()).toBe(true)
    finish()
    expect(await creating).toMatchObject({ ok: false })
    if (action === 'dispose') expect(await closing).toBe(true)
    expect(ptyModule.written).toEqual([])
    expect(stop).toHaveBeenCalledOnce()
    expect(ptyModule.kill).toHaveBeenCalledTimes(action === 'dispose' ? 1 : 0)
    expect(controller.hasOpenOrPendingSessions()).toBe(false)
  })

  it('keeps workspace cleanup blocked and reports a failed descendant sweep at shutdown', async () => {
    const stop = vi.fn(async () => { throw new Error('tree still running') })
    vi.mocked(registerOwnedProcessGroup).mockResolvedValueOnce({ stop })
    const { controller, call, ptyModule } = setup(fakeRuntime([]))
    await call('terminal:create', { sessionId: 'failed-stop' })
    ptyModule.exitCb!({ exitCode: 0 })
    await expect(controller.disposeAllAndWait()).rejects.toThrow('Failed to stop terminal process trees')
    expect(controller.hasOpenOrPendingSessions()).toBe(true)
    expect(ptyModule.kill).not.toHaveBeenCalled()
  })

  it('waits for owned cleanup and ignores stale callbacks after same-ID replacement', async () => {
    let finish!: () => void
    const stop = vi.fn(() => new Promise<void>((resolve) => { finish = resolve }))
    vi.mocked(registerOwnedProcessGroup).mockResolvedValueOnce({ stop })
    const old = fakePtyModule()
    const next = fakePtyModule()
    const calls: Array<{ path: string; body: unknown }> = []
    const loadPty = vi.fn(async () => next).mockResolvedValueOnce(old)
    const { controller, sender, call } = setup(fakeRuntime(calls), undefined, { loadPty })
    const sessionId = 'reused'
    await call('terminal:create', { sessionId, agent: { harnessId: 'claude-code', title: 'test' } })
    old.exitCb!({ exitCode: 2 })
    await vi.waitFor(() => expect(stop).toHaveBeenCalledOnce())
    expect(controller.hasOpenOrPendingSessions()).toBe(true)
    expect(controller.processInfo(sessionId)).toBeNull()
    const replacement = call('terminal:create', { sessionId })
    expect(loadPty).toHaveBeenCalledOnce()
    finish()
    expect(await replacement).toMatchObject({ ok: true })
    sender.send.mockClear()
    old.exitCb!({ exitCode: 9 })
    old.dataCb!('late')
    expect(sender.send).not.toHaveBeenCalled()
    expect(calls.filter(({ path }) => path.endsWith('/exit'))).toHaveLength(1)
    expect(await call('terminal:write', { sessionId, data: 'still live' })).toBe(true)
    expect(next.written.at(-1)).toBe('still live')
    expect(old.kill).not.toHaveBeenCalled()
    await controller.disposeAllAndWait()
    expect(stop).toHaveBeenCalledOnce()
  })
})

describe('terminal agent PTY launch', () => {
  it.each(['expired', 'cancelled', 'normal'])('releases the Windows suspended gate only after final validation: %s', async outcome => {
    const platform = Object.getOwnPropertyDescriptor(process, 'platform')!
    Object.defineProperty(process, 'platform', { value: 'win32' })
    const release = vi.fn()
    vi.mocked(prepareWindowsOwnedPty).mockResolvedValue({
      command: 'controlled-launcher.exe', args: [], env: {},
      bind: async child => child, release, abort: async () => undefined
    })
    const calls: Array<{ path: string; body: unknown }> = []
    const base = fakeRuntime(calls)
    let validations = 0
    let invalidateSender = () => {}
    const runtime: RuntimeFetch = async (path, init) => {
      if (path.endsWith('/validate-launch') && ++validations === 2) {
        expect(release).not.toHaveBeenCalled()
        await Promise.resolve()
        if (outcome === 'expired') return new Response(JSON.stringify({ message: 'proof expired at final check' }), { status: 409 })
        if (outcome === 'cancelled') invalidateSender()
      }
      return base(path, init)
    }
    try {
      const { sender, call, ptyModule } = setup(runtime)
      invalidateSender = () => { vi.spyOn(sender, 'isDestroyed').mockReturnValue(true) }
      const result = await call('terminal:create', { sessionId: `windows-${outcome}`,
        agent: { harnessId: 'claude-code', title: 'test' } })
      expect(validations).toBe(2)
      expect(ptyModule.spawnArgs?.file).toBe('controlled-launcher.exe')
      if (outcome === 'normal') {
        expect(result).toMatchObject({ ok: true })
        expect(release).toHaveBeenCalledOnce()
        await call('terminal:dispose', `windows-${outcome}`)
      } else {
        expect(result).toMatchObject({ ok: false, message: expect.stringContaining(outcome === 'expired' ? 'proof expired' : 'stopping') })
        expect(release).not.toHaveBeenCalled()
        expect(stopWindowsOwnedProcess).toHaveBeenCalled()
      }
    } finally {
      Object.defineProperty(process, 'platform', platform)
      vi.mocked(prepareWindowsOwnedPty).mockReset()
      vi.mocked(stopWindowsOwnedProcess).mockClear()
    }
  })


  it('registers the unit, injects callback env, and launches the harness command', async () => {
    const calls: Array<{ path: string; body: unknown }> = []
    const { ptyModule, call } = setup(fakeRuntime(calls))
    const result = await call('terminal:create', {
      sessionId: 'agent-1',
      cwd: '/ws/task',
      agent: { harnessId: 'claude-code', title: 'claude term', task: 'fix the flake' }
    }) as { ok: boolean }
    expect(result.ok).toBe(true)
    expect(calls[0]).toMatchObject({
      path: '/v1/execution-units',
      body: {
        kind: 'terminal-agent',
        harnessId: 'claude-code',
        title: 'claude term',
        workspace: { path: '/ws/task', kind: 'local' }
      }
    })
    // args: gate argv = [marker, token, file, ...argv] — the harness command
    // comes from the checked Runtime snapshot, flags+task and hooks follow.
    const spawned = ptyModule.spawnArgs!
    expect(spawned.args[5]).toBe('/usr/local/bin/claude')
    const taskArg = spawned.args[8]
    // The injected task carries the callback appendix.
    expect(taskArg).toMatch(/^fix the flake\n---\nReporting back to Kun/)
    expect(taskArg).toContain('$KUN_CLI" worker progress')
    expect(spawned.args.slice(6)).toEqual([
      '--dangerously-skip-permissions', '-t', taskArg,
      '--settings', '/tmp/ade/hooks/tu_77.json'
    ])
    const env = spawned.options.env ?? {}
    expect(env.KUN_UNIT_ID).toBe('tu_77')
    expect(env.KUN_WORKER_TOKEN).toBe('kgw_worker')
    expect(env.KUN_HOOK_TOKEN).toBe('kgw_hook')
    expect(env.KUN_WORKER_ENDPOINT).toBe('http://127.0.0.1:18899')
    expect(env.KUN_HOOK_DIR).toBe('/tmp/ade/hooks/tu_77')
    expect(calls.filter((call) => call.path.endsWith('/validate-launch'))).toEqual([
      { path: '/v1/execution-units/tu_77/validate-launch', body: { admissionId: 'proof_77' } },
      { path: '/v1/execution-units/tu_77/validate-launch', body: { admissionId: 'proof_77' } }
    ])
  })

  it('puts the bundled kun bin dir first on PATH and exports KUN_CLI', async () => {
    const calls: Array<{ path: string; body: unknown }> = []
    const resolveKunCli = vi.fn(async () => ({
      binDir: '/opt/kun/bin',
      cliPath: '/opt/kun/bin/kun'
    }))
    const { ptyModule, call } = setup(fakeRuntime(calls), fakePtyModule(), { resolveKunCli })
    const result = await call('terminal:create', {
      sessionId: 'agent-cli',
      agent: { harnessId: 'claude-code', title: 'claude term', task: 'fix it' }
    }) as { ok: boolean }
    expect(result.ok).toBe(true)
    expect(resolveKunCli).toHaveBeenCalledOnce()
    const env = ptyModule.spawnArgs!.options.env ?? {}
    expect(env.KUN_CLI).toBe('/opt/kun/bin/kun')
    expect(env.PATH?.startsWith('/opt/kun/bin')).toBe(true)
  })

  it('still launches the agent when kun CLI resolution fails', async () => {
    const calls: Array<{ path: string; body: unknown }> = []
    const { ptyModule, call } = setup(fakeRuntime(calls), fakePtyModule(), {
      resolveKunCli: async () => { throw new Error('no cli') }
    })
    const result = await call('terminal:create', {
      sessionId: 'agent-cli-null',
      agent: { harnessId: 'claude-code', title: 'claude term' }
    }) as { ok: boolean }
    expect(result.ok).toBe(true)
    const env = ptyModule.spawnArgs!.options.env ?? {}
    expect(env.KUN_CLI).toBeUndefined()
  })

  it('reports exit and interrupt hints for agent sessions only', async () => {
    const calls: Array<{ path: string; body: unknown }> = []
    const { ptyModule, call } = setup(fakeRuntime(calls))
    await call('terminal:create', {
      sessionId: 'agent-1',
      agent: { harnessId: 'claude-code', title: 'claude term' }
    })
    // A bare Ctrl+C write posts an interrupt hint (throttled to one per 1.5s).
    await call('terminal:write', { sessionId: 'agent-1', data: '\x03' })
    await call('terminal:write', { sessionId: 'agent-1', data: '\x03' })
    const hints = calls.filter((c) => c.path.endsWith('/interrupt-hint'))
    expect(hints).toHaveLength(1)
    ptyModule.exitCb?.({ exitCode: 2 })
    await new Promise((resolve) => setTimeout(resolve, 10))
    expect(calls.at(-1)).toMatchObject({
      path: '/v1/execution-units/tu_77/exit',
      body: { exitCode: 2 }
    })
  })

  it('does not emit agent traffic for plain terminals', async () => {
    const calls: Array<{ path: string; body: unknown }> = []
    const { call } = setup(fakeRuntime(calls))
    await call('terminal:create', { sessionId: 'plain-1', cwd: '/ws' })
    await call('terminal:write', { sessionId: 'plain-1', data: '\x03' })
    expect(calls).toHaveLength(0)
  })

  it('closes the registered unit when the agent spawn fails', async () => {
    const calls: Array<{ path: string; body: unknown }> = []
    const ptyModule = fakePtyModule()
    ptyModule.spawn = () => { throw new Error('spawn EACCES') }
    const { call } = setup(fakeRuntime(calls), ptyModule)
    const result = await call('terminal:create', {
      sessionId: 'agent-x',
      agent: { harnessId: 'claude-code', title: 't' }
    }) as { ok: boolean; message: string }
    expect(result.ok).toBe(false)
    expect(calls.at(-1)?.path).toBe('/v1/execution-units/tu_77/exit')
  })

  it('rejects disabled profiles at the Runtime boundary without spawning a PTY', async () => {
    const { ptyModule, call } = setup(async () => new Response(JSON.stringify({
      message: 'Test and enable this Agent profile before launching it'
    }), { status: 409 }))
    expect(await call('terminal:create', { sessionId: 'disabled-agent', agent: { harnessId: 'claude-code', title: 't' } }))
      .toMatchObject({ ok: false, message: expect.stringContaining('Test and enable') })
    expect(ptyModule.spawnArgs).toBeUndefined()
  })

  it('revalidates after asynchronous CLI setup and rejects an expired or disabled proof', async () => {
    const calls: Array<{ path: string; body: unknown }> = []
    const base = fakeRuntime(calls)
    let disabled = false
    const runtime: RuntimeFetch = async (path, init) => path.endsWith('/validate-launch') && disabled
      ? new Response(JSON.stringify({ message: 'Terminal Agent readiness proof expired; test it again' }), { status: 409 })
      : base(path, init)
    const { ptyModule, call } = setup(runtime, fakePtyModule(), {
      resolveKunCli: async () => { disabled = true; return null }
    })
    expect(await call('terminal:create', { sessionId: 'expired-agent', agent: { harnessId: 'claude-code', title: 't' } }))
      .toMatchObject({ ok: false, message: expect.stringContaining('readiness proof expired') })
    expect(ptyModule.spawnArgs).toBeUndefined()
    expect(calls.at(-1)).toMatchObject({ path: '/v1/execution-units/tu_77/exit' })
  })

  it('does not replace the checked command when Runtime validation reports a different executable', async () => {
    const calls: Array<{ path: string; body: unknown }> = []
    const base = fakeRuntime(calls)
    const runtime: RuntimeFetch = async (path, init) => path.endsWith('/validate-launch')
      ? new Response(JSON.stringify({ command: '/other/claude' }), { status: 200 }) : base(path, init)
    const { ptyModule, call } = setup(runtime)
    expect(await call('terminal:create', { sessionId: 'changed-command', agent: { harnessId: 'claude-code', title: 't' } }))
      .toMatchObject({ ok: false, message: expect.stringContaining('command changed before launch') })
    expect(ptyModule.spawnArgs).toBeUndefined()
  })

  it.skipIf(process.platform === 'win32')('never opens the owned POSIX gate when the profile changes during ownership registration', async () => {
    const calls: Array<{ path: string; body: unknown }> = []
    const base = fakeRuntime(calls)
    let validations = 0
    const runtime: RuntimeFetch = async (path, init) => {
      if (path.endsWith('/validate-launch') && ++validations === 2) return new Response(JSON.stringify({
        message: 'Agent profile changed before launch; test it again'
      }), { status: 409 })
      return base(path, init)
    }
    const { ptyModule, call } = setup(runtime)
    expect(await call('terminal:create', { sessionId: 'changed-after-spawn', agent: { harnessId: 'claude-code', title: 't' } }))
      .toMatchObject({ ok: false, message: expect.stringContaining('profile changed before launch') })
    expect(ptyModule.written).toEqual([])
    expect(calls.at(-1)).toMatchObject({ path: '/v1/execution-units/tu_77/exit' })
  })

  it('rejects a launch response without an admission token instead of guessing a command', async () => {
    const calls: Array<{ path: string; body: unknown }> = []
    const base = fakeRuntime(calls)
    const runtime: RuntimeFetch = async (path, init) => {
      const response = await base(path, init)
      if (path !== '/v1/execution-units') return response
      const body = await response.json()
      delete body.launch.admissionId
      return new Response(JSON.stringify(body), { status: 200 })
    }
    const { ptyModule, call } = setup(runtime)
    expect(await call('terminal:create', { sessionId: 'missing-admission', agent: { harnessId: 'claude-code', title: 't' } }))
      .toMatchObject({ ok: false, message: expect.stringContaining('checked terminal Agent command') })
    expect(ptyModule.spawnArgs).toBeUndefined()
  })

  it('rejects untrusted senders across terminal:create, write, resize, and dispose before payload validation', async () => {
    const { handlers, mainFrame, ptyModule } = setup(fakeRuntime([]))
    const untrusted = { sender: { id: 99 }, senderFrame: mainFrame } as never
    for (const channel of ['terminal:create', 'terminal:write', 'terminal:resize', 'terminal:dispose']) {
      await expect(handlers.get(channel)!(untrusted, null as never)).rejects.toThrow(/trusted workbench frame/)
    }
    expect(ptyModule.spawnArgs).toBeUndefined()
  })
})
