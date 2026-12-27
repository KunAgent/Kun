import type { ProcessFatalKind } from '../../kun/src/shared/process-crash-boundary'

// The bootstrap entry also runs update probes and the installer. The regular
// logger registers its sink only when the desktop module graph has loaded.
type FatalLogWriter = (timestamp: Date, line: string) => void
let writer: FatalLogWriter | undefined

export function setDesktopFatalLogWriter(write: FatalLogWriter): void {
  writer = write
}

function diagnostic(reason: unknown) {
  // Messages, arbitrary rejection values, absolute paths and function names
  // can all contain user content. Persist only known types and code locations.
  try {
    if (!(reason instanceof Error)) return { error: 'non-error' }
    const known = [
      'Error', 'TypeError', 'RangeError', 'ReferenceError', 'SyntaxError', 'AbortError',
      'TimeoutError', 'ServiceManagerTransportError', 'ServiceManagerHttpError'
    ]
    const { name, stack, message } = reason
    const error = known.includes(name) ? name : 'Error'
    const kind = error === 'ServiceManagerTransportError' && 'kind' in reason ? reason.kind : undefined
    const transport = kind === 'timeout' || kind === 'connection_refused' || kind === 'socket_closed' ? kind : undefined
    const frames: string[] = []
    // An error message can span multiple lines and even resemble stack frames.
    const header = name.length + message.length + 3
    const firstFrame = header <= 8192 && stack?.startsWith(`${name}: ${message}\n`) ? header : 0
    for (const line of stack?.slice(firstFrame, 8192).split('\n') ?? []) {
      if (!line.startsWith('    at ')) continue
      const frame = line.replaceAll('\\', '/').match(
        /\/((?:out\/main|src\/main|kun\/src)\/[\w./-]{1,128}\.[cm]?[jt]s:\d{1,8}:\d{1,8})\)?$/u
      )
      if (frame) frames.push(frame[1])
      if (frames.length === 8) break
    }
    return { error, transport, frames }
  } catch { return { error: 'unavailable' } }
}

export function reportDesktopFatal(kind: ProcessFatalKind, reason: unknown, exitCode: number): void {
  if (!writer) return
  const now = new Date()
  const info = { pid: process.pid, exitCode, kind, ...diagnostic(reason) }
  writer(now, `[${now.toISOString()}] [ERROR] [desktop-fatal] ${JSON.stringify(info)}\n`)
}
