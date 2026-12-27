import { watch, type BigIntStats, type FSWatcher } from 'node:fs'
import { lstat, opendir } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join, resolve } from 'node:path'
import type { CodexSessionSummary } from '../contracts/history-reference.js'
import type { discoverCodexSessions } from './codex-discovery.js'
import { MAX_RECORD_BYTES, object, readCodexLines, string } from './codex-jsonl.js'
import { isClaudeInput } from './claude-projection.js'
import { checkDiscoveryError, recentSummaries, rememberSummaries } from './recent-history-cache.js'

type DiscoveryOptions = Parameters<typeof discoverCodexSessions>[0] & { claudeHome?: string }

const headBytes = 256 * 1024
type ProbeBudget = { expanded: boolean; deferred: boolean }

/** List discovery retains small summaries, never transcript graphs or message bodies. */
async function summarize(path: string, budget?: ProbeBudget, metadata?: BigIntStats): Promise<CodexSessionSummary | undefined> {
  const recent = Boolean(budget)
  const info = metadata ?? await lstat(path, { bigint: true })
  if (!info.isFile()) return
  const signature = [info.dev, info.ino, info.size, info.mtimeNs, info.ctimeNs].join(':')
  const key = JSON.stringify(['claude-code', path, recent])
  const cached = recentSummaries(key, signature)
  if (cached) return cached[0]
  let row = await readSummary(path, info, recent ? headBytes : undefined)
  // A prefix cut in the middle of a JSON record contains no trustworthy identity.
  // Allow one extended probe per poll, never a full transcript scan per candidate.
  if (budget && !row && (info.size > headBytes || /\.zst$/iu.test(path))) {
    if (budget.expanded) { budget.deferred = true; return }
    budget.expanded = true
    row = await readSummary(path, info, headBytes + MAX_RECORD_BYTES)
  }
  rememberSummaries(key, signature, row ? [row] : [])
  return row
}

async function readSummary(path: string, info: BigIntStats, limit?: number): Promise<CodexSessionSummary | undefined> {
  let customTitle = '', aiTitle = '', firstPrompt = ''
  const session: CodexSessionSummary = { path, sessionId: '', title: '', workspace: '', updatedAt: '', archived: false }
  let hasMain = false
  for await (const line of readCodexLines(path, limit)) {
    const r = line.value
    if (line.malformed || r.isSidechain === true) continue
    session.sessionId ||= string(r.sessionId)
    if (r.type === 'custom-title') customTitle = string(r.customTitle).slice(0, 120)
    if (r.type === 'ai-title') aiTitle = string(r.aiTitle).slice(0, 120)
    if (!['user', 'assistant'].includes(string(r.type))) continue
    hasMain = true
    session.workspace = string(r.cwd) || session.workspace
    session.updatedAt = string(r.timestamp) || session.updatedAt
    if (!firstPrompt && isClaudeInput(r)) {
      const content = object(r.message).content
      firstPrompt = (typeof content === 'string' ? content : Array.isArray(content)
        ? content.map((part) => string(object(part).text)).join(' ') : '').replace(/\s+/gu, ' ').slice(0, 120)
    }
    if (limit && line.end >= headBytes && session.sessionId && session.workspace) break
  }
  if (!hasMain || !session.sessionId || (limit && !session.workspace)) return
  session.title = customTitle || aiTitle || firstPrompt || 'Claude Code conversation'
  if (limit || !session.updatedAt) session.updatedAt = new Date(Number(info.mtimeMs)).toISOString()
  return session
}

// Directory mtimes miss appends to old transcripts. One passive, non-recursive
// watcher invalidates the current project's summary without doing I/O on events.
// Drop it when polling stops, a project changes or access is revoked.
let generation = 0
export class ClaudeProjectWatch {
  private current?: { directory: string; stamp: string; version: number; watcher: FSWatcher; idle: NodeJS.Timeout }
  private stopped = false

  observe(directory: string, stamp: string): number | undefined {
    if (this.stopped) return
    if (this.current?.directory === directory && this.current.stamp === stamp) {
      this.current.idle.refresh()
      return this.current.version
    }
    this.release()
    try {
      const watcher = watch(directory, { persistent: false })
      const invalidate = () => { if (this.current?.watcher === watcher) this.release() }
      watcher.once('change', invalidate)
      watcher.on('error', invalidate)
      this.current = { directory, stamp, version: ++generation, watcher, idle: setTimeout(invalidate, 90_000).unref() }
      return this.current.version
    } catch { return undefined } // Network volumes, unsupported watchers or descriptor pressure.
  }

  private release(): void {
    if (!this.current) return
    clearTimeout(this.current.idle)
    this.current.watcher.close()
    this.current = undefined
  }

  stop(): void { this.stopped = true; this.release() }
}

async function* transcripts(directory: string, recent: boolean, nativeSessionId?: string) {
  const newest: Array<{ path: string; info: BigIntStats }> = []
  const entries = await opendir(directory).catch(error => { if (recent) checkDiscoveryError(error) })
  if (!entries) return
  for await (const entry of entries) {
    if (!entry.isFile() || !/\.jsonl(?:\.zst)?$/iu.test(entry.name) || entry.name.startsWith('agent-')) continue
    if (nativeSessionId && entry.name !== `${nativeSessionId}.jsonl`) continue
    const path = join(directory, entry.name)
    if (!recent) { yield { path, info: undefined }; continue }
    // The same lstat both ranks a file and validates its cached summary. Keep only
    // the small leading window, in order, even for a very large project directory.
    const info = await lstat(path, { bigint: true }).catch(checkDiscoveryError)
    if (!info?.isFile() || (newest.length === 40 && newest[39]!.info.mtimeNs >= info.mtimeNs)) continue
    let at = newest.length
    while (at && newest[at - 1]!.info.mtimeNs < info.mtimeNs) at--
    newest.splice(at, 0, { path, info })
    if (newest.length > 40) newest.pop()
  }
  if (recent) yield* newest
}

export async function discoverClaudeSessions(options: DiscoveryOptions = {}, projectWatch?: ClaudeProjectWatch): Promise<CodexSessionSummary[]> {
  const root = join(resolve(options.claudeHome || process.env.CLAUDE_CONFIG_DIR || join(homedir(), '.claude')), 'projects')
  const sessions: CodexSessionSummary[] = []
  const limit = Math.max(1, Math.min(200, options.limit ?? 100))
  const newestFirst = (a: CodexSessionSummary, b: CodexSessionSummary) => b.updatedAt.localeCompare(a.updatedAt)
  async function visit(directory: string) {
    const info = await lstat(directory, { bigint: true }).catch(error => { if (options.recent) checkDiscoveryError(error) })
    if (!info?.isDirectory()) return
    const stamp = [info.dev, info.ino, info.mtimeNs, info.ctimeNs].join(':')
    const observation = options.recent ? projectWatch?.observe(directory, stamp) : undefined
    const version = `${stamp}:${observation ?? 'poll'}`
    const key = JSON.stringify(['claude-project', directory, options])
    const hit = options.recent && recentSummaries(key, version)
    if (hit) { sessions.push(...hit); return }
    const budget = options.recent ? { expanded: false, deferred: false } : undefined
    for await (const { path, info: metadata } of transcripts(directory, Boolean(options.recent), options.nativeSessionId)) {
      try {
        const session = await summarize(path, budget, metadata)
        if (!session) continue
        if (options.cwd && (!session.workspace || resolve(session.workspace) !== resolve(options.cwd))) continue
        if (options.query && !`${session.title} ${session.sessionId} ${session.workspace}`.toLocaleLowerCase().includes(options.query.toLocaleLowerCase())) continue
        if (options.after && Date.parse(session.updatedAt) < Date.parse(options.after)) continue
        if (options.before && Date.parse(session.updatedAt) > Date.parse(options.before)) continue
        sessions.push(session)
        if (options.recent && sessions.length >= limit) break // already ordered by file mtime
        if (sessions.length >= limit * 2) sessions.sort(newestFirst).length = limit
      } catch (error) { if (options.recent) checkDiscoveryError(error) }
    }
    // Revalidate periodically even if the OS missed a notification. Small or
    // partial results and unwatched directories coalesce only short bursts.
    if (budget && !budget.deferred) rememberSummaries(key, version, sessions,
      observation !== undefined && sessions.length === limit ? 15 * 60_000 : 4000)
  }
  if (options.recent) {
    // Slugs may collide: visit just this directory but still verify each recorded cwd.
    if (options.cwd) await visit(join(root, options.cwd.replace(/[^a-zA-Z0-9]/g, '-')))
  } else {
    const projects = await opendir(root).catch(error => {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
    })
    if (projects) for await (const project of projects) if (project.isDirectory()) await visit(join(root, project.name))
  }
  return sessions.sort(newestFirst).slice(0, limit)
}
