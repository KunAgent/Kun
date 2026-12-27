import { describe, expect, it, vi } from 'vitest'
import { execFileSync } from 'node:child_process'
import { homedir, tmpdir } from 'node:os'
import { mkdir, mkdtemp, realpath, rm } from 'node:fs/promises'
import { spawnPty, spawnRemoteTerminal, terminalSupported, tmuxExecutable } from './pty-host'
import { RemoteTerminalService, type TerminalAuthority, type TerminalReceiver } from './session-service'
import { resolveOriginWorkspace } from './origin-workspace'
import { loadTerminalScreens } from './screen'

const supported = await terminalSupported()
const posix = process.platform !== 'win32'

function receiver() {
  const state: { data: string[]; exit?: number; signal?: string } = { data: [] }
  let resolveExit: () => void = () => {}
  const exited = new Promise<void>((resolve) => { resolveExit = resolve })
  const receive: TerminalReceiver = {
    data: (value) => state.data.push(value),
    exit: (exitCode, signal) => { state.exit = exitCode; state.signal = signal; resolveExit() }
  }
  return { state, receive, exited, text: () => state.data.join('') }
}

async function until(check: () => boolean, timeout = 5_000) {
  const started = Date.now()
  while (!check()) {
    if (Date.now() - started > timeout) throw new Error('timed out')
    await new Promise((resolve) => setTimeout(resolve, 10))
  }
}

const standalone = { origin: { kind: 'standalone' as const }, cwd: tmpdir(), cols: 80, rows: 24 }

describe.skipIf(!supported)('dedicated remote launches (real node-pty)', () => {
  it.each([
    { watch: false, code: 0 },
    { watch: true, code: 23 }
  ])('runs a job once and delivers exit $code (watch: $watch)', async ({ watch, code }) => {
    const sink = receiver()
    const command = posix ? `printf '%s\\n' 'done ; $x'; exit ${code}` : `Write-Output 'done ; $x'; exit ${code}`
    const pty = await spawnRemoteTerminal({ ...standalone, job: { command, watch } }, sink.receive, () => false)
    try {
      await until(() => sink.state.exit !== undefined)
      expect(sink.state.exit).toBe(code)
      expect(sink.text().split('done ; $x')).toHaveLength(2)
      expect(await pty.currentDirectory?.()).toBeUndefined()
    } finally { await pty.kill() }
  }, 12_000)

  it.skipIf(!['linux', 'darwin'].includes(process.platform))('tracks cd without trusting OSC 7 or PWD', async () => {
    const sink = receiver()
    const command = `printf 'ready'; read first; cd /; export PWD=/fake; printf '\\033]7;file:///fake\\007moved'; read last`
    const pty = await spawnRemoteTerminal({ ...standalone, job: { command, watch: false } }, sink.receive, () => false)
    try {
      await until(() => sink.text().includes('ready'))
      expect(await pty.currentDirectory?.()).toBe(await realpath(standalone.cwd))
      pty.write('go\n')
      await until(() => sink.text().includes('moved'))
      expect(await pty.currentDirectory?.()).toBe('/')
    } finally { await pty.kill() }
    expect(await pty.currentDirectory?.()).toBeUndefined()
  }, 12_000)

  const tmux = tmuxExecutable()
  it.skipIf(!tmux)('attaches exactly and leaves the existing server and session alive on close', async () => {
    // A private socket directory and empty config keep the test away from user sessions.
    const dir = await mkdtemp('/tmp/kun-pty-')
    vi.stubEnv('TMUX_TMPDIR', dir)
    vi.stubEnv('TMUX', undefined)
    vi.stubEnv('TMUX_PANE', undefined)
    const socketDir = `${dir}/tmux-${process.getuid!()}`
    const run = (...args: string[]) => execFileSync(tmux!, ['-S', `${socketDir}/default`, '-f', '/dev/null', ...args], {
      encoding: 'utf8', timeout: 3_000, stdio: 'pipe'
    }).trim()
    const prefixName = `kun_pty_${process.pid}`
    const name = `${prefixName}-test`
    try {
      await mkdir(socketDir, { mode: 0o700 })
      run('new-session', '-d', '-s', name, '/bin/sleep', '45')
      const server = run('display-message', '-p', '#{pid}')
      const missing = receiver()
      const prefix = await spawnRemoteTerminal({ ...standalone, tmux: prefixName }, missing.receive, () => false)
      try {
        await until(() => missing.state.exit !== undefined)
        expect(missing.state.exit).not.toBe(0)
      } finally { await prefix.kill() }
      const client = await spawnRemoteTerminal({ ...standalone, tmux: name }, receiver().receive, () => false)
      try {
        await until(() => run('list-clients', '-F', '#{session_name}') === name)
        expect(await client.currentDirectory?.()).toBeUndefined()
      } finally { await client.kill() }
      expect(run('list-sessions', '-F', '#{pid}:#{session_name}')).toBe(`${server}:${name}`)
    } finally {
      try { run('kill-session', '-t', `=${name}`) } catch { /* test session already gone */ }
      vi.unstubAllEnvs()
      await rm(dir, { recursive: true, force: true })
    }
  }, 20_000)
})

// These exercise the real node-pty boundary with harmless commands only.
describe.skipIf(!supported || !posix)('remote terminal PTY (real node-pty)', () => {
  it('keeps a real standalone shell working while parked and restores its screen on attach', async () => {
    const events: unknown[] = []
    const authority: TerminalAuthority = {
      accountId: 'account', deviceId: 'phone', authorizationId: 'grant', scopes: ['desktop.view', 'desktop.control'],
      current: () => true, validForMs: () => 60_000, emit: event => events.push(event)
    }
    const noProject = async (): Promise<never> => { throw new Error('unexpected project lookup') }
    let output = ''
    const service = new RemoteTerminalService({
      screens: await loadTerminalScreens(),
      resolveOrigin: (auth, origin) => resolveOriginWorkspace(noProject, noProject, auth, origin),
      spawn: (spec, receive, cancelled) => spawnPty({
        ...spec, file: '/bin/sh', args: ['-c', 'read value; sleep 0.1; echo "job:$value"; read next']
      }, {
        data: text => { output += text; receive.data(text) }, exit: receive.exit
      }, cancelled)
    })
    try {
      const view = await service.open({ startId: 'job', origin: { kind: 'standalone' } }, authority)
      if (view.state === 'missing') throw new Error('no shell')
      expect(view.session.cwd).toBe(await realpath(homedir()))
      const sessionId = view.session.sessionId, epoch = view.epoch
      await service.invoke('terminal.write', { sessionId, epoch, sequence: 1, data: 'done\n' }, authority)
      await service.invoke('terminal.park', { sessionId, epoch }, authority)
      await service.invoke('terminal.rename', { sessionId, name: 'Build' }, authority)
      await until(() => output.includes('job:done'))
      expect(events).toEqual([])
      const resumed = await service.invoke('terminal.attach', { sessionId }, authority)
      expect(resumed).toMatchObject({
        state: 'running', epoch: epoch + 1, session: { sessionId, name: 'Build' }, snapshot: expect.stringContaining('job:done')
      })
      await expect(service.invoke('terminal.close', { sessionId, reason: 'user' }, authority)).resolves.toMatchObject({ confirmed: true })
      expect(service.list(authority).sessions).toEqual([])
    } finally { await service.stopAll('test_complete') }
  }, 12_000)

  it('streams a harmless command and reports its exit code', async () => {
    const sink = receiver()
    const pty = await spawnPty({ file: '/bin/sh', args: ['-c', 'printf "hello-pty\\n"'], cwd: tmpdir(), cols: 80, rows: 24 }, sink.receive, () => false)
    await Promise.race([sink.exited, new Promise((_, reject) => setTimeout(() => reject(new Error('no exit')), 8_000))])
    expect(sink.text()).toContain('hello-pty')
    expect(sink.state.exit).toBe(0)
    await pty.kill()
  })

  it('delivers keyboard input to the child process once', async () => {
    const sink = receiver()
    const pty = await spawnPty({ file: '/bin/sh', args: ['-c', 'read line; printf "got:%s\\n" "$line"'], cwd: tmpdir(), cols: 80, rows: 24 }, sink.receive, () => false)
    pty.write('abc\n')
    await until(() => sink.text().includes('got:abc'))
    expect(sink.text().match(/got:abc/g)).toHaveLength(1)
    await sink.exited
    expect(sink.state.exit).toBe(0)
    await pty.kill()
  })

  it('kills the whole tree on close and settles quickly', async () => {
    const sink = receiver()
    const pty = await spawnPty({ file: '/bin/sh', args: ['-c', 'sleep 30'], cwd: tmpdir(), cols: 80, rows: 24 }, sink.receive, () => false)
    const started = Date.now()
    await pty.kill()
    expect(Date.now() - started).toBeLessThan(5_000)
    await Promise.race([sink.exited, new Promise((_, reject) => setTimeout(() => reject(new Error('no exit')), 5_000))])
  })

  it('reclaims a background descendant after its shell exits naturally', async () => {
    const sink = receiver()
    const pty = await spawnPty({ file: '/bin/sh', args: ['-c', 'sleep 30 & printf "CHILD=%s\\n" "$!"; exit 0'], cwd: tmpdir(), cols: 80, rows: 24 }, sink.receive, () => false)
    try {
      await until(() => sink.state.exit !== undefined && /CHILD=\d+/.test(sink.text()))
      const pid = Number(/CHILD=(\d+)/.exec(sink.text())?.[1])
      expect(pid).toBeGreaterThan(1)
      await pty.kill()
      await until(() => { try { process.kill(pid, 0); return false } catch { return true } })
    } finally { await pty.kill() }
  })

  it('refuses to spawn once the caller is cancelled', async () => {
    const sink = receiver()
    await expect(spawnPty({ file: '/bin/sh', args: ['-c', 'true'], cwd: tmpdir(), cols: 80, rows: 24 }, sink.receive, () => true))
      .rejects.toThrow('TERMINAL_START_CANCELLED')
    expect(sink.text()).toBe('')
  })
})
