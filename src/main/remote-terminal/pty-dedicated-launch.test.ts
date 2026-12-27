import { afterEach, describe, expect, it, vi } from 'vitest'
import { spawnRemoteTerminal } from './pty-host'
import { TerminalSpawnError } from './session-service'

const mocks = vi.hoisted(() => ({ gate: vi.fn(), shells: vi.fn(), exists: vi.fn() }))
vi.mock('node:fs', async (original) => ({ ...await original<typeof import('node:fs')>(), existsSync: mocks.exists }))
vi.mock('../terminal/pty-launch-gate', () => ({ spawnPtyBehindGate: mocks.gate }))
vi.mock('../terminal/pty-environment', () => ({
  loadNodePty: async () => ({}), resolveTerminalShellCandidates: mocks.shells,
  buildShellEnv: () => ({ TMUX: '/other/socket,1,0', TMUX_PANE: '%1', TERM: 'xterm-256color' })
}))

const spec = { origin: { kind: 'standalone' as const }, cwd: '/project', cols: 80, rows: 24 }
const receive = { data: vi.fn(), exit: vi.fn() }
const job = { command: `printf '%s' 'private ; text'`, watch: true }
const tmux = '-private_session'
function platform(value: NodeJS.Platform) {
  vi.stubGlobal('process', Object.create(process, { platform: { value } }))
}

afterEach(() => {
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
  vi.restoreAllMocks()
  vi.resetAllMocks()
})

describe('dedicated PTY launch boundary', () => {
  it.each(['linux', 'win32'] as const)('passes a single command argument and never retries or logs on %s', async os => {
    platform(os)
    vi.stubEnv('SystemRoot', 'D:\\Windows')
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    mocks.gate.mockRejectedValue(new Error(job.command))
    await expect(spawnRemoteTerminal({ ...spec, job }, receive, () => false)).rejects.toThrow(/^TERMINAL_UNSUPPORTED$/)
    expect(mocks.gate).toHaveBeenCalledOnce()
    const [, file, args] = mocks.gate.mock.calls[0]
    if (os === 'win32') {
      expect(file).toBe('D:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe')
      expect(args).toEqual(['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', job.command])
    } else {
      expect(file).toBe('/bin/sh')
      expect(args).toEqual(['-c', job.command])
    }
    expect(mocks.shells).not.toHaveBeenCalled()
    expect(warn).not.toHaveBeenCalled()
  })

  it('only attempts an exact, non-creating tmux attach, with no inherited socket or pane', async () => {
    platform('darwin')
    mocks.exists.mockImplementation(path => path === '/opt/homebrew/bin/tmux')
    mocks.gate.mockRejectedValue(new Error(tmux))
    await expect(spawnRemoteTerminal({ ...spec, tmux }, receive, () => false)).rejects.toThrow(/^TERMINAL_UNSUPPORTED$/)
    expect(mocks.gate).toHaveBeenCalledOnce()
    const [, file, args, options] = mocks.gate.mock.calls[0]
    expect(file).toBe('/opt/homebrew/bin/tmux')
    expect(args).toEqual(['-N', 'attach-session', '-t', `=${tmux}`])
    expect(options.env).toEqual({ TERM: 'xterm-256color' })
    expect(mocks.shells).not.toHaveBeenCalled()
  })

  it('rejects unavailable, ambiguous and malformed attaches before starting any process', async () => {
    platform('linux')
    mocks.exists.mockReturnValue(false)
    await expect(spawnRemoteTerminal({ ...spec, tmux }, receive, () => false)).rejects.toThrow('TERMINAL_UNSUPPORTED')
    mocks.exists.mockReturnValue(true)
    for (const request of [{ tmux, job }, { tmux: '' }, { tmux: 'a:b' }, { tmux: 'a'.repeat(65) }]) {
      await expect(spawnRemoteTerminal({ ...spec, ...request }, receive, () => false)).rejects.toThrow('TERMINAL_UNSUPPORTED')
    }
    platform('win32')
    await expect(spawnRemoteTerminal({ ...spec, tmux }, receive, () => false)).rejects.toThrow('TERMINAL_UNSUPPORTED')
    expect(mocks.gate).not.toHaveBeenCalled()
    expect(mocks.shells).not.toHaveBeenCalled()
  })

  it('preserves a retryable cleanup handle without leaking native errors or releasing the gate', async () => {
    const stop = vi.fn().mockRejectedValueOnce(new Error(job.command)).mockResolvedValue(undefined)
    const release = vi.fn()
    mocks.gate.mockResolvedValue({
      ready: Promise.reject(new Error(job.command)), exited: Promise.resolve(), release,
      ownership: { stop }, pty: { kill: vi.fn() }
    })
    const failure = await spawnRemoteTerminal({ ...spec, job }, receive, () => false).catch(error => error)
    expect(failure).toBeInstanceOf(TerminalSpawnError)
    expect(failure.cause).toBeUndefined()
    await failure.pty.kill()
    expect(stop).toHaveBeenCalledTimes(2)
    expect(release).not.toHaveBeenCalled()
    expect(mocks.gate).toHaveBeenCalledOnce()
    expect(mocks.shells).not.toHaveBeenCalled()
  })
})
