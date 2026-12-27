import { stat } from 'node:fs/promises'
import type { CodexSessionSummary, HistorySourceProvider, OpenCodeSource } from '../contracts/history-reference.js'
import { hydrateHistory, pageFromIndex, referenceFromIndex, type PageHydrator } from './codex-history.js'
import type { CodexIndex } from './codex-index.js'
import { indexBytes } from './codex-index-cache.js'
import { HistorySourceError, object } from './codex-jsonl.js'
import { historySourceAdapter } from './history-source-adapter.js'
import { indexOpenCodeSnapshot, stampOpenCodeTurns } from './opencode-history.js'
import { sqlitePreviewHydrator, sqlitePreviewIndex, type SqlitePreview } from './opencode-preview.js'
import { projectOpenCodeRecord } from './opencode-projection.js'
import { digest, readOpenCodeSnapshot, resolveOpenCodeSource } from './opencode-source.js'
import { databaseVersion, fileVersion } from './recent-history-cache.js'

export type PreviewInput = {
  path: string; sourceKind?: OpenCodeSource['kind']; sessionId?: string; cursor?: string; limit?: number
  previewId?: string; cutoffStart?: number
}
const CUTOFF_LIMIT = 40
type Cached = { key: string; index: CodexIndex; sqlite?: SqlitePreview }

/** A single replaceable, metadata-only slot per runtime. No browser or model receives its contents. */
export class HistoryPreviewReader {
  private cached?: Cached

  async read(input: PreviewInput, provider: HistorySourceProvider, signal?: AbortSignal) {
    signal?.throwIfAborted()
    const { path } = input
    const source = provider === 'opencode' ? await resolveOpenCodeSource(path, input.sessionId, input.sourceKind) : undefined
    const version = () => source?.kind === 'sqlite' ? databaseVersion(path) : fileVersion(path)
    const identity = async () => JSON.stringify([provider, path, source?.sessionId, source?.kind, await version()])
    const key = await identity()
    if (this.cached?.key !== key) this.cached = undefined
    signal?.throwIfAborted()
    let index: CodexIndex, archived: boolean, reference: { id: string }, hydrate: PageHydrator
    let sqlite: SqlitePreview | undefined
    let updatedAt: string | undefined
    if (source?.kind === 'sqlite') {
      sqlite = this.cached?.sqlite ?? sqlitePreviewIndex(source)
      index = sqlite.index
      archived = sqlite.archived
      // The file/WAL version invalidates the cache, not other sessions' cursors.
      reference = { id: `preview_${sqlite.version}` }
      hydrate = sqlitePreviewHydrator(source, sqlite.locations)
    } else if (source) {
      // Manual legacy/export browsing: reuse this single validated snapshot for projection.
      // Neither the full records nor the temporary reference are retained between requests.
      const snapshot = await readOpenCodeSnapshot(source)
      const parsed = indexOpenCodeSnapshot(snapshot)
      index = parsed
      archived = Boolean(object(snapshot.info.time).archived)
      reference = { id: `preview_${stampOpenCodeTurns(snapshot, parsed)}` }
      hydrate = async (selected, transform) => new Map(selected.map(pointer => {
        const item = projectOpenCodeRecord(parsed.records[pointer.item.offset]!)[pointer.item.blockIndex ?? 0]
        if (!item) throw new HistorySourceError('changed', 'OpenCode history changed during preview.')
        return [pointer.id, transform(item)]
      }))
    } else {
      index = this.cached?.index ?? await historySourceAdapter(provider).index(path, { signal })
      let last = index.turns.length - 1
      if (provider === 'codex') while (last >= 0 && !index.turns[last]!.complete) last--
      const cutoff = index.turns[last]
      if (cutoff && cutoff !== index.turns.at(-1)) index = { ...index, turns: index.turns.slice(0, index.turns.indexOf(cutoff) + 1) }
      if (!cutoff && index.turns.length) index = { ...index, turns: [], warnings: [...index.warnings, 'No completed turn is available for branching.'] }
      archived = provider === 'codex' && /[/\\]archived_sessions[/\\]/.test(path)
      if (provider === 'codex') updatedAt = (await stat(path)).mtime.toISOString()
      const prefix = cutoff && referenceFromIndex(index, cutoff, provider)
      reference = prefix ?? { id: `preview_${digest(key)}` }
      hydrate = async (selected, transform) => prefix ? hydrateHistory(prefix, selected, transform, signal) : new Map()
    }
    signal?.throwIfAborted()
    if (input.previewId && input.previewId !== reference.id) {
      throw new HistorySourceError('changed', 'The preview cursor is stale. Refresh the preview.')
    }
    const optionsOnly = input.cutoffStart !== undefined
    const page = optionsOnly
      ? { turns: [], status: 'available' as const, hasMore: false, warnings: [], itemCount: 0, itemBytes: 0, nextCursor: undefined }
      : await pageFromIndex(reference, index, { threadId: `preview:${index.sessionId}`, cursor: input.cursor, limit: input.limit }, hydrate)
    if (key !== await identity() && (!sqlite || !source || sqlitePreviewIndex(source).version !== sqlite.version)) {
      throw new HistorySourceError('changed', 'History changed during preview. Reopen the session.')
    }
    signal?.throwIfAborted()
    // Do not cache parent chains: the primary file alone cannot attest their freshness.
    if (!this.cached && (sqlite || (!source && index.files.length === 1 && index.files[0]?.path === path)) &&
        indexBytes(index) + (sqlite?.locations.length ?? 0) * 1280 <= 4 * 1024 * 1024) {
      this.cached = structuredClone({ key, index, sqlite })
    }
    const session: CodexSessionSummary = { sessionId: index.sessionId, path: index.path, title: index.title,
      workspace: index.workspace, updatedAt: updatedAt ?? index.updatedAt, archived, ...(source ? { sourceKind: source.kind } : {}) }
    // The timeline and the branch selector page independently. Paging messages
    // never needs to retransmit the selector, including a return to the newest page.
    const cutoffTotal = index.turns.reduce((n, turn) => n + Number(turn.complete), 0)
    const lastStart = Math.max(0, cutoffTotal - CUTOFF_LIMIT)
    const cutoffStart = Math.min(lastStart, input.cutoffStart ?? lastStart)
    const cutoffs = []
    if (optionsOnly || (!input.previewId && !input.cursor)) {
      let position = 0
      for (const turn of index.turns) {
        if (!turn.complete || position++ < cutoffStart) continue
        cutoffs.push({ turnId: turn.id, createdAt: turn.createdAt, workspace: turn.workspace, label: turn.label,
          version: source ? turn.boundary.sha256 : referenceFromIndex(index, turn, provider).id })
        if (cutoffs.length === CUTOFF_LIMIT) break
      }
    }
    return { session, previewId: reference.id, cutoffStart, cutoffTotal, cutoffs, warnings: index.warnings, page }
  }
}
