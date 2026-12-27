import { StringDecoder } from 'node:string_decoder'
import { htmlFileMediaType } from '@kun/remote-protocol'
import { randomUUID } from 'node:crypto'
import { opendir, realpath, stat } from 'node:fs/promises'
import type { Dir } from 'node:fs'
import { basename, dirname, extname, join, relative, resolve } from 'node:path'
import type { ServerRuntime } from '../../server/routes/server-runtime.js'
import type { RemoteScope } from '../contracts.js'
import { projects } from './project-directory.js'
import { workSpaces } from '../work/spaces.js'
import { FILE_MAX_BYTES, inside, fileRevision, rootRevision, checkedProjectRead } from './project-content.js'
import { projectFileIdentity } from './identity.js'
import { permittedProjectFile } from './project-file-permissions.js'
const TTL = 10 * 60 * 1000
const MIME: Record<string, string> = { '.pdf': 'application/pdf', '.png': 'image/png', '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg', '.webp': 'image/webp', '.json': 'application/json', '.md': 'text/markdown',
  '.txt': 'text/plain', '.html': 'text/html', '.htm': 'text/html', '.csv': 'text/csv' }
type Entry = { fileRef: string; fileId: string; name: string; kind: 'file' | 'directory'; revision: string;
  available: boolean; size?: number; mimeType?: string; displayPath?: string; parentRef?: string; modifiedAt?: number; snippet?: string }
type Handle = { scope: string; projectId: string; root: string; rootVersion: string; path: string; entry: Entry; expires: number }
type Scan = { scope: string; projectId: string; root: string; rootVersion: string; rootRef: string; parentRef?: string;
  query?: string; mode?: 'name' | 'content'; pending: string[]; directory?: Dir; currentPath?: string;
  content?: { handle: Handle; offset: number; tail: string; decoder: StringDecoder }; expires: number; busy: boolean }
function scopeKey(scope: RemoteScope) { return JSON.stringify([scope.accountId, scope.deviceId, scope.authorizationId]) }
export class RemoteProjectFiles {
  private handles = new Map<string, Handle>()
  private scans = new Map<string, Scan>()
  private pages = new Map<string, { scan: Scan; limit: number; value: unknown; expires: number }>()
  private expiryTimer?: NodeJS.Timeout
  private closed = false
  constructor(private runtime: ServerRuntime) {
    runtime.registerRemoteCleanup?.(() => this.close())
  }
  async close() {
    this.closed = true
    if (this.expiryTimer) clearTimeout(this.expiryTimer)
    const directories = [...new Set([...this.scans.values()].map((scan) => scan.directory).filter((dir): dir is Dir => Boolean(dir)))]
    this.scans.clear(); this.pages.clear(); this.handles.clear()
    await Promise.allSettled(directories.map((dir) => dir.close()))
  }
  private armExpiry() {
    if (this.expiryTimer) clearTimeout(this.expiryTimer)
    if (this.closed || !this.scans.size) return
    const next = Math.min(...[...this.scans.values()].map((scan) => scan.expires))
    this.expiryTimer = setTimeout(() => { try { this.prune() } catch { /* re-arm even if pruning fails */ } this.armExpiry() }, Math.max(1000, next - Date.now() + 1))
    this.expiryTimer.unref()
  }
  private prune() {
    if (this.closed) throw new Error('FILE_NOT_ALLOWED')
    const now = Date.now()
    for (const [id, row] of this.pages) if (row.expires < now) this.pages.delete(id)
    while (this.pages.size >= 64) this.pages.delete(this.pages.keys().next().value!)
    for (const [id, row] of this.handles) if (row.expires < now) this.handles.delete(id)
    for (const [id, row] of this.scans) if (row.expires < now && !row.busy) {
      this.scans.delete(id); void row.directory?.close().catch(() => {})
    }
    while (this.handles.size >= 4096) this.handles.delete(this.handles.keys().next().value!)
    while (this.scans.size >= 32) {
      const found = [...this.scans].find(([, row]) => !row.busy)
      if (!found) throw new Error('BACKPRESSURE')
      const [id, row] = found
      this.scans.delete(id); void row.directory?.close().catch(() => {})
    }
  }
  private async root(projectId: string) {
    // A Work space is read through the same protected-path checks as a Code project.
    const project = (await projects(this.runtime)).find((p) => p.id === projectId) ?? (await workSpaces(this.runtime)).find((p) => p.id === projectId)
    if (!project) throw new Error('NOT_FOUND')
    return { root: project.path, rootVersion: rootRevision(await stat(project.path)) }
  }
  private permitted(root: string, path: string) {
    return permittedProjectFile(this.runtime, root, path)
  }
  private async issue(scan: Pick<Scan, 'scope' | 'projectId' | 'root' | 'rootVersion'>, path: string, parentRef?: string) {
    if (!await this.permitted(scan.root, path)) return null
    const info = await stat(await realpath(path))
    if (!info.isDirectory() && !info.isFile()) return null
    const entry: Entry = { fileRef: 'file_' + randomUUID().replaceAll('-', ''), name: basename(path),
      fileId: projectFileIdentity(this.runtime.rooms!.deps.dataDir, scan.projectId, scan.rootVersion, await realpath(path)),
      kind: info.isDirectory() ? 'directory' : 'file', revision: fileRevision(info), parentRef,
      displayPath: relative(scan.root, path), modifiedAt: Math.trunc(info.mtimeMs), available: info.isDirectory() || info.size > 0 && info.size <= FILE_MAX_BYTES,
      ...(info.isFile() ? { size: info.size, mimeType: htmlFileMediaType(path) ?? MIME[extname(path).toLowerCase()] ?? 'application/octet-stream' } : {}) }
    this.prune()
    const handle = { ...scan, path, entry, expires: Date.now() + TTL }
    this.handles.set(entry.fileRef, handle)
    return handle
  }
  private async validate(scope: RemoteScope, projectId: string, fileRef: string, revision?: string) {
    this.prune()
    const handle = this.handles.get(fileRef), root = await this.root(projectId)
    if (!handle || handle.scope !== scopeKey(scope) || handle.projectId !== projectId ||
      handle.root !== root.root || handle.rootVersion !== root.rootVersion ||
      revision && revision !== handle.entry.revision || !await this.permitted(root.root, handle.path) ||
      fileRevision(await stat(await realpath(handle.path))) !== handle.entry.revision) throw new Error('FILE_NOT_ALLOWED')
    return handle
  }
  /** Host-only reverse lookup for a PTY cwd. Match registered roots, never an arbitrary parent. */
  async terminalFolder(scope: RemoteScope, cwd: string) {
    const path = await realpath(cwd)
    const roots = [...await projects(this.runtime), ...await workSpaces(this.runtime)]
    const project = roots.filter(root => inside(root.path, path)).sort((a, b) => b.path.length - a.path.length)[0]
    if (!project || !await this.permitted(project.path, path)) throw Error('FILE_NOT_ALLOWED')
    const projectId = project.id
    if (path === project.path) return { projectId }
    const handle = await this.issue({ scope: scopeKey(scope), projectId, root: project.path,
      rootVersion: rootRevision(await stat(project.path)) }, path)
    if (handle?.entry.kind !== 'directory') throw Error('FILE_NOT_ALLOWED')
    return { projectId, parentRef: handle.entry.fileRef }
  }
  /** Re-resolve a scoped directory immediately before PTY creation. Never return the unverified handle path. */
  async terminalDirectory(scope: RemoteScope, projectId: string, parentRef?: string) {
    const base = parentRef ? await this.validate(scope, projectId, parentRef) : undefined
    const { root, rootVersion } = await this.root(projectId)
    if (base && (base.entry.kind !== 'directory' || base.root !== root || base.rootVersion !== rootVersion))
      throw Error('FILE_NOT_ALLOWED')
    const cwd = await realpath(base?.path ?? root)
    const info = await stat(cwd)
    if (!info.isDirectory() || !await this.permitted(root, cwd) ||
        (base && fileRevision(info) !== base.entry.revision)) throw Error('FILE_NOT_ALLOWED')
    return cwd
  }
  async preview(scope: RemoteScope, p: { projectId: string; fileRef: string; expectedRevision: string }) {
    const handle = await this.validate(scope, p.projectId, p.fileRef, p.expectedRevision)
    if (handle.entry.kind !== 'file') throw new Error('FILE_NOT_ALLOWED')
    return { file: handle.entry, export: { projectId: p.projectId, fileRef: p.fileRef, revision: p.expectedRevision } }
  }
  /** A relative path from a document or the root becomes a fileRef only if the real path stays inside and is permitted. */
  async resolve(scope: RemoteScope, p: { projectId: string; relativePath: string; baseRef?: string }) {
    const root = await this.root(p.projectId)
    let base = root.root
    if (p.baseRef) {
      const handle = await this.validate(scope, p.projectId, p.baseRef)
      base = handle.entry.kind === 'directory' ? handle.path : dirname(handle.path)
    }
    const target = resolve(base, p.relativePath)
    if (!inside(root.root, target)) throw new Error('FILE_NOT_ALLOWED')
    const handle = await this.issue({ scope: scopeKey(scope), projectId: p.projectId, ...root }, target).catch((error: NodeJS.ErrnoException) => {
      if (error?.code === 'ENOENT') throw new Error('NOT_FOUND')
      throw error
    })
    if (!handle) throw new Error('FILE_NOT_ALLOWED')
    return { file: handle.entry }
  }
  async read(scope: RemoteScope, projectId: string, fileRef: string, revision: string) {
    const handle = await this.validate(scope, projectId, fileRef, revision)
    if (!handle.entry.available || handle.entry.kind !== 'file') throw new Error('FILE_NOT_ALLOWED')
    const result = await checkedProjectRead(handle.root, handle.path, revision, 0, FILE_MAX_BYTES, (path) => this.permitted(handle.root, path))
    await this.validate(scope, projectId, fileRef, revision)
    return { ...result, mimeType: handle.entry.mimeType ?? 'application/octet-stream' }
  }
  async page(scope: RemoteScope, p: { projectId: string; parentRef?: string; cursor?: string; limit: number;
    query?: string; mode?: 'name' | 'content' }) {
    this.prune()
    let scan: Scan, cursor = p.cursor
    if (cursor) {
      const cached = this.pages.get(cursor)
      const old = this.scans.get(cursor) ?? cached?.scan, current = await this.root(p.projectId)
      if (!old || old.scope !== scopeKey(scope) || old.projectId !== p.projectId || old.parentRef !== p.parentRef ||
        old.query !== p.query || old.mode !== p.mode || old.root !== current.root || old.rootVersion !== current.rootVersion)
        throw new Error('INVALID_CURSOR')
      if (cached) {
        if (cached.limit !== p.limit) throw new Error('INVALID_CURSOR')
        return cached.value as { projectId: string; rootRef: string; parentRef?: string; entries: Entry[];
          hasMore: boolean; nextCursor?: string; scanned: number; complete: boolean; searchScope: string }
      }
      scan = old
    } else {
      const root = await this.root(p.projectId), key = scopeKey(scope)
      const base = p.parentRef ? await this.validate(scope, p.projectId, p.parentRef) : null
      if (base && base.entry.kind !== 'directory') throw new Error('FILE_NOT_ALLOWED')
      const issued = await this.issue({ ...root, scope: key, projectId: p.projectId }, root.root)
      if (!issued) throw new Error('FILE_NOT_ALLOWED')
      scan = { ...root, scope: key, projectId: p.projectId, rootRef: issued.entry.fileRef,
        parentRef: p.parentRef, pending: [base?.path ?? root.root], query: p.query, mode: p.mode,
        expires: Date.now() + TTL, busy: false }
      cursor = 'scan_' + randomUUID().replaceAll('-', ''); this.scans.set(cursor, scan)
    }
    if (scan.busy) throw new Error('BACKPRESSURE')
    scan.busy = true
    const entries: Entry[] = [], deadline = Date.now() + 1000
    let scanned = 0, bytes = 0
    try {
      while (entries.length < p.limit && scanned < 512 && bytes < 1024 * 1024 && Date.now() < deadline) {
        if (this.closed) throw new Error('FILE_NOT_ALLOWED')
        if (scan.content) {
          const current = scan.content
          const chunk = await checkedProjectRead(scan.root, current.handle.path, current.handle.entry.revision,
            current.offset, 64 * 1024, (path) => this.permitted(scan.root, path)).catch(() => null)
          if (!chunk || chunk.data.includes(0)) { scan.content = undefined; continue }
          bytes += chunk.data.length
          const decoded = current.offset + chunk.data.length >= chunk.size ? current.decoder.end(chunk.data) : current.decoder.write(chunk.data)
          const raw = current.tail + decoded, text = raw.toLowerCase(), query = p.query!.toLowerCase()
          current.offset += chunk.data.length
          current.tail = raw.slice(-Math.max(query.length + 4, 256))
          const hit = text.indexOf(query)
          if (hit >= 0) {
            entries.push({ ...current.handle.entry, snippet: raw.slice(Math.max(0, hit - 60), hit + query.length + 90).replace(/\s+/g, ' ').trim() })
            scan.content = undefined
          }
          else if (current.offset >= chunk.size) scan.content = undefined
          continue
        }
        if (!scan.directory) {
          const next = scan.pending.pop()
          if (!next) break
          if (!await this.permitted(scan.root, next)) continue
          scan.directory = await opendir(next); scan.currentPath = next
        }
        const dirent = await scan.directory.read()
        if (!dirent) { await scan.directory.close(); scan.directory = undefined; continue }
        scanned++
        const path = join(scan.currentPath!, dirent.name)
        const handle = await this.issue(scan, path, p.parentRef).catch(() => null)
        if (!handle) continue
        if (p.query !== undefined && dirent.isDirectory()) {
          if (scan.pending.length >= 2048) throw new Error('SEARCH_LIMIT_REACHED')
          scan.pending.push(path)
          continue
        }
        if (p.query === undefined || dirent.name.toLowerCase().includes(p.query.toLowerCase())) entries.push(handle.entry)
        else if (p.mode === 'content' && handle.entry.kind === 'file' && handle.entry.available)
          scan.content = { handle, offset: 0, tail: '', decoder: new StringDecoder('utf8') }
      }
      if (this.closed) throw new Error('FILE_NOT_ALLOWED')
      const currentRoot = await this.root(p.projectId)
      if (currentRoot.root !== scan.root || currentRoot.rootVersion !== scan.rootVersion) throw new Error('FILE_NOT_ALLOWED')
      const hasMore = Boolean(scan.directory || scan.pending.length || scan.content)
      this.scans.delete(cursor)
      const nextCursor = hasMore ? 'scan_' + randomUUID().replaceAll('-', '') : undefined
      if (nextCursor) this.scans.set(nextCursor, scan)
      scan.expires = Date.now() + TTL
      const value = { projectId: p.projectId, rootRef: scan.rootRef, parentRef: scan.parentRef, entries, hasMore,
        nextCursor, scanned, complete: !hasMore, searchScope: p.mode ?? 'name' }
      this.pages.set(cursor, { scan, limit: p.limit, value, expires: scan.expires })
      return value
    } catch (error) {
      this.scans.delete(cursor)
      await scan.directory?.close().catch(() => {})
      scan.directory = undefined
      throw error
    } finally { scan.busy = false; this.armExpiry() }
  }
}
