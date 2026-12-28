import { existsSync } from 'node:fs'
import { win32 } from 'node:path'
import { TERMINAL_LIMITS } from '@kun/remote-protocol'
import { WINDOWS_POWERSHELL_COMMAND_ARGS, windowsSystemRoot } from '../../../kun/src/adapters/tool/windows-shell-resolver.js'
import { ptyCurrentDirectory } from './pty-current-directory'
import { spawnPtyBehindGate } from '../terminal/pty-launch-gate'
import { buildShellEnv, loadNodePty, resolveTerminalShellCandidates } from '../terminal/pty-environment'
import { registerOwnedProcessGroup } from '../../../kun/src/process/owned-process.js'
import { TerminalSpawnError, type TerminalHost, type TerminalPty, type TerminalReceiver } from './session-service'

/** A phone shell uses the desktop's ownership gate before user startup files run. */
type PtyLaunchOptions = {
  file: string
  args: string[]
  cwd: string
  cols: number
  rows: number
  env?: NodeJS.ProcessEnv
  tmuxClient?: boolean
}

const KILL_TIMEOUT_MS = Math.min(TERMINAL_LIMITS.closeTimeoutMs, 2_000)

export async function terminalSupported(): Promise<boolean> {
  return (await loadNodePty()) !== null
}

export async function spawnPty(options: PtyLaunchOptions, receive: TerminalReceiver, cancelled: () => boolean): Promise<TerminalPty> {
  const module = await loadNodePty()
  if (!module) throw new Error('TERMINAL_UNSUPPORTED')
  if (cancelled()) throw new Error('TERMINAL_START_CANCELLED')
  const launch = await spawnPtyBehindGate(module, options.file, options.args, {
    name: 'xterm-256color', cols: options.cols, rows: options.rows, cwd: options.cwd,
    env: options.env ?? buildShellEnv('native'), useConpty: true
  }, cancelled)

  let exited = false
  let ownership = launch.ownership
  let stopping: Promise<void> | undefined
  const stop = async () => {
    // Without ownership the POSIX gate has not been released; only that gate ran.
    if (ownership) await ownership.stop()
    if (!exited) {
      try { launch.pty.kill() } catch { /* gate or owned tree already exited */ }
    }
    let timer: ReturnType<typeof setTimeout> | undefined
    try {
      await Promise.race([launch.exited, new Promise<void>((_, reject) => {
        timer = setTimeout(() => reject(new Error('TERMINAL_CLOSE_UNCONFIRMED')), KILL_TIMEOUT_MS)
      })])
    } finally { clearTimeout(timer) }
  }
  const handle: TerminalPty = {
    currentDirectory: async () => {
      // A tmux client's cwd is not the shell's cwd in the attached pane.
      if (options.tmuxClient || exited || stopping) return undefined
      const path = await ptyCurrentDirectory(launch.pty.pid)
      return exited || stopping ? undefined : path
    },
    write: (data) => { launch.pty.write(data) },
    resize: (cols, rows) => { launch.pty.resize(cols, rows) },
    pause: () => launch.pty.pause(),
    resume: () => launch.pty.resume(),
    kill: () => {
      if (!stopping) stopping = stop().catch((error) => { stopping = undefined; throw error })
      return stopping
    }
  }
  try {
    await launch.ready
    ownership ??= process.platform === 'win32' ? undefined :
      await registerOwnedProcessGroup(launch.pty.pid, { trackDescendants: true, ownerLossGraceMs: 5_000 })
    if (!ownership) throw new Error('TERMINAL_UNSUPPORTED')
    if (cancelled()) throw new Error('TERMINAL_START_CANCELLED')
    launch.pty.onData((data) => receive.data(data))
    const initial = launch.takeInitialOutput()
    if (initial) receive.data(initial)
    launch.pty.onExit(({ exitCode, signal }) => {
      exited = true
      receive.exit(exitCode, signal ? String(signal) : undefined)
    })
    launch.release()
  } catch (error) {
    try { await handle.kill() }
    catch (cleanupError) { throw new TerminalSpawnError(handle, cleanupError) }
    throw error
  }
  return handle
}

// Never resolve the client through a project directory or the shell's PATH.
export function tmuxExecutable(): string | undefined {
  if (process.platform === 'win32') return undefined
  return ['/usr/bin/tmux', '/opt/homebrew/bin/tmux', '/usr/local/bin/tmux', '/opt/local/bin/tmux', '/bin/tmux'].find(existsSync)
}

function jobProgram(command: string) {
  if (process.platform !== 'win32') return { file: '/bin/sh', args: ['-c', command] }
  const file = win32.join(windowsSystemRoot(), 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe')
  if (!/^[a-z]:\\/i.test(file)) throw new Error('TERMINAL_UNSUPPORTED')
  return { file, args: [...WINDOWS_POWERSHELL_COMMAND_ARGS, command] }
}

/** Only ordinary interactive shells may fall back, and only after proven cleanup. */
export const spawnRemoteTerminal: TerminalHost['spawn'] = async (spec, receive, cancelled) => {
  const { job, tmux, cwd, cols, rows } = spec
  if (job !== undefined || tmux !== undefined) {
    if (cancelled()) throw new Error('TERMINAL_START_CANCELLED')
    try {
      if (tmux !== undefined) {
        if (job !== undefined || typeof tmux !== 'string' || !/^[a-zA-Z0-9_-]{1,64}$/.test(tmux)) throw new Error('TERMINAL_UNSUPPORTED')
        const file = tmuxExecutable()
        if (!file) throw new Error('TERMINAL_UNSUPPORTED')
        const env = buildShellEnv('native')
        delete env.TMUX
        delete env.TMUX_PANE
        // -N forbids server startup (including sessions created by tmux.conf).
        // Only this client belongs to the PTY group, never the existing server.
        const args = ['-N', 'attach-session', '-t', `=${tmux}`]
        return await spawnPty({ file, args, cwd, cols, rows, env, tmuxClient: true }, receive, cancelled)
      }
      if (!job?.command || job.command.includes('\0')) throw new Error('TERMINAL_UNSUPPORTED')
      return await spawnPty({ ...jobProgram(job.command), cwd, cols, rows }, receive, cancelled)
    } catch (error) {
      // The service logs startup errors. Native errors can include the entire argv.
      if (error instanceof TerminalSpawnError) throw new TerminalSpawnError(error.pty, undefined)
      throw new Error(cancelled() ? 'TERMINAL_START_CANCELLED' : 'TERMINAL_UNSUPPORTED')
    }
  }
  const failures: string[] = []
  for (const candidate of resolveTerminalShellCandidates()) {
    if (cancelled()) throw new Error('TERMINAL_START_CANCELLED')
    const env = buildShellEnv('native')
    if (candidate.gitBash) env.CHERE_INVOKING = '1'
    try {
      return await spawnPty({ file: candidate.file, args: candidate.args, cwd: spec.cwd, cols: spec.cols, rows: spec.rows, env }, receive, cancelled)
    } catch (error) {
      if (error instanceof TerminalSpawnError || cancelled()) throw error
      failures.push(`${candidate.file}: ${error instanceof Error ? error.message : String(error)}`)
    }
  }
  console.warn('[remote-terminal] no shell started', failures)
  throw new Error('TERMINAL_UNSUPPORTED')
}
