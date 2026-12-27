import Database, { type Database as BetterSqliteDatabase } from 'better-sqlite3'
import { dirname } from 'node:path'
import { assertLegacyIndex } from '../shared/native-store-boundary.js'
import {
  SessionUsageAggregateQuerySchema,
  SessionUsageAggregateResponseSchema,
  SessionUsageRecordSchema,
  type SessionUsageAggregateQuery,
  type SessionUsageAggregateResponse
} from '../contracts/usage-query.js'
import { iterateIndexedUsageRecords, loadLatestIndexedUsageSnapshots } from '../adapters/hybrid/hybrid-usage-query.js'
import {
  buildDailyUsageResponse,
  buildModelUsageResponse,
  buildThreadUsageResponse,
  buildTurnUsageResponse
} from '../services/usage-service.js'
import { aggregateCodexProviderLocalCosts } from '../services/provider-local-cost.js'
import type { SessionUsageRecord } from '../ports/session-store.js'
import { emptyUsageSnapshot } from '../contracts/usage.js'
import { diffUsage, hasUsage } from '../domain/usage.js'

export type UsageQueryWorkerInput = {
  sqlitePath: string
  query: SessionUsageAggregateQuery
  liveRecords?: SessionUsageRecord[]
}

export function runUsageAggregateQuery(
  input: UsageQueryWorkerInput
): SessionUsageAggregateResponse {
  const query = SessionUsageAggregateQuerySchema.parse(input.query)
  const liveRecords = SessionUsageRecordSchema.array().parse(input.liveRecords ?? [])
  assertLegacyIndex(dirname(input.sqlitePath), input.sqlitePath)
  const db = new Database(input.sqlitePath, { readonly: true, fileMustExist: true })
  try {
    db.pragma('cache_size = -1024')
    db.pragma('temp_store = FILE')
    db.pragma('mmap_size = 0')
    // Consume the cursor and reconcile the live baseline in the same read
    // snapshot. Only the finished buckets need to outlive this transaction.
    const result = db.transaction(() => {
      const records = queryRecords(db, query, liveRecords)
      switch (query.groupBy) {
        case 'thread': return buildThreadUsageResponse(records)
        case 'day': return buildDailyUsageResponse(records, query)
        case 'model': return buildModelUsageResponse(records, query)
        case 'turn': return buildTurnUsageResponse(records, query)
        case 'provider_local_cost':
          return aggregateCodexProviderLocalCosts({
            profiles: query.profiles,
            records,
            now: new Date(query.now)
          })
      }
    })()
    return SessionUsageAggregateResponseSchema.parse(result)
  } finally {
    db.close()
  }
}

function* queryRecords(
  db: BetterSqliteDatabase,
  query: SessionUsageAggregateQuery,
  liveRecords: SessionUsageRecord[]
): Generator<SessionUsageRecord> {
  const threadId = query.groupBy === 'thread' || query.groupBy === 'turn' ? query.threadId : undefined
  const range = query.groupBy === 'day' || query.groupBy === 'model'
    ? { fromInclusive: query.fromInclusive, toExclusive: query.toExclusive }
    : query.groupBy === 'provider_local_cost'
      ? {
          fromInclusive: new Date(Date.parse(query.now) - 30 * 24 * 60 * 60 * 1_000).toISOString(),
          toExclusive: new Date(Date.parse(query.now) + 1).toISOString()
        }
      : undefined
  yield* iterateIndexedUsageRecords(db, { threadId, ...range }, {
    visibleThreadsOnly: true,
    ...(query.groupBy === 'model' ? { scope: query.scope, includeWorkspace: true } : {})
  })
  if (!liveRecords.length) return

  // Indexed rows are already scoped by SQL. Check visibility only for the
  // in-memory overlay, including live threads without any in-window rows.
  const visible = db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'threads'").get()
    ? db.prepare("SELECT 1 FROM threads WHERE id = ? AND status != 'deleted'")
    : null
  const from = range && Date.parse(range.fromInclusive)
  const to = range && Date.parse(range.toExclusive)
  const records = liveRecords.filter((record) => {
    if (threadId && record.threadId !== threadId) return false
    if (from !== undefined && to !== undefined) {
      const time = Date.parse(record.completedAt)
      if (!(time >= from && time < to)) return false
    }
    return !visible || visible.get(record.threadId)
  })
  const cumulativeIds = records.filter((record) => record.cumulative).map((record) => record.threadId)
  const latest = loadLatestIndexedUsageSnapshots(db, cumulativeIds)
  const latestByThread = new Map(latest.map(({ threadId, usage }) => [threadId, usage]))
  for (const record of records) {
    if (!record.cumulative) {
      yield record
      continue
    }
    const usage = diffUsage(record.usage, latestByThread.get(record.threadId) ?? emptyUsageSnapshot())
    if (!hasUsage(usage)) continue
    const { cumulative: _cumulative, ...differential } = record
    yield { ...differential, usage }
  }
}
