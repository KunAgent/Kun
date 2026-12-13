import type { Database as BetterSqliteDatabase } from 'better-sqlite3'
import type { SessionLatestUsageSnapshot, SessionUsageQueryOptions, SessionUsageRecord } from '../../ports/session-store.js'
import { iterateUsageRecordsFromRows, latestUsageSnapshotsFromRows, type UsageRow } from './hybrid-thread-support.js'

const USAGE_COLUMNS = 'u.thread_id, u.seq, u.timestamp, u.turn_id, u.model, u.provider_id, u.source, u.harness_id, u.usage_json'

export function iterateIndexedUsageRecords(
  db: BetterSqliteDatabase,
  options: SessionUsageQueryOptions,
  queryOptions: { visibleThreadsOnly?: boolean; scope?: 'all' | 'primary' | 'side'; includeWorkspace?: boolean } = {}
): Iterable<SessionUsageRecord> {
  const threadId = options.threadId?.trim()
  const range = options.fromInclusive && options.toExclusive
    ? { from: options.fromInclusive, to: options.toExclusive }
    : null
  const hasThreads = queryOptions.visibleThreadsOnly === true && Boolean(db.prepare(`
    SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'threads'
  `).get())
  const workspaceColumn = hasThreads && queryOptions.includeWorkspace && db.prepare(
    "SELECT 1 FROM pragma_table_info('threads') WHERE name = 'workspace'"
  ).get() ? 't.workspace' : 'NULL'
  const scopeNeedsRelation = queryOptions.scope === 'primary' || queryOptions.scope === 'side'
  const relationColumn = hasThreads && scopeNeedsRelation ? 't.relation' : 'NULL'
  const threadClause = threadId ? 'AND u.thread_id = @thread_id' : ''
  const visibilityJoin = hasThreads ? 'JOIN threads t ON t.id = u.thread_id' : ''
  const visibilityClause = hasThreads ? "AND t.status != 'deleted'" : ''
  const scopeClause = hasThreads && scopeNeedsRelation ? relationScopeClause(queryOptions.scope) : ''
  const params = { thread_id: threadId, from: range?.from, to: range?.to }
  // Keep the thread as the outer loop so SQLite can seek its time index,
  // then sort by event sequence within that thread, not across all JSON rows.
  // A predecessor is needed only for threads that actually have hits.
  const rows = range
    ? db.prepare(hasThreads ? `
        SELECT ${USAGE_COLUMNS}, ${relationColumn} AS relation, ${workspaceColumn} AS workspace
        FROM threads t CROSS JOIN usage_events u ON u.rowid IN (
          SELECT h.rowid FROM usage_events h
          WHERE h.thread_id = t.id AND h.timestamp >= @from AND h.timestamp < @to
          UNION ALL
          SELECT (
            SELECT b.rowid FROM usage_events b
            WHERE b.thread_id = t.id AND b.timestamp < @from
            ORDER BY b.timestamp DESC, b.seq DESC LIMIT 1
          )
        )
        WHERE t.status != 'deleted' ${threadId ? 'AND t.id = @thread_id' : ''} ${scopeClause}
          AND EXISTS (
            SELECT 1 FROM usage_events h
            WHERE h.thread_id = t.id AND h.timestamp >= @from AND h.timestamp < @to
          )
        ORDER BY t.id, u.seq
      ` : `
        SELECT ${USAGE_COLUMNS}, NULL AS relation FROM usage_events u
        WHERE u.timestamp >= @from AND u.timestamp < @to ${threadClause}
        UNION ALL
        SELECT ${USAGE_COLUMNS}, NULL AS relation FROM usage_events u
        JOIN (
          SELECT thread_id, MAX(seq) AS seq
          FROM usage_events
          WHERE timestamp < @from ${threadId ? 'AND thread_id = @thread_id' : ''}
          GROUP BY thread_id
        ) baseline ON baseline.thread_id = u.thread_id AND baseline.seq = u.seq
        ORDER BY thread_id ASC, seq ASC
      `).iterate(params) as Iterable<UsageRow>
    : db.prepare(`
        SELECT ${USAGE_COLUMNS}, ${relationColumn} AS relation FROM usage_events u ${visibilityJoin}
        WHERE 1 = 1 ${threadClause} ${visibilityClause} ${scopeClause}
        ORDER BY u.thread_id, u.seq
      `).iterate(params) as Iterable<UsageRow>
  return iterateUsageRecordsFromRows(rows, range)
}

function relationScopeClause(scope?: 'all' | 'primary' | 'side'): string {
  if (!scope || scope === 'all') return ''
  if (scope === 'side') return "AND t.relation = 'side'"
  return "AND (t.relation IS NULL OR t.relation IN ('primary', 'fork', 'task'))"
}

// One indexed seek per live thread, in a single read snapshot. Binding the IDs
// as JSON avoids both variable limits and a different SQL string per batch size.
export function loadLatestIndexedUsageSnapshots(
  db: BetterSqliteDatabase,
  threadIds: readonly string[]
): SessionLatestUsageSnapshot[] {
  if (!threadIds.length) return []
  const rows = db.prepare(`
    SELECT u.thread_id, u.seq, u.usage_json
    FROM json_each(?) ids JOIN usage_events u ON u.rowid = (
      SELECT b.rowid FROM usage_events b
      WHERE b.thread_id = ids.value ORDER BY b.seq DESC LIMIT 1
    )
    ORDER BY u.thread_id
  `).all(JSON.stringify([...new Set(threadIds)])) as Pick<UsageRow, 'thread_id' | 'seq' | 'usage_json'>[]
  return latestUsageSnapshotsFromRows(rows)
}
