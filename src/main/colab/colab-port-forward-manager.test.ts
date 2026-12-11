import { EventEmitter, once } from 'node:events'
import { PassThrough } from 'node:stream'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { ColabStateSnapshot } from '../../shared/colab/colab-types'
import type { ColabService } from './colab-service'

const mocks = vi.hoisted(() => ({
  spawn: vi.fn(),
  readFile: vi.fn(),
  mkdir: vi.fn(),
  rm: vi.fn()
}))

vi.mock('node:child_process', () => ({
  spawn: mocks.spawn
}))

vi.mock('node:fs/promises', () => ({
  readFile: mocks.readFile,
  mkdir: mocks.mkdir,
  rm: mocks.rm
}))

vi.mock('node:net', () => ({
  createServer: () => {
    const srv = new EventEmitter() as EventEmitter & {
      listen: (_port: number, _host: string, cb: () => void) => void
      close: (cb: () => void) => void
    }
    srv.listen = (_port, _host, cb) => queueMicrotask(cb)
    srv.close = (cb) => queueMicrotask(cb)
    return srv
  },
  createConnection: () => {
    const sock = new EventEmitter() as EventEmitter & {
      setTimeout: (_ms: number) => void
      destroy: () => void
    }
    sock.setTimeout = () => undefined
    sock.destroy = () => undefined
    queueMicrotask(() => sock.emit('error', new Error('refused')))
    return sock
  }
}))

import { ColabPortForwardManager, colabSessionKnownHostsPath } from './colab-port-forward-manager'

function makeSnapshot(running: boolean): ColabStateSnapshot {
  return {
    cli: { state: 'ready', version: '0.1.0', pythonVersion: '3.11', venvPath: '/tmp/venv' },
    connections: [],
    workspaceConnections: {},
    oauthPending: null,
    lastLoginOutcome: null,
    sessions: running
      ? [{
          id: 'sess-1',
          connectionId: 'conn-1',
          sessionName: 'kun-nb',
          phase: 'running'
        } as ColabStateSnapshot['sessions'][number]]
      : [],
    untrackedSessions: [],
    lastRunsByWorkspace: {}
  }
}

function makeFakeChild() {
  const child = Object.assign(new EventEmitter(), {
    stdin: new PassThrough(),
    stdout: new PassThrough(),
    stderr: new PassThrough()
  })
  return Object.assign(child, {
    kill: vi.fn(() => {
      queueMicrotask(() => child.emit('close', 0))
      return true
    })
  })
}

function createHarness(options: { platform?: NodeJS.Platform; pythonPath?: string } = {}) {
  let listener: ((snapshot: ColabStateSnapshot) => void) | null = null
  const platform = options.platform ?? 'linux'
  const root = platform === 'win32' ? 'C:\\Users\\研发 & QA!^100%\\Colab' : '/tmp/colab/conn-1'
  const separator = platform === 'win32' ? '\\' : '/'
  const sessionsJsonPath = `${root}${separator}sessions.json`
  const pythonPath = options.pythonPath ?? (platform === 'win32' ? `${root}\\venv\\Scripts\\python.exe` : '/tmp/venv/bin/python')
  const service = {
    subscribe: (fn: (snapshot: ColabStateSnapshot) => void) => {
      listener = fn
      return () => { listener = null }
    },
    getSnapshot: vi.fn(async () => makeSnapshot(true)),
    credentials: {
      materializeRuntimeToken: vi.fn(async () => '/tmp/colab/token.json')
    },
    isolation: {
      prepareConnectionEnvironment: vi.fn(async () => ({
        paths: {
          sessionsJsonPath,
          sshKeyPath: `${root}${separator}id_ed25519`
        },
        env: {}
      }))
    },
    cli: { venvPythonPath: pythonPath }
  } as unknown as ColabService

  return {
    sessionsJsonPath,
    pythonPath,
    expectedKnownHosts: colabSessionKnownHostsPath(sessionsJsonPath, 'sess-1', platform),
    emitSnapshot: (snapshot: ColabStateSnapshot) => listener?.(snapshot),
    manager: new ColabPortForwardManager(service, platform)
  }
}

describe('ColabPortForwardManager lifecycle races and known_hosts cleanup', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mocks.readFile.mockResolvedValue('{"kun-nb":{"endpoint":"m-1"}}')
    mocks.mkdir.mockResolvedValue(undefined)
    mocks.rm.mockResolvedValue(undefined)
    mocks.spawn.mockImplementation(() => makeFakeChild())
  })

  it('cleans up session known_hosts when the session ends after the last forward was already stopped', async () => {
    const { manager, emitSnapshot, expectedKnownHosts } = createHarness()
    try {
      const started = await manager.startForward({ sessionId: 'sess-1', remotePort: 7860 })
      expect(started.ok).toBe(true)
      if (!started.ok) return
      await vi.waitFor(() => expect(mocks.spawn).toHaveBeenCalledTimes(1))

      expect(manager.stopForward(started.forward.id)).toEqual({ ok: true })
      expect(mocks.rm).not.toHaveBeenCalled()

      emitSnapshot(makeSnapshot(false))
      await vi.waitFor(() => {
        expect(mocks.rm).toHaveBeenCalledWith(expectedKnownHosts, { force: true })
      })
    } finally {
      manager.shutdown()
    }
  })

  it('uses literal Windows Python arguments, relays bytes in both directions and stops both processes', async () => {
    const ssh = makeFakeChild()
    const proxy = makeFakeChild()
    mocks.spawn.mockReturnValueOnce(ssh).mockReturnValueOnce(proxy)
    const { manager, pythonPath, sessionsJsonPath } = createHarness({ platform: 'win32' })
    try {
      const started = await manager.startForward({ sessionId: 'sess-1', remotePort: 7860 })
      if (!started.ok) throw new Error(started.message)
      await vi.waitFor(() => expect(mocks.spawn).toHaveBeenCalledTimes(1))
      expect(mocks.spawn).toHaveBeenNthCalledWith(1, 'ssh', expect.arrayContaining(['ProxyCommand=-']),
        expect.objectContaining({ stdio: ['pipe', 'pipe', 'pipe'] }))
      ssh.emit('spawn')
      expect(mocks.spawn).toHaveBeenNthCalledWith(2, pythonPath,
        ['-m', 'colab_cli.cli', '--config', sessionsJsonPath, 'ssh', '--proxy-mode', '-s', 'kun-nb'],
        expect.objectContaining({ shell: false, stdio: 'pipe' }))

      const incoming = Buffer.from([0, 128, 255])
      const outgoing = Buffer.from([255, 128, 0])
      const toSsh = once(ssh.stdin, 'data')
      const toProxy = once(proxy.stdin, 'data')
      proxy.stdout.write(incoming)
      ssh.stdout.write(outgoing)
      await expect(toSsh).resolves.toEqual([incoming])
      await expect(toProxy).resolves.toEqual([outgoing])

      expect(manager.stopForward(started.forward.id)).toEqual({ ok: true })
      expect(ssh.kill).toHaveBeenCalledWith('SIGTERM')
      expect(proxy.kill).toHaveBeenCalledWith('SIGTERM')
    } finally {
      manager.shutdown()
    }
  })

  it('does not start a Windows proxy after its tunnel was cancelled', async () => {
    const ssh = makeFakeChild()
    mocks.spawn.mockReturnValueOnce(ssh)
    const { manager } = createHarness({ platform: 'win32' })
    try {
      const started = await manager.startForward({ sessionId: 'sess-1', remotePort: 7860 })
      if (!started.ok) throw new Error(started.message)
      await vi.waitFor(() => expect(mocks.spawn).toHaveBeenCalledTimes(1))
      manager.stopForward(started.forward.id)
      ssh.emit('spawn')
      expect(mocks.spawn).toHaveBeenCalledTimes(1)
    } finally {
      manager.shutdown()
    }
  })

  it('refuses a Windows proxy that is not an absolute executable before starting SSH', async () => {
    const { manager } = createHarness({ platform: 'win32', pythonPath: 'python.cmd' })
    try {
      expect(await manager.startForward({ sessionId: 'sess-1', remotePort: 7860 })).toMatchObject({ ok: true })
      await vi.waitFor(() => expect(manager.list()).toMatchObject([{
        state: 'failed', errorMessage: expect.stringContaining('absolute Python executable')
      }]))
      expect(mocks.spawn).not.toHaveBeenCalled()
    } finally {
      manager.shutdown()
    }
  })

  it('aborts spawn when group generation advances while awaiting readFile', async () => {
    let resolveRead!: (value: string) => void
    mocks.readFile.mockImplementationOnce(() => new Promise<string>((resolve) => { resolveRead = resolve }))

    const { manager } = createHarness()
    try {
      const started = await manager.startForward({ sessionId: 'sess-1', remotePort: 7860 })
      expect(started.ok).toBe(true)
      if (!started.ok) return
      await vi.waitFor(() => expect(mocks.readFile).toHaveBeenCalledTimes(1))

      manager.stopForward(started.forward.id)
      resolveRead('{"kun-nb":{"endpoint":"m-1"}}')
      await new Promise((resolve) => setTimeout(resolve, 10))

      expect(mocks.mkdir).not.toHaveBeenCalled()
      expect(mocks.spawn).not.toHaveBeenCalled()
    } finally {
      manager.shutdown()
    }
  })

  it('aborts spawn when group generation advances while awaiting mkdir', async () => {
    let resolveMkdir!: () => void
    mocks.mkdir.mockImplementationOnce(() => new Promise<void>((resolve) => { resolveMkdir = resolve }))

    const { manager } = createHarness()
    try {
      const started = await manager.startForward({ sessionId: 'sess-1', remotePort: 7860 })
      expect(started.ok).toBe(true)
      if (!started.ok) return
      await vi.waitFor(() => expect(mocks.mkdir).toHaveBeenCalledTimes(1))

      manager.stopForward(started.forward.id)
      resolveMkdir()
      await new Promise((resolve) => setTimeout(resolve, 10))

      expect(mocks.spawn).not.toHaveBeenCalled()
    } finally {
      manager.shutdown()
    }
  })
})
