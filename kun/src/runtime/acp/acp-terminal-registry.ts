import type { DelegatedTerminalPresentation } from '../../contracts/delegated-tool-presentation.js'
/**
 * ACP terminal/* client methods. Each handle is an owned
 * process — `spawnOwnedProcess` launch, `stopOwnedProcess` reclamation — so
 * the process tree dies with its terminal. Handles are scoped by sessionId +
 * turnId; the client host reclaims everything when the turn ends.
 *
 * Output is a byte-bounded ring: the buffer keeps the newest
 * `outputByteLimit` bytes and `truncated` reports whether anything fell off.
 */
import type { ChildProcess } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { spawnOwnedProcess, stopOwnedProcess } from '../../process/owned-process.js'
import { ACP_RPC_ERROR, AcpError } from './acp-schema.js'
import { resolveAcpTerminalCommand } from './acp-terminal-command.js'
import { isVerificationInvocation } from '../../process/verification-command.js'
import { acquireVerificationSlot, releaseVerificationOnExit, verificationEnv } from '../../process/verification-queue.js'

/** Default and ceiling for the per-terminal output ring. */
export const ACP_TERMINAL_DEFAULT_BYTE_LIMIT = 256 * 1024
export const ACP_TERMINAL_MAX_BYTE_LIMIT = 4 * 1024 * 1024

export type AcpTerminalExitStatus = {
  exitCode: number | null
  signal: string | null
}

type TerminalHandle = {
  id: string
  sessionId: string
  turnId: string
  child: ChildProcess
  command: string
  cwd: string
  publish: () => void
  released?: boolean
  timer?: ReturnType<typeof setTimeout>
  /** Newest bytes retained, capped at byteLimit. */
  buffer: Buffer
  /** Total bytes ever seen — truncated when > buffer.byteLength. */
  totalBytes: number
  byteLimit: number
  exited: AcpTerminalExitStatus | null
  exitPromise: Promise<AcpTerminalExitStatus>
}

export type AcpTerminalCreateInput = {
  signal?: AbortSignal
  sessionId: string
  turnId: string
  command: string
  args?: readonly string[]
  env?: NodeJS.ProcessEnv
  cwd: string
  outputByteLimit?: number | null
  onUpdate?: (snapshot: DelegatedTerminalPresentation) => void
}

export type AcpTerminalSpawn = (
  command: string,
  args: readonly string[],
  options: { cwd: string; env: NodeJS.ProcessEnv }
) => Promise<ChildProcess>

export type AcpTerminalStop = (child: ChildProcess) => Promise<void>

export class AcpTerminalRegistry {
  private readonly terminals = new Map<string, TerminalHandle>()
  private readonly pending = new Map<AbortController, { sessionId: string; turnId: string }>()
  private readonly spawn: AcpTerminalSpawn
  private readonly stop: AcpTerminalStop

  constructor(input: { spawn?: AcpTerminalSpawn; stop?: AcpTerminalStop } = {}) {
    this.spawn = input.spawn ?? ((command, args, options) =>
      spawnOwnedProcess(command, args, {
        cwd: options.cwd,
        env: options.env,
        stdio: ['ignore', 'pipe', 'pipe']
      }))
    this.stop = input.stop ?? ((child) =>
      stopOwnedProcess(child, { graceMs: 200, timeoutMs: 3_000 }))
  }

  get size(): number {
    return this.terminals.size
  }

  flushForTurn(turnId: string): void {
    for (const handle of this.terminals.values()) {
      if (handle.turnId === turnId) handle.publish()
    }
  }

  async create(input: AcpTerminalCreateInput): Promise<{ terminalId: string }> {
    if (!isVerificationInvocation(input.command, input.args ?? [])) return this.launch(input)
    // Queued creates don't have a terminal handle yet. A turn can end
    // normally (without aborting its signal) while one is waiting.
    const controller = new AbortController()
    this.pending.set(controller, { sessionId: input.sessionId, turnId: input.turnId })
    const signal = input.signal ? AbortSignal.any([input.signal, controller.signal]) : controller.signal
    let release: (() => void) | undefined
    try {
      release = await acquireVerificationSlot(signal)
      signal.throwIfAborted()
      return await this.launch({ ...input, signal, env: verificationEnv(input.env ?? {}) }, child => {
        releaseVerificationOnExit(child, release!)
        release = undefined
      })
    } catch (error) {
      if (signal.aborted) throw new AcpError('request_aborted', 'terminal/create aborted')
      throw error
    } finally {
      this.pending.delete(controller)
      release?.()
    }
  }

  private async launch(input: AcpTerminalCreateInput, onSpawn?: (child: ChildProcess) => void): Promise<{ terminalId: string }> {
    const id = `acp_term_${randomUUID()}`
    const byteLimit = Math.min(
      Math.max(1, Math.trunc(input.outputByteLimit ?? ACP_TERMINAL_DEFAULT_BYTE_LIMIT)),
      ACP_TERMINAL_MAX_BYTE_LIMIT
    )
    const invocation = await resolveAcpTerminalCommand(input.command, input.args ?? [], {
      cwd: input.cwd, env: input.env ?? {}
    })
    input.signal?.throwIfAborted()
    const child = await this.spawn(invocation.command, invocation.args, {
      cwd: input.cwd,
      env: input.env ?? {}
    })
    onSpawn?.(child)
    if (input.signal?.aborted) {
      await this.stop(child).catch(() => undefined)
      throw new AcpError('request_aborted', 'terminal/create aborted')
    }
    let resolveExit: (status: AcpTerminalExitStatus) => void
    const exitPromise = new Promise<AcpTerminalExitStatus>((resolve) => {
      resolveExit = resolve
    })
    const handle: TerminalHandle = {
      id,
      sessionId: input.sessionId,
      turnId: input.turnId,
      child, command: [input.command, ...(input.args ?? [])].join(' '), cwd: input.cwd,
      publish: () => {
        if (handle.released) return
        clearTimeout(handle.timer); handle.timer = undefined
        input.onUpdate?.({ terminalId: id, command: handle.command, cwd: handle.cwd,
          output: handle.buffer.toString('utf8'), truncated: handle.totalBytes > handle.buffer.byteLength,
          ...(handle.exited ?? {}) })
      },
      buffer: Buffer.alloc(0),
      totalBytes: 0,
      byteLimit,
      exited: null,
      exitPromise
    }
    const append = (chunk: Buffer | string): void => {
      if (handle.released) return
      const bytes = typeof chunk === 'string' ? Buffer.from(chunk, 'utf8') : chunk
      handle.totalBytes += bytes.byteLength
      handle.buffer = Buffer.concat([handle.buffer, bytes])
      if (handle.buffer.byteLength > handle.byteLimit) {
        handle.buffer = handle.buffer.subarray(
          handle.buffer.byteLength - handle.byteLimit
        )
      }
      if (!handle.timer) {
        handle.timer = setTimeout(() => handle.publish(), 1_000)
        handle.timer.unref?.()
      }
    }
    child.stdout?.on('data', append)
    child.stderr?.on('data', append)
    const onExit = (exitCode: number | null, signal: NodeJS.Signals | null): void => {
      if (handle.exited) return
      handle.exited = { exitCode, signal }
      handle.publish()
      resolveExit(handle.exited)
    }
    child.once('exit', onExit)
    child.once('error', () => onExit(null, null))
    if (child.exitCode !== null && child.exitCode !== undefined) onExit(child.exitCode, child.signalCode)
    this.terminals.set(id, handle)
    handle.publish()
    exitPromise.catch(() => undefined)
    return { terminalId: id }
  }

  output(terminalId: string, sessionId: string): {
    output: string
    truncated: boolean
    exitStatus?: AcpTerminalExitStatus
  } {
    const handle = this.lookup(terminalId, sessionId)
    return {
      output: handle.buffer.toString('utf8'),
      truncated: handle.totalBytes > handle.buffer.byteLength,
      ...(handle.exited ? { exitStatus: handle.exited } : {})
    }
  }

  async waitForExit(
    terminalId: string,
    sessionId: string,
    signal?: AbortSignal
  ): Promise<AcpTerminalExitStatus> {
    const handle = this.lookup(terminalId, sessionId)
    if (handle.exited) return handle.exited
    if (!signal) return handle.exitPromise
    if (signal.aborted) {
      throw new AcpError('request_aborted', 'terminal/wait_for_exit aborted')
    }
    let onAbort: (() => void) | undefined
    const aborted = new Promise<AcpTerminalExitStatus>((_, reject) => {
      onAbort = () => reject(new AcpError('request_aborted', 'terminal/wait_for_exit aborted'))
      signal.addEventListener('abort', onAbort, { once: true })
    })
    try {
      return await Promise.race([handle.exitPromise, aborted])
    } finally {
      if (onAbort) signal.removeEventListener('abort', onAbort)
    }
  }

  async kill(terminalId: string, sessionId: string): Promise<Record<string, never>> {
    const handle = this.lookup(terminalId, sessionId)
    if (!handle.exited) {
      await this.stop(handle.child).catch(() => undefined)
    }
    return {}
  }

  async release(terminalId: string, sessionId: string): Promise<Record<string, never>> {
    const handle = this.terminals.get(terminalId)
    if (!handle) return {}
    if (handle.sessionId !== sessionId) {
      throw new AcpError('policy_denied', `terminal does not belong to session: ${terminalId}`, {
        rpcCode: ACP_RPC_ERROR.policyDenied
      })
    }
    await this.releaseHandle(handle)
    return {}
  }

  /** Reclaim every terminal a turn spawned — called on turn end/cancel. */
  async releaseForTurn(turnId: string): Promise<void> {
    for (const [controller, pending] of this.pending) if (pending.turnId === turnId) controller.abort()
    const handles = [...this.terminals.values()].filter((handle) => handle.turnId === turnId)
    for (const handle of handles) {
      await this.releaseHandle(handle)
    }
  }

  /** Reclaim every terminal a session ever spawned (session teardown). */
  async releaseForSession(sessionId: string): Promise<void> {
    for (const [controller, pending] of this.pending) if (pending.sessionId === sessionId) controller.abort()
    const handles = [...this.terminals.values()].filter((handle) => handle.sessionId === sessionId)
    for (const handle of handles) {
      await this.releaseHandle(handle)
    }
  }

  private async releaseHandle(handle: TerminalHandle): Promise<void> {
    if (!this.terminals.has(handle.id)) return
    handle.publish()
    handle.released = true
    this.terminals.delete(handle.id)
    if (!handle.exited) {
      await this.stop(handle.child).catch(() => undefined)
    }
    handle.child.stdout?.removeAllListeners('data')
    handle.child.stderr?.removeAllListeners('data')
  }

  private lookup(terminalId: string, sessionId: string): TerminalHandle {
    const handle = this.terminals.get(terminalId)
    if (!handle) {
      throw new AcpError('policy_denied', `unknown terminal: ${terminalId}`, {
        rpcCode: ACP_RPC_ERROR.invalidParams
      })
    }
    if (handle.sessionId !== sessionId) {
      throw new AcpError('policy_denied', `terminal does not belong to session: ${terminalId}`, {
        rpcCode: ACP_RPC_ERROR.policyDenied
      })
    }
    return handle
  }
}
