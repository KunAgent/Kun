import { TERMINAL_LIMITS, isAbsoluteTerminalCwd, type TerminalDetails, type TerminalLaunch, type TerminalSession } from '@kun/remote-protocol'
import { stripVTControlCharacters } from 'node:util'

export type TaskState = {
  request: TerminalLaunch
  info: TerminalSession
  startedAt: number
  detachedAt?: number
  parkedAt?: number
  exitAt?: number
  unread?: boolean
  preview?: string
  currentCwd?: string
  queryAt?: number
  querying?: Promise<void>
  session?: { currentDirectory?(): Promise<string | undefined> }
}

/** Fixed ceilings, never renewed by listing, parking, or reconnecting. */
export function retentionDeadline(run: TaskState) {
  if (run.exitAt !== undefined && run.request.job) return run.exitAt + TERMINAL_LIMITS.resultMs
  if (run.request.job || (run.request.longRunning && run.exitAt === undefined))
    return run.startedAt + TERMINAL_LIMITS.longRunningMs
  return Math.min(
    run.parkedAt === undefined ? Infinity : run.parkedAt + TERMINAL_LIMITS.parkedMs,
    run.detachedAt === undefined ? Infinity : run.detachedAt + TERMINAL_LIMITS.retentionMs,
    run.exitAt === undefined ? Infinity : run.exitAt + TERMINAL_LIMITS.retentionMs
  )
}

/** Presentation only. Never treat terminal escape sequences as paths or commands. */
export function previewLine(data: string, previous?: string) {
  const text = stripVTControlCharacters(data.slice(-2048)).trimEnd().split(/[\r\n]/).pop()
  const clean = text?.replace(/[\p{Cc}\u2028-\u202e\u2066-\u2069]/gu, '').trim()
  if (!clean) return previous
  if (/password|secret|bearer\s|api[_-]?key|token[=:]|private key/i.test(clean)) return '•••'
  return clean.slice(0, 160).replace(/[\ud800-\udbff]$/, '')
}

export function describe(run: TaskState, extended?: boolean): TerminalSession {
  if (!extended) return run.info
  const { directory, job, tmux } = run.request, expiresAt = retentionDeadline(run)
  const details: TerminalDetails = {
    kind: job ? 'job' : tmux ? 'tmux' : 'shell', startedAt: run.startedAt, unread: Boolean(run.unread),
    ...(run.exitAt !== undefined && { endedAt: run.exitAt }),
    ...(Number.isFinite(expiresAt) && { expiresAt }), ...(directory && { directory }),
    ...(run.currentCwd && { currentCwd: run.currentCwd }), ...(run.preview && { preview: run.preview }),
    ...(job && { watching: job.watch })
  }
  return { ...run.info, details }
}

/** At most one process lookup per shell at a time. Never use this display hint for authorization. */
export async function refreshDirectory(run: TaskState, now: number, explicit = false) {
  if (run.request.job || run.request.tmux || run.exitAt !== undefined || !run.session?.currentDirectory) return
  if (run.querying) return run.querying
  if (!explicit && run.queryAt !== undefined && now - run.queryAt < 3000) return
  run.queryAt = now
  run.querying = run.session.currentDirectory().then(value => {
    run.currentCwd = isAbsoluteTerminalCwd(value) ? value : undefined
  }).catch(() => { run.currentCwd = undefined }).finally(() => { run.querying = undefined })
  return run.querying
}
