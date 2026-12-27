import { randomUUID } from 'node:crypto'
import type { AcpConnection } from './acp-connection.js'
import { AcpError } from './acp-schema.js'
import type { DelegatedSessionPreparation } from '../delegated-session-binding.js'

export type ListedSession = { key: string; harnessId: string; title: string; updatedAt: string; sessionId: string }
type Source = { connection: WeakRef<AcpConnection>; harnessId: string; workspace: string }
type Selection = Source & { sessionId: string; expires: number; scope: string }

// A per-thread process can expose the same on-disk CLI history as a sibling.
// Use account identity only for server-side comparisons, never as a UI key.
function scopeFor(source: Source, conn: AcpConnection, sessionId: string): string {
  return JSON.stringify([source.harnessId, source.workspace, conn.identity, sessionId])
}

/** Only enumerate peers already running for this workspace. Discovery must not start an agent,
 * prompt for login or give the renderer a credential identity or an arbitrary resume primitive. */
export class AcpSessionDirectory {
  private readonly sources = new Set<Source>()
  private readonly listed = new Map<string, Selection>()
  private readonly pending = new Map<string, Selection>()

  observe(conn: AcpConnection, harnessId: string, workspace: string): void {
    for (const source of this.sources) {
      const peer = source.connection.deref()
      if (!peer || peer.closed) this.sources.delete(source)
      else if (peer === conn && source.workspace === workspace && source.harnessId === harnessId) return
    }
    this.sources.add({ connection: new WeakRef(conn), harnessId, workspace })
  }

  private owned(source: Source, conn: AcpConnection, id: string): boolean {
    if (conn.ownsSession(id)) return true
    for (const other of this.sources) {
      if (other.workspace !== source.workspace || other.harnessId !== source.harnessId) continue
      const peer = other.connection.deref()
      if (peer && !peer.closed && peer.identity === conn.identity && peer.ownsSession(id)) return true
    }
    return false
  }

  private reserved(scope: string): boolean {
    for (const selection of this.pending.values()) {
      if (selection.scope === scope && selection.expires > Date.now()) return true
    }
    return false
  }

  hasSelection(threadId: string): boolean {
    const selection = this.pending.get(threadId)
    if (!selection) return false
    if (selection.expires > Date.now()) return true
    this.pending.delete(threadId)
    return false
  }

  async discover(workspace: string, signal?: AbortSignal): Promise<{ sessions: ListedSession[]; failed: number }> {
    const sessions: ListedSession[] = []
    const seen = new Set<string>()
    let failed = 0
    for (const [key, row] of this.listed) if (row.expires <= Date.now()) this.listed.delete(key)
    const peers = [...this.sources].filter(source => {
      const conn = source.connection.deref()
      if (!conn || conn.closed) { this.sources.delete(source); return false }
      const caps = conn.initResult?.agentCapabilities
      const session = caps?.sessionCapabilities as { list?: unknown } | undefined
      return source.workspace === workspace && caps?.loadSession && session?.list &&
        typeof session.list === 'object' && !Array.isArray(session.list)
    })
    await Promise.all(peers.slice(-12).map(async source => {
      const conn = source.connection.deref()
      if (!conn || conn.closed) { this.sources.delete(source); return }
      let cursor: string | undefined
      const until = Date.now() + 5000
      try {
        for (let page = 0; page < 4 && Date.now() < until; page++) {
          const data: { sessions: unknown[]; nextCursor?: string } = await conn.rpc.request('session/list',
            { cwd: workspace, ...(cursor ? { cursor } : {}) }, { timeoutMs: Math.max(1, until - Date.now()), signal })
          if (!Array.isArray(data?.sessions)) throw new Error('Invalid list')
          for (const item of data.sessions.slice(0, 200)) {
            const row = item as Partial<ListedSession> & { cwd?: string }
            const id = row?.sessionId
            if (row?.cwd !== workspace || typeof id !== 'string' || !id.trim() || id.length > 512) continue
            const scope = scopeFor(source, conn, id)
            if (seen.has(scope) || this.owned(source, conn, id) || this.reserved(scope)) continue
            seen.add(scope)
            if (sessions.length >= 200) return
            const key = randomUUID()
            this.listed.set(key, { ...source, scope, sessionId: id, expires: Date.now() + 600_000 })
            sessions.push({ key, harnessId: source.harnessId, sessionId: id,
              title: typeof row.title === 'string' && row.title.trim() ? row.title.slice(0, 200) : id,
              updatedAt: typeof row.updatedAt === 'string' ? row.updatedAt.slice(0, 40) : '' })
          }
          if (!data.nextCursor || typeof data.nextCursor !== 'string' || data.nextCursor.length > 2048 || data.nextCursor === cursor) break
          cursor = data.nextCursor
        }
      } catch { failed++ }
    }))
    while (this.listed.size > 1000) this.listed.delete(this.listed.keys().next().value!)
    return { sessions, failed }
  }

  select(key: string, threadId: string, workspace: string, harnessId: string): boolean {
    const selection = this.listed.get(key)
    const peer = selection?.connection.deref()
    for (const [id, row] of this.pending) if (row.expires <= Date.now()) this.pending.delete(id)
    if (!selection || !peer || peer.closed || selection.expires <= Date.now() || selection.harnessId !== harnessId ||
        selection.workspace !== workspace || this.owned(selection, peer, selection.sessionId) ||
        this.reserved(selection.scope) || this.pending.has(threadId) || this.pending.size >= 100) return false
    this.listed.delete(key)
    this.pending.set(threadId, { ...selection, expires: Date.now() + 3_600_000 })
    return true
  }

  /** Resolve inside the existing turn lease, after account, workspace and route resolution. */
  apply(conn: AcpConnection, preparation: DelegatedSessionPreparation, empty: boolean): boolean {
    const selected = this.pending.get(preparation.threadId)
    if (!selected) return false
    const original = selected.connection.deref()
    const route = preparation.route
    if (!empty || preparation.resumed || preparation.rebaseReason !== 'new' || !original || selected.expires <= Date.now() ||
        original.identity !== conn.identity || conn.closed || this.owned(selected, conn, selected.sessionId) ||
        selected.harnessId !== route.providerId || selected.workspace !== route.workspace ||
        route.additionalWorkspaceRoots?.length || !conn.initResult?.agentCapabilities?.loadSession) {
      this.pending.delete(preparation.threadId)
      throw new AcpError('policy_denied', 'Session selection expired or changed. Select the session again.')
    }
    this.pending.delete(preparation.threadId)
    preparation.nativeSessionId = selected.sessionId
    preparation.resumed = true
    delete preparation.rebaseReason
    return true
  }
}
