import { access, opendir, readdir, stat } from 'node:fs/promises'
import { checkDiscoveryError, databaseVersion, fileVersion, recentSummaries, rememberSummaries } from './recent-history-cache.js'
import { homedir } from 'node:os'
import { basename, dirname, join, relative, resolve, sep } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import type { CodexSessionSummary } from '../contracts/history-reference.js'
import { object, readCodexLines, string } from './codex-jsonl.js'
import { itemText, projectCodexRecord } from './codex-projection.js'

export interface DiscoverCodexOptions {
  codexHome?: string
  /** Automatic, bounded project summary lookup, not the full history browser. */
  recent?: boolean
  /** Targeted verification of an already-bound session, never a title search. */
  nativeSessionId?: string
  cwd?: string
  includeArchived?: boolean
  query?: string
  after?: string
  before?: string
  limit?: number
}
export const isCodexPath = (path: string): boolean => /\.jsonl(?:\.zst)?$/i.test(path)

export async function summarizeCodexFile(path: string, recentWorkspace?: string): Promise<CodexSessionSummary> {
  const key = JSON.stringify(['rollout', path, recentWorkspace])
  const version = recentWorkspace ? await fileVersion(path) : ''
  const cached = version && recentSummaries(key, version)?.[0]
  if (cached) return cached
  const metadata = await stat(path)
  const result: CodexSessionSummary = {
    sessionId: basename(path).replace(/\.jsonl(?:\.zst)?$/, ''), path: resolve(path),
    title: 'Codex conversation', workspace: '', updatedAt: metadata.mtime.toISOString(),
    archived: /[/\\]archived_sessions[/\\]/.test(path)
  }
  for await (const line of readCodexLines(path, recentWorkspace ? 256 * 1024 : undefined)) {
    if (line.ordinal > 40 || line.offset > 1024 * 1024) break
    const payload = object(line.value.payload)
    if (line.value.type === 'session_meta') {
      result.sessionId = string(payload.id) || result.sessionId
      result.workspace = string(payload.cwd)
      if (recentWorkspace && result.workspace !== recentWorkspace) break
      result.title = string(payload.title).slice(0, 120) || result.title
    }
    const firstUser = projectCodexRecord(line.value).find((item) => item.kind === 'user_message')
    if (firstUser) {
      if (result.title === 'Codex conversation') result.title = itemText(firstUser).replace(/\s+/g, ' ').slice(0, 120)
      break
    }
  }
  if (version) rememberSummaries(key, version, [result])
  return result
}

async function* walk(directory: string, depth = 0): AsyncGenerator<string> {
  if (depth > 5) return
  const entries = await readdir(directory, { withFileTypes: true }).catch(() => [])
  for (const entry of entries.sort((a, b) => b.name.localeCompare(a.name))) {
    const path = join(directory, entry.name)
    if (entry.isDirectory()) yield* walk(path, depth + 1)
    else if (entry.isFile() && isCodexPath(path)) yield path
  }
}

const batchSize = 40
// Keep only names, not open directory handles, transcript bodies or another summary cache.
const searches = new Map<string, { after: string[]; matches: string[] }>()

/** Newest-first traversal with a resumable path, including inside a flat day directory.
 * Completed directories count as steps too, so even a tree of empty folders is bounded. */
async function* scan(directory: string, after: string[], depth = 0): AsyncGenerator<{ path: string; file: boolean }> {
  const names: string[] = []
  const folders = new Set<string>()
  try {
    for await (const entry of await opendir(directory)) {
      const folder = entry.isDirectory() && depth < 5
      if (!folder && !(entry.isFile() && isCodexPath(entry.name))) continue
      const name = entry.name
      if (after[0] && (name > after[0] || (name === after[0] && (!folder || after.length === 1)))) continue
      // Keep one lookahead beyond the maximum number of steps in a refresh.
      if (names.length > batchSize && name <= names[0]!) continue
      names.push(name)
      names.sort()
      if (folder) folders.add(name)
      if (names.length > batchSize + 1) folders.delete(names.shift()!)
    }
  } catch (error) { checkDiscoveryError(error); return }
  for (const name of names.reverse()) {
    const path = join(directory, name)
    const file = !folders.has(name)
    if (!file) yield* scan(path, name === after[0] ? after.slice(1) : [], depth + 1)
    yield { path, file }
  }
}

async function recentRollouts(root: string, cwd: string): Promise<CodexSessionSummary[]> {
  const key = JSON.stringify([root, cwd])
  const prior = searches.get(key)
  const paths = new Set(prior?.matches)
  let after: string[] = []
  let remaining = batchSize - paths.size
  if (prior?.after.length) {
    // Check the head for newly created sessions while progressing through older files.
    for await (const entry of scan(root, [])) {
      if (entry.file) paths.add(entry.path)
      if (--remaining <= batchSize - (prior.matches.length + 4)) break
    }
  }
  for await (const entry of scan(root, prior?.after ?? [])) {
    if (entry.file) paths.add(entry.path)
    if (--remaining === 0) { after = relative(root, entry.path).split(sep); break }
  }
  const rows: CodexSessionSummary[] = []
  for (const path of paths) {
    try {
      const row = await summarizeCodexFile(path, cwd)
      if (row.workspace && resolve(row.workspace) === cwd && !row.archived) rows.push(row)
    } catch (error) { checkDiscoveryError(error) }
  }
  rows.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
  searches.delete(key)
  searches.set(key, { after, matches: rows.slice(0, 20).map(row => row.path) })
  if (searches.size > 8) searches.delete(searches.keys().next().value!)
  return rows
}

function iso(value: unknown): string {
  const numeric = typeof value === 'bigint' ? Number(value) : value
  const date = typeof numeric === 'number'
    ? new Date(numeric < 1e12 ? numeric * 1000 : numeric)
    : new Date(string(value))
  return Number.isFinite(date.getTime()) ? date.toISOString() : new Date(0).toISOString()
}

async function databaseSessions(home: string, options: DiscoverCodexOptions = {}): Promise<CodexSessionSummary[] | null> {
  let names: string[]
  try { names = (await readdir(home)).filter((name) => /^state_\d+\.sqlite$/.test(name)).sort((a, b) => b.localeCompare(a, undefined, { numeric: true })) }
  catch (error) { if (options.recent) checkDiscoveryError(error); return null }
  for (const name of names) {
    let db: DatabaseSync | undefined
    try {
      const database = join(home, name)
      const key = JSON.stringify(['codex', database, options])
      const version = options.recent ? await databaseVersion(database) : ''
      const cached = version && recentSummaries(key, version)
      if (cached) return resolveRolloutPaths(cached, key, version)
      db = new DatabaseSync(database, { readOnly: true })
      const columns = new Set((db.prepare('PRAGMA table_info(threads)').all() as Array<{ name: string }>).map((column) => column.name))
      if (!columns.has('id') || !columns.has('rollout_path') || (options.recent && !columns.has('cwd'))) continue
      const fields = ['id', 'rollout_path', 'title', 'cwd', 'updated_at', 'updated_at_ms', 'archived'].filter((field) => columns.has(field))
      const order = columns.has('updated_at_ms') ? 'updated_at_ms' : columns.has('updated_at') ? 'updated_at' : 'id'
      const clauses: string[] = []
      const parameters: Array<string | number> = []
      if (options.nativeSessionId) { clauses.push('id = ?'); parameters.push(options.nativeSessionId) }
      if (options.cwd && columns.has('cwd')) { clauses.push('cwd = ?'); parameters.push(resolve(options.cwd)) }
      if (!options.includeArchived && columns.has('archived')) clauses.push('(archived = 0 OR archived IS NULL)')
      if (options.query) {
        const searchable = ['title', 'id', 'cwd'].filter((field) => columns.has(field))
        clauses.push(`(${searchable.map((field) => `instr(lower(${field}), ?) > 0`).join(' OR ')})`)
        parameters.push(...searchable.map(() => options.query!.trim().toLocaleLowerCase()))
      }
      for (const [value, operator] of [[options.after, '>='], [options.before, '<=']] as const) {
        if (!value || order === 'id') continue
        const time = Date.parse(value)
        if (Number.isFinite(time)) { clauses.push(`${order} ${operator} ?`); parameters.push(order === 'updated_at_ms' ? time : Math.floor(time / 1000)) }
      }
      const where = clauses.length ? ` WHERE ${clauses.join(' AND ')}` : ''
      const limit = options.recent ? options.limit ?? 20 : 10000
      const projection = fields.map(field => field === 'title' ? 'substr(title, 1, 120) AS title' : field)
      const rows = db.prepare(`SELECT ${projection.join(', ')} FROM threads${where} ORDER BY ${order} DESC LIMIT ?`).all(...parameters, limit)
      const sessions = rows.flatMap((row): CodexSessionSummary[] => {
        const path = string(row.rollout_path)
        if (!path || !isCodexPath(path)) return []
        return [{ sessionId: string(row.id), path: resolve(home, path),
          title: string(row.title).slice(0, 120) || 'Codex conversation', workspace: string(row.cwd),
          updatedAt: iso(row.updated_at_ms ?? row.updated_at), archived: Number(row.archived) === 1 }]
      })
      // Cache the database rows, not the inferred compressed suffix. Compression may
      // change a path without touching SQLite, but doesn't warrant a fresh query.
      if (version) rememberSummaries(key, version, sessions)
      return resolveRolloutPaths(sessions, key, version)
    } catch (error) {
      // Busy or temporarily unavailable is not an empty project. Only fall back for missing/old schemas.
      if (options.recent) checkDiscoveryError(error)
    }
    finally { db?.close() }
  }
  return null
}

async function resolveRolloutPaths(sessions: CodexSessionSummary[], key: string, version: string): Promise<CodexSessionSummary[]> {
  // Compression creates/removes directory entries, not necessarily a SQLite update.
  // Check each distinct parent once rather than probing every file on every focus.
  const pathsKey = `paths:${key}`
  let pathsVersion = version
  if (version && sessions.length) {
    const parents = new Set(sessions.filter(row => row.path.endsWith('.jsonl')).map(row => dirname(row.path)))
    if (!parents.size) return sessions
    try {
      for (const dir of parents) pathsVersion += `|${await fileVersion(dir)}`
      const hit = recentSummaries(pathsKey, pathsVersion)
      if (hit) return hit
    } catch { pathsVersion = '' } // Missing parent: retry on the next refresh.
  }
  for (const session of sessions) {
    if (!session.path.endsWith('.jsonl')) continue
    try { await access(session.path) } catch {
      try { await access(`${session.path}.zst`); session.path += '.zst' } catch { /* Keep missing metadata visible. */ }
    }
  }
  if (pathsVersion && sessions.length) rememberSummaries(pathsKey, pathsVersion, sessions)
  return sessions
}

export async function discoverCodexSessions(options: DiscoverCodexOptions = {}): Promise<CodexSessionSummary[]> {
  const home = resolve(options.codexHome || process.env.CODEX_HOME || join(homedir(), '.codex'))
  let sessions = await databaseSessions(home, options)
  // An empty scoped query is normal. Do not rescan the user's entire rollout tree on focus.
  if (!sessions && options.recent) {
    sessions = options.cwd ? await recentRollouts(join(home, 'sessions'), resolve(options.cwd)) : []
  } else if (!sessions || (!sessions.length && !options.recent)) {
    sessions = []
    const roots = [join(home, 'sessions'), ...(options.includeArchived ? [join(home, 'archived_sessions')] : [])]
    for (const root of roots) {
      for await (const path of walk(root)) {
        if (options.nativeSessionId && !basename(path).includes(options.nativeSessionId)) continue
        try { sessions.push(await summarizeCodexFile(path)) } catch { /* Concurrently removed/broken source. */ }
        if (sessions.length >= 10000) break
      }
    }
  }
  const query = options.query?.trim().toLocaleLowerCase()
  const seen = new Set<string>()
  return sessions.filter((session) => {
    if (options.nativeSessionId && session.sessionId !== options.nativeSessionId) return false
    // A targeted fork must be able to reject ambiguous rollout IDs.
    if (!options.nativeSessionId && seen.has(session.sessionId)) return false
    if (!options.includeArchived && session.archived) return false
    if (options.cwd && (!session.workspace || resolve(session.workspace) !== resolve(options.cwd))) return false
    if (query && !`${session.title} ${session.sessionId} ${session.workspace}`.toLocaleLowerCase().includes(query)) return false
    if (options.after && session.updatedAt < options.after) return false
    if (options.before && session.updatedAt > options.before) return false
    seen.add(session.sessionId)
    return true
  }).sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)).slice(0, Math.min(500, Math.max(1, options.limit ?? 100)))
}

/** Resolve only rollout files inside the selected source's Codex tree. */
export async function resolveCodexParentPath(source: string, sessionId: string): Promise<string | undefined> {
  const normalized = resolve(source)
  const marker = normalized.match(/^(.*)[/\\](?:sessions|archived_sessions)[/\\]/)
  const root = marker?.[1] || resolve(source, '..')
  const rows = await databaseSessions(root, { includeArchived: true, query: sessionId })
  const known = rows?.find((row) => row.sessionId === sessionId)
  if (known) return known.path
  const directories = marker ? [join(root, 'sessions'), join(root, 'archived_sessions')] : [root]
  for (const directory of directories) {
    let count = 0
    for await (const path of walk(directory)) {
      if (++count > 10000) break
      if (!basename(path).includes(sessionId)) continue
      try { if ((await summarizeCodexFile(path)).sessionId === sessionId) return path } catch { /* Missing parent. */ }
    }
  }
  return undefined
}
