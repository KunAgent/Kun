import process from 'node:process'
import { redactSecretText } from '../config/secret-redaction.js'

export type ProcessFatalKind = 'uncaughtException' | 'unhandledRejection'

type Boundary = {
  component: 'serve' | 'manager' | 'desktop'
  exitCode?: number
  exit?(code: number): void
  close?(): Promise<void> | void
  /** Must finish synchronously. The desktop exits as soon as this returns. */
  onFatal?(kind: ProcessFatalKind, reason: unknown, exitCode: number): void
}

// The MCP SDK reports this specific reconnectable failure from its background
// SSE reader (#639). Never classify arbitrary EIO/EPIPE or thrown exceptions
// as recoverable: they may have come from the data owner, not a transport.
function isMcpDisconnect(reason: unknown): boolean {
  try {
    return reason instanceof Error && reason.name === 'Error' &&
      /^SSE stream disconnected: (?:Error: |TypeError: )?(?:socket hang up|terminated|read ECONNRESET|fetch failed)$/u.test(reason.message)
  } catch { return false }
}

function report(component: string, kind: string, reason: unknown): void {
  let detail = 'unavailable error detail'
  try {
    const raw = reason instanceof Error ? reason.stack ?? reason.message : String(reason)
    detail = redactSecretText(raw.slice(0, 4096)).slice(0, 4096)
  } catch { /* a rejection can even be an object with a throwing toString */ }
  try { process.stderr.write(`kun ${component}: ${kind}: ${detail}\n`) } catch { /* broken stderr */ }
}

/** Install once at a process entry, never on each hosted Runtime start. */
export function installProcessCrashBoundary(options: Boundary): () => void {
  let crashing = false
  const fatal = (kind: ProcessFatalKind, reason: unknown) => {
    if (crashing) return
    crashing = true
    const code = options.exitCode ?? 70
    let finished = false
    const finish = () => {
      if (finished) return
      finished = true
      clearTimeout(deadline)
      if (options.exit) {
        try { options.exit(code); return } catch { /* Electron not ready */ }
      }
      process.exit(code)
    }
    // Keep this timer referenced: a stuck close must not result in a clean exit.
    const deadline = setTimeout(finish, 3000)
    report(options.component, kind, reason)
    try { options.onFatal?.(kind, reason, code) } catch { /* diagnostics must never prevent exit */ }
    try {
      const closing = options.close?.()
      if (closing) void closing.then(finish, finish)
      else finish()
    } catch { finish() }
  }
  const exception = (error: unknown) => fatal('uncaughtException', error)
  const rejection = (reason: unknown) => {
    if (crashing) return
    if (options.component !== 'desktop' && isMcpDisconnect(reason)) {
      report(options.component, 'unhandledRejection (non-fatal, runtime stays up)', reason)
      return
    }
    fatal('unhandledRejection', reason)
  }
  process.on('uncaughtException', exception)
  process.on('unhandledRejection', rejection)
  return () => {
    process.off('uncaughtException', exception)
    process.off('unhandledRejection', rejection)
  }
}
