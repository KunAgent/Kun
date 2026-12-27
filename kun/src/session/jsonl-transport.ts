/**
 * Newline-delimited JSON transport over a spawned child's stdin/stdout:
 * splits stream chunks into LF frames (UTF-8 safe across chunk
 * boundaries), rejects oversized/malformed frames into the diagnostic hook
 * instead of crashing, and fails every consumer when the stream closes.
 */
import { AgentLineFramer } from './agent-line-framer.js'
import type { HarnessProcess, HarnessProcessExitInfo } from './harness-process.js'
import { HarnessTransportError } from './harness-session.js'

// Covers echoed user messages carrying up to MAX_TURN_ATTACHMENT_BYTES (20 MiB raw / ~27 MiB base64).
export const JSONL_MAX_FRAME_BYTES = 32 * 1024 * 1024

export type JsonlFrameHandler = (value: unknown, raw: string) => void
export type JsonlDiagnostic = (summary: string) => void

export type JsonlCloseHandler = (exit?: HarnessProcessExitInfo) => void

/** One exit subscription per connection, not one retained promise callback per turn. */
export class JsonlCloseSignal {
  private readonly listeners = new Set<JsonlCloseHandler>()
  private exit?: HarnessProcessExitInfo
  private closedValue = false

  constructor(proc: HarnessProcess) {
    void proc.exit.then(info => this.close(info))
  }

  get closed(): boolean { return this.closedValue }

  onClose(listener: JsonlCloseHandler): () => void {
    if (this.closedValue) {
      let cancelled = false
      queueMicrotask(() => { if (!cancelled) listener(this.exit) })
      return () => { cancelled = true }
    }
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  close(exit?: HarnessProcessExitInfo): void {
    if (this.closedValue) return
    this.closedValue = true
    this.exit = exit
    for (const listener of this.listeners) {
      try {
        listener(exit)
      } catch {
        // Close listeners never break the transport.
      }
    }
    this.listeners.clear()
  }
}

export class JsonlTransport {
  private readonly lines: AgentLineFramer
  private frameHandlers = new Set<JsonlFrameHandler>()
  readonly closure: JsonlCloseSignal
  private writeChain: Promise<void> = Promise.resolve()

  constructor(
    private readonly proc: HarnessProcess,
    private readonly options: {
      maxFrameBytes?: number
      diagnostic?: JsonlDiagnostic
    } = {}
  ) {
    this.lines = new AgentLineFramer(
      options.maxFrameBytes ?? JSONL_MAX_FRAME_BYTES,
      raw => this.handleFrame(raw),
      () => this.options.diagnostic?.('oversized frame dropped')
    )
    const stdout = proc.stdout
    this.closure = new JsonlCloseSignal(proc)
    const data = (chunk: Buffer | string) => this.lines.push(chunk)
    const { closure } = this
    const close = () => closure.close()
    this.onClose(() => {
      this.lines.close()
      this.frameHandlers.clear()
      stdout?.off('data', data)
      stdout?.off('end', close)
      stdout?.off('close', close)
    })
    stdout?.on('data', data)
    stdout?.once('end', close)
    stdout?.once('close', close)
    // Keep error guards for late stream errors (e.g. EPIPE after EOF).
    stdout?.on('error', close)
    proc.stdin?.on('error', close)
    if (stdout?.readableEnded || stdout?.destroyed) close()
  }

  get closed(): boolean {
    return this.closure.closed
  }

  onFrame(handler: JsonlFrameHandler): () => void {
    if (!this.closed) this.frameHandlers.add(handler)
    return () => this.frameHandlers.delete(handler)
  }

  /** Fires when stdout ends or the process exits — never twice. */
  onClose(listener: JsonlCloseHandler): () => void {
    return this.closure.onClose(listener)
  }

  /** Serialize a value as one LF-terminated frame; writes are ordered. */
  write(value: unknown): Promise<void> {
    if (this.closed) {
      return Promise.reject(
        new HarnessTransportError('connection_closed', 'transport is closed')
      )
    }
    const frame = JSON.stringify(value) + '\n'
    const task = this.writeChain.then(
      () =>
        new Promise<void>((resolve, reject) => {
          const stdin = this.proc.stdin
          if (this.closed || !stdin || stdin.destroyed) {
            reject(
              new HarnessTransportError(
                'connection_closed',
                'process stdin is closed'
              )
            )
            return
          }
          stdin.write(frame, (error) => {
            if (error) {
              reject(
                new HarnessTransportError(
                  'connection_closed',
                  `write failed: ${error.message}`
                )
              )
              return
            }
            resolve()
          })
        })
    )
    this.writeChain = task.catch(() => undefined)
    return task
  }

  private handleFrame(raw: string): void {
    if (!raw.trim()) return
    let value: unknown
    try {
      value = JSON.parse(raw)
    } catch {
      // Even a malformed response can carry private user or tool text.
      this.options.diagnostic?.('malformed frame dropped')
      return
    }
    for (const handler of [...this.frameHandlers]) {
      try {
        handler(value, raw)
      } catch (error) {
        this.options.diagnostic?.(
          `frame handler threw: ${error instanceof Error ? error.message : String(error)}`
        )
      }
    }
  }
}
