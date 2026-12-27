import { factGroup } from '../../memory/memory-fact-identity.js'
import { memoryConcepts, queryConcepts } from '../../memory/memory-concepts.js'
import { agentMemoryScopeSql, type AgentMemoryScope } from '../../memory/agent-memory-scope.js'
import type { Database as BetterSqliteDatabase } from 'better-sqlite3'
import type { MemoryCapabilityConfig } from '../../contracts/capabilities.js'
import { MemoryRecord, type MemoryRecord as MemoryRecordValue } from '../../contracts/memory.js'
import type { MemoryListFilter } from '../../memory/memory-store.js'
import type { MemoryRetrieveRequest } from '../../memory/memory-retrieval.js'
import { memoryTypeHints, normalizeMemoryScopePath, type RankedMemory } from '../../memory/memory-ranking.js'
import {
  ftsQueryFromTokens,
  lexicalTokenCoverage,
  memoryRecordSearchTokens,
  type MemorySearchTokenResult
} from '../../memory/memory-search-tokens.js'

type MemoryRow = {
  id: string
  canonical_hash: string
  updated_at: string
  search_tokens: string
  record_json: string
  fact_group: string | null
}

export type IndexedMemoryCandidates = {
  records: MemoryRecordValue[]
  lexicalScores: Map<string, number>
  channels: Map<string, RankedMemory['channel']>
  filtered: { scope: number; lifecycle: number }
}

// Lexical order is chronological only at one precision. Use the same millisecond
// clock as memoryLifecycleState without changing JSON or its canonical hash.
function indexTime(value: string | undefined) {
  return value === undefined ? null : new Date(value).toISOString()
}

export class HybridMemoryIndex {
  constructor(private readonly db: BetterSqliteDatabase) {}

  integrityCheck(): void {
    const row = this.db.prepare('PRAGMA quick_check').get() as { quick_check?: string } | undefined
    if (row?.quick_check !== 'ok') throw new Error('SQLite memory index integrity check failed')
    this.db.exec('CREATE VIRTUAL TABLE IF NOT EXISTS memory_fts_probe USING fts5(body); DROP TABLE memory_fts_probe;')
  }

  upsert(record: MemoryRecordValue, canonicalHash: string): void {
    const search = memoryRecordSearchTokens(record)
    const sourceSummaries = record.sources.map((source) => ({
      id: source.id,
      kind: source.kind,
      locator: source.locator?.slice(0, 256),
      trust: source.trust
    }))
    const lifecycle = staticLifecycle(record)
    this.db.transaction(() => {
      this.db.prepare(`
        INSERT INTO memory_records (
          id, scope, workspace, project, lifecycle, type, authority, confidence, importance,
          observed_at, valid_from, valid_to, expires_at, updated_at, canonical_hash,
          search_tokens, source_summaries_json, record_json, fact_group
        ) VALUES (
          @id, @scope, @workspace, @project, @lifecycle, @type, @authority, @confidence, @importance,
          @observedAt, @validFrom, @validTo, @expiresAt, @updatedAt, @canonicalHash,
          @searchTokens, @sourceSummariesJson, @recordJson, @factGroup
        ) ON CONFLICT(id) DO UPDATE SET
          scope=excluded.scope, workspace=excluded.workspace, project=excluded.project,
          lifecycle=excluded.lifecycle, type=excluded.type, authority=excluded.authority, confidence=excluded.confidence,
          importance=excluded.importance, observed_at=excluded.observed_at,
          valid_from=excluded.valid_from, valid_to=excluded.valid_to, expires_at=excluded.expires_at,
          updated_at=excluded.updated_at, canonical_hash=excluded.canonical_hash,
          search_tokens=excluded.search_tokens, source_summaries_json=excluded.source_summaries_json,
          record_json=excluded.record_json, fact_group=excluded.fact_group
      `).run({
        id: record.id,
        scope: record.scope,
        workspace: record.workspace ?? null,
        project: record.project ?? null,
        lifecycle,
        type: record.type,
        authority: record.authority,
        confidence: record.confidence,
        importance: record.importance,
        observedAt: record.observedAt,
        validFrom: indexTime(record.validFrom),
        validTo: indexTime(record.validTo),
        expiresAt: indexTime(record.expiresAt),
        updatedAt: record.updatedAt,
        canonicalHash,
        searchTokens: search.tokens.join(' '),
        sourceSummariesJson: JSON.stringify(sourceSummaries),
        recordJson: JSON.stringify(record),
        factGroup: lifecycle === 'active' ? factGroup(record) ?? null : null
      })
      this.db.prepare('DELETE FROM memory_fts WHERE memory_id = ?').run(record.id)
      if (lifecycle === 'active') {
        this.db.prepare('INSERT INTO memory_fts(memory_id, search_tokens) VALUES (?, ?)')
          .run(record.id, [...search.tokens, ...memoryConcepts(record.content)].join(' '))
      }
      this.db.prepare('DELETE FROM memory_sources WHERE memory_id = ?').run(record.id)
      const insertSource = this.db.prepare(`
        INSERT INTO memory_sources(memory_id, source_id, kind, locator, trust)
        VALUES (?, ?, ?, ?, ?)
      `)
      for (const source of sourceSummaries) {
        insertSource.run(record.id, source.id, source.kind, source.locator ?? null, source.trust)
      }
    })()
  }

  remove(id: string): void {
    this.db.transaction(() => {
      this.db.prepare('DELETE FROM memory_fts WHERE memory_id = ?').run(id)
      this.db.prepare('DELETE FROM memory_records WHERE id = ?').run(id)
    })()
  }

  list(filter: MemoryListFilter = {}): MemoryRecordValue[] {
    const where: string[] = []
    const params: Record<string, unknown> = {}
    if (!filter.includeDeleted) where.push("lifecycle != 'deleted'")
    if (!filter.all) addScopeWhere(where, params, filter, filter.scopes ?? ['user', 'workspace', 'project'])
    else {
      agentMemoryScopeSql(where, params, filter)
      if (filter.scopes) {
        where.push('scope IN (SELECT value FROM json_each(@listScopes))')
        params.listScopes = JSON.stringify(filter.scopes)
      }
    }
    if (filter.authority) { where.push('authority=@filterAuthority'); params.filterAuthority = filter.authority }
    if (filter.type) { where.push('type=@filterType'); params.filterType = filter.type }
    if (filter.before) {
      where.push('(updated_at<@beforeUpdated OR (updated_at=@beforeUpdated AND id>@beforeId))')
      params.beforeUpdated = filter.before.updatedAt; params.beforeId = filter.before.id
    }
    if (filter.limit !== undefined) params.pageLimit = Math.max(1, Math.min(1000, filter.limit))
    const rows = this.db.prepare(`
      SELECT record_json FROM memory_records
      ${where.length ? `WHERE ${where.join(' AND ')}` : ''}
      ORDER BY updated_at DESC, id ASC
      ${filter.limit !== undefined ? 'LIMIT @pageLimit' : ''}
    `).all(params) as Array<{ record_json: string }>
    return rows.map((row) => MemoryRecord.parse(JSON.parse(row.record_json)))
  }

  candidates(
    request: MemoryRetrieveRequest,
    policy: MemoryCapabilityConfig,
    queryTokens: MemorySearchTokenResult,
    nowIso: string,
    shadowTopics?: string[]
  ): IndexedMemoryCandidates {
    const where: string[] = [
      "r.lifecycle = 'active'",
      '(r.valid_from IS NULL OR r.valid_from <= @nowIso)',
      '(r.valid_to IS NULL OR r.valid_to > @nowIso)',
      '(r.expires_at IS NULL OR r.expires_at > @nowIso)'
    ]
    const clock = new Date(nowIso).toISOString()
    const params: Record<string, unknown> = { nowIso: clock }
    addScopeWhere(where, params, request, policy.scopes, 'r')
    if (request.purpose !== 'tool') where.push("r.authority = 'reference'")
    const eligible = where.join(' AND ')
    // Push explicit tool-purpose filters into the candidate query so a narrow
    // authority/scope/type lookup is not crowded out by unrelated rows.
    if (request.filter?.authority) { where.push('r.authority=@filterAuthority'); params.filterAuthority = request.filter.authority }
    if (request.filter?.scope) { where.push('r.scope=@filterScope'); params.filterScope = request.filter.scope }
    if (request.filter?.type) { where.push('r.type=@filterType'); params.filterType = request.filter.type }
    const candidateLimit = Math.max(16, Math.min(256, Math.max(request.limit, policy.maxInjectedRecords) * 16))
    params.candidateLimit = shadowTopics ? 16 : candidateLimit
    const rows = new Map<string, MemoryRow>()
    const lexicalScores = new Map<string, number>()
    const channels = new Map<string, RankedMemory['channel']>()
    // Separate limits: common topic labels must not evict strong exact matches.
    for (const tokens of shadowTopics ? [shadowTopics] : [queryTokens.tokens, queryConcepts(request.query)]) {
      const ftsQuery = ftsQueryFromTokens(tokens)
      if (!ftsQuery) continue
      params.ftsQuery = ftsQuery
      const ftsRows = this.db.prepare(`
        SELECT r.id, r.canonical_hash, r.updated_at, r.search_tokens, r.record_json, r.fact_group,
               bm25(memory_fts) AS rank
        FROM memory_fts
        JOIN memory_records r ON r.id = memory_fts.memory_id
        WHERE ${where.join(' AND ')} AND memory_fts MATCH @ftsQuery
        ORDER BY rank ASC, r.updated_at DESC, r.id ASC
        LIMIT @candidateLimit
      `).all(params) as MemoryRow[]
      for (const row of ftsRows) {
        rows.set(row.id, row)
        const coverage = lexicalTokenCoverage(queryTokens.tokens, row.search_tokens.split(' '))
        // Coverage is the bounded foundation score shared with filesystem fallback.
        // BM25 still determines the FTS candidate order, but must not inflate the
        // relevance value used by the shared abstention gate.
        lexicalScores.set(row.id, coverage)
        channels.set(row.id, 'fts5')
      }
    }
    const typeHints = shadowTopics ? [] : memoryTypeHints(request.query)
    if (typeHints.length > 0) {
      const typeParams = { ...params }
      const placeholders = typeHints.map((type, index) => {
        typeParams[`type${index}`] = type
        return `@type${index}`
      })
      const typeRows = this.db.prepare(`
        SELECT r.id, r.canonical_hash, r.updated_at, r.search_tokens, r.record_json, r.fact_group
        FROM memory_records r
        WHERE ${where.join(' AND ')} AND r.type IN (${placeholders.join(', ')})
        ORDER BY r.updated_at DESC, r.id ASC
        LIMIT @candidateLimit
      `).all(typeParams) as MemoryRow[]
      for (const row of typeRows) {
        if (!rows.has(row.id)) rows.set(row.id, row)
        channels.set(row.id, channels.get(row.id) ?? 'type-affinity')
      }
    }
    if (request.purpose !== 'tool') {
      // A different value can be absent from both top-K lists. Pull in active,
      // authorized peers for the conflict check, including different record types.
      const groups = [...new Set([...rows.values()].map(row => row.fact_group).filter(Boolean))]
      if (groups.length) {
        const peers = this.db.prepare(`
          SELECT r.id, r.record_json, r.fact_group FROM memory_records r
          WHERE ${eligible} AND r.fact_group IN (SELECT value FROM json_each(@groups))
        `).all({ ...params, groups: JSON.stringify(groups) }) as MemoryRow[]
        for (const row of peers) if (!rows.has(row.id)) rows.set(row.id, row)
      }
    }
    return {
      records: [...rows.values()].map((row) => MemoryRecord.parse(JSON.parse(row.record_json))),
      lexicalScores,
      channels,
      filtered: shadowTopics ? { scope: 0, lifecycle: 0 } : this.filteredCounts(request, policy, clock)
    }
  }

  indexedRows(): Array<{ id: string; canonicalHash: string; updatedAt: string }> {
    const rows = this.db.prepare('SELECT id, canonical_hash, updated_at FROM memory_records').all() as MemoryRow[]
    return rows.map((row) => ({ id: row.id, canonicalHash: row.canonical_hash, updatedAt: row.updated_at }))
  }

  count(): number {
    return (this.db.prepare('SELECT COUNT(*) AS count FROM memory_records').get() as { count: number }).count
  }

  noteBackfillState(state: { running: boolean; scanned: number; remaining: number }): void {
    this.db.prepare(`
      INSERT INTO memory_reconciliation(key, value) VALUES('backfill_state', ?)
      ON CONFLICT(key) DO UPDATE SET value=excluded.value
    `).run(JSON.stringify(state))
  }

  private filteredCounts(
    request: MemoryRetrieveRequest,
    policy: MemoryCapabilityConfig,
    nowIso: string
  ) {
    const allActive = (this.db.prepare("SELECT COUNT(*) AS count FROM memory_records WHERE lifecycle = 'active'")
      .get() as { count: number }).count
    const scopeWhere: string[] = []
    const params: Record<string, unknown> = {}
    addScopeWhere(scopeWhere, params, request, policy.scopes)
    const authorizedStaticActive = (this.db.prepare(`
      SELECT COUNT(*) AS count FROM memory_records
      WHERE lifecycle = 'active' AND ${scopeWhere.join(' AND ')}
    `).get(params) as { count: number }).count
    const activeParams = { ...params, nowIso }
    const authorizedActive = (this.db.prepare(`
      SELECT COUNT(*) AS count FROM memory_records
      WHERE lifecycle = 'active' AND ${scopeWhere.join(' AND ')}
        AND (valid_from IS NULL OR valid_from <= @nowIso)
        AND (valid_to IS NULL OR valid_to > @nowIso)
        AND (expires_at IS NULL OR expires_at > @nowIso)
    `).get(activeParams) as { count: number }).count
    const authorizedAll = (this.db.prepare(`
      SELECT COUNT(*) AS count FROM memory_records WHERE ${scopeWhere.join(' AND ')}
    `).get(params) as { count: number }).count
    return {
      scope: Math.max(0, allActive - authorizedActive),
      lifecycle: Math.max(0, authorizedAll - authorizedStaticActive) +
        Math.max(0, authorizedStaticActive - authorizedActive)
    }
  }
}

function addScopeWhere(
  where: string[],
  params: Record<string, unknown>,
  access: AgentMemoryScope,
  allowedScopes: readonly string[],
  alias = ''
): void {
  const prefix = alias ? `${alias}.` : ''
  agentMemoryScopeSql(where, params, access, prefix)
  const clauses: string[] = []
  if (allowedScopes.includes('user')) clauses.push(`${prefix}scope = 'user'`)
  const workspace = normalizeMemoryScopePath(access.workspace)
  if (workspace && allowedScopes.includes('workspace')) {
    clauses.push(`(${prefix}scope = 'workspace' AND ${prefix}workspace = @scopeWorkspace)`)
    params.scopeWorkspace = workspace
  }
  const project = normalizeMemoryScopePath(access.project ?? access.workspace)
  if (project && allowedScopes.includes('project')) {
    const identityField = `json_extract(${prefix}record_json, '$.projectIdentity')`
    const projectIdentity = normalizeMemoryScopePath(access.projectIdentity)
    clauses.push(`(${prefix}scope = 'project' AND (
      (${identityField} IS NULL AND ${prefix}project = @scopeProject)
      ${projectIdentity ? `OR ${identityField} = @scopeProjectIdentity` : ''}
    ))`)
    if (projectIdentity) params.scopeProjectIdentity = projectIdentity
    params.scopeProject = project
  }
  where.push(clauses.length ? `(${clauses.join(' OR ')})` : '0 = 1')
}

function staticLifecycle(record: MemoryRecordValue): string {
  if (record.deletedAt) return 'deleted'
  if (record.disabledAt || record.timelineUnresolved) return 'disabled'
  if (record.supersededAt) return 'superseded'
  return 'active'
}
