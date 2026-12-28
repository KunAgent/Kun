import { EventEmitter } from 'node:events'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { IPty } from 'node-pty'

import { registerTerminalPtyIpc } from './terminal-pty-ipc'

async function waitFor(read: () => Promise<boolean>, timeout = 5_000): Promise<void> {
  const end = Date.now() + timeout
  while (Date.now() < end) {
    if (await read()) return
    await new Promise((resolve) => setTimeout(resolve, 25))
  }
  throw new Error('PTY fixture did not become ready')
}

function alive(pid: number): boolean {
  try { process.kill(pid, 0); return true } catch { return false }
}

function setup(loadPty: Parameters<typeof registerTerminalPtyIpc>[0]['loadPty']) {
  const handlers = new Map<string, (...args: any[]) => any>()
  const mainFrame = { processId: 10, routingId: 20, detached: false, url: 'http://127.0.0.1:5173/index.html' }
  const sender = Object.assign(new EventEmitter(), { id: 7, mainFrame, isDestroyed: (): boolean => false, send: vi.fn() })
  const mainWindow = { isDestroyed: () => false, webContents: sender }
  const controller = registerTerminalPtyIpc({
    ipcMain: { handle: (name: string, handler: (...args: any[]) => any) => handlers.set(name, handler) } as never,
    getMainWindow: () => mainWindow as never,
    getTrustedRendererUrl: () => 'http://127.0.0.1:5173/index.html',
    logError: vi.fn(),
    loadPty
  })
  return { controller, sender, call: (name: string, args: unknown) => handlers.get(name)!({ sender, senderFrame: mainFrame }, args) }
}

async function isolatedShell(dir: string) {
  const native = await import('node-pty')
  vi.stubEnv('SHELL', '/bin/bash')
  let pty!: IPty
  const io = setup(async () => ({
    spawn: (file, args, options) => {
      pty = native.spawn(file, args, {
        ...options,
        env: { HOME: dir, HISTFILE: '/dev/null', PATH: '/usr/bin:/bin', TERM: 'xterm-256color' }
      })
      return pty
    }
  }))
  return { ...io, pid: () => pty.pid }
}

afterEach(() => vi.unstubAllEnvs())

describe('terminal lifetime', () => {
  it('blocks a pending native-backend load from spawning after shutdown', async () => {
    let ready!: (value: { spawn: typeof import('node-pty').spawn }) => void
    const spawn = vi.fn()
    const backend = new Promise<{ spawn: typeof import('node-pty').spawn }>((resolve) => { ready = resolve })
    const { controller, call } = setup(() => backend)
    const creating = call('terminal:create', { sessionId: 'pending' })
    await Promise.resolve()
    expect(controller.hasOpenOrPendingSessions()).toBe(true)
    const stopping = controller.disposeAllAndWait()
    ready({ spawn })
    expect(await creating).toMatchObject({ ok: false })
    await stopping
    expect(spawn).not.toHaveBeenCalled()
    expect(controller.listSessionIds()).toEqual([])
    expect(controller.hasOpenOrPendingSessions()).toBe(false)
  })

  it.skipIf(process.platform === 'win32')('retires a real shell on natural exit without explicit disposal', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'kun-pty-exit-'))
    const { controller, sender, call, pid } = await isolatedShell(dir)
    try {
      const sessionId = 'natural'
      expect(await call('terminal:create', { sessionId, cwd: dir })).toMatchObject({ ok: true })
      expect(controller.hasOpenOrPendingSessions()).toBe(true)
      expect(await call('terminal:write', { sessionId, data: 'exit 7\r' })).toBe(true)
      await waitFor(async () => !controller.hasOpenOrPendingSessions())
      expect(alive(pid())).toBe(false)
      expect(controller.listSessionIds()).toEqual([])
      expect(sender.send.mock.calls.filter(([name]) => name === 'terminal:exit')).toEqual([
        ['terminal:exit', { sessionId, exitCode: 7 }]
      ])
    } finally {
      await controller.disposeAllAndWait()
      await rm(dir, { recursive: true, force: true })
    }
  }, 10_000)

  it.skipIf(process.platform === 'win32')('waits for TERM/HUP-ignoring background grandchildren after the window is destroyed', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'kun-pty-tree-'))
    const pids: number[] = []
    const script = join(dir, 'tree.cjs')
    await writeFile(script, `
      const {spawn}=require('node:child_process');
      const {writeFileSync}=require('node:fs');
      const {join}=require('node:path');
      const depth=Number(process.argv[2]||0);
      if(depth>0) { process.on('SIGHUP',()=>{}); process.on('SIGTERM',()=>{}); }
      writeFileSync(join(${JSON.stringify(dir)},'pid-'+depth),String(process.pid));
      if(depth<2) spawn(process.execPath,[__filename,String(depth+1)],{stdio:'ignore'});
      // Bound fixture lifetime even on failure; never re-signal a stale PID.
      setTimeout(()=>process.exit(1),20000);
    `)
    const { controller, sender, call, pid } = await isolatedShell(dir)
    try {
      expect(await call('terminal:create', { sessionId: 'tree', cwd: dir })).toMatchObject({ ok: true })
      pids.push(pid())
      await call('terminal:write', { sessionId: 'tree', data: `'${process.execPath.replace(/'/g, "'\\''")}' '${script.replace(/'/g, "'\\''")}' &\r` })
      await waitFor(async () => {
        try { return (await readFile(join(dir, 'pid-2'), 'utf8')).length > 0 } catch { return false }
      })
      for (let depth = 0; depth < 3; depth++) pids.push(Number(await readFile(join(dir, `pid-${depth}`), 'utf8')))
      expect(pids.every(alive)).toBe(true)
      sender.isDestroyed = () => true
      sender.emit('destroyed')
      const stopping = controller.disposeAllAndWait()
      expect(controller.listSessionIds()).toContain('tree')
      await stopping
      expect(pids.filter(alive)).toEqual([])
      expect(controller.listSessionIds()).toEqual([])
      expect(await call('terminal:create', { sessionId: 'late' })).toMatchObject({ ok: false })
    } finally {
      await controller.disposeAllAndWait().catch(() => undefined)
      await rm(dir, { recursive: true, force: true })
    }
  }, 12_000)
})
