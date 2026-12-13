import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import Database from 'better-sqlite3'
import { afterEach, describe, expect, it } from 'vitest'
import { emptyUsageSnapshot } from '../contracts/usage.js'
import { usageQueryUtcRange } from '../services/usage-service-query.js'
import { runUsageAggregateQuery } from './usage-query-runner.js'

const roots: string[] = []

afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })))
})

async function openUsageIndex() {
  const root = await mkdtemp(join(tmpdir(), 'kun-usage-worker-large-'))
  roots.push(root)
  const sqlitePath = join(root, 'index.sqlite3')
  const db = new Database(sqlitePath)
  db.exec(`
    CREATE TABLE threads (id TEXT PRIMARY KEY, status TEXT NOT NULL, workspace TEXT, relation TEXT DEFAULT 'primary');
    CREATE TABLE usage_events (
      thread_id TEXT NOT NULL,
      seq INTEGER NOT NULL,
      timestamp TEXT NOT NULL,
      turn_id TEXT,
      model TEXT,
      provider_id TEXT,
      source TEXT,
      harness_id TEXT,
      usage_json TEXT NOT NULL,
      PRIMARY KEY(thread_id, seq)
    );
    CREATE INDEX usage_events_timestamp_idx ON usage_events(timestamp);
    CREATE INDEX usage_events_thread_timestamp_seq_idx
      ON usage_events(thread_id, timestamp DESC, seq DESC);
  `)
  return { db, sqlitePath }
}

describe('usage aggregate query runner', () => {
  it('returns the compact public DTO from cumulative usage rows', async () => {
    const root = await mkdtemp(join(tmpdir(), 'kun-usage-worker-'))
    roots.push(root)
    const sqlitePath = join(root, 'index.sqlite3')
    const db = new Database(sqlitePath)
    db.exec(`
      CREATE TABLE usage_events (
        thread_id TEXT NOT NULL,
        seq INTEGER NOT NULL,
        timestamp TEXT NOT NULL,
        turn_id TEXT,
        model TEXT,
        provider_id TEXT,
        source TEXT,
        harness_id TEXT,
        usage_json TEXT NOT NULL,
        PRIMARY KEY(thread_id, seq)
      )
    `)
    const insert = db.prepare(`
      INSERT INTO usage_events
        (thread_id, seq, timestamp, turn_id, model, provider_id, usage_json)
      VALUES (?, ?, ?, ?, ?, ?, ?)
    `)
    insert.run('thread-1', 1, '2026-08-01T01:00:00.000Z', 'turn-1', 'model-a', 'provider-a',
      JSON.stringify({ ...emptyUsageSnapshot(), promptTokens: 10, totalTokens: 10, turns: 1 }))
    insert.run('thread-1', 2, '2026-08-01T02:00:00.000Z', 'turn-2', 'model-a', 'provider-a',
      JSON.stringify({ ...emptyUsageSnapshot(), promptTokens: 30, totalTokens: 30, turns: 2 }))
    db.close()

    const result = runUsageAggregateQuery({
      sqlitePath,
      query: { groupBy: 'thread', threadId: 'thread-1' },
      liveRecords: [{
        threadId: 'thread-1',
        turnId: 'turn-2',
        model: 'model-a',
        providerId: 'provider-a',
        completedAt: '2026-08-01T02:00:01.000Z',
        usage: {
          ...emptyUsageSnapshot(),
          promptTokens: 35,
          totalTokens: 35,
          turns: 2
        },
        cumulative: true
      }]
    })

    expect(result).toMatchObject({
      group_by: 'thread',
      buckets: [{ thread_id: 'thread-1', input_tokens: 35, total_tokens: 35 }],
      totals: { input_tokens: 35, total_tokens: 35, turns: 2 }
    })
    expect(JSON.stringify(result)).not.toContain('usage_json')
  })

  it('counts only visible in-range deltas, including live threads with no indexed hits', async () => {
    const { db, sqlitePath } = await openUsageIndex()
    const thread = db.prepare('INSERT INTO threads (id, status, workspace, relation) VALUES (?, ?, ?, ?)')
    const insert = db.prepare('INSERT INTO usage_events (thread_id, seq, timestamp, model, usage_json) VALUES (?, ?, ?, ?, ?)')
    const usage = (n: number) => ({ ...emptyUsageSnapshot(), promptTokens: n, totalTokens: n, turns: 1 })
    const day = { groupBy: 'day' as const, from: '2026-03-08', to: '2026-03-08', timezone: 'America/New_York' }
    const range = usageQueryUtcRange(day)
    const before = '2026-03-08T04:59:59.999Z'
    const inside = '2026-03-09T03:59:59.999Z'
    thread.run('indexed', 'active', '/one', 'primary')
    thread.run('live', 'active', '/two', 'fork')
    thread.run('child', 'active', '/two', 'side')
    thread.run('deleted', 'deleted', '/one', 'primary')
    insert.run('indexed', 1, before, 'a', JSON.stringify(usage(100)))
    insert.run('indexed', 2, range.fromInclusive, 'a', JSON.stringify(usage(160)))
    insert.run('live', 1, before, 'a', JSON.stringify(usage(40)))
    insert.run('live', 2, before, 'a', JSON.stringify(usage(50)))
    insert.run('child', 1, inside, 'b', JSON.stringify(usage(20)))
    insert.run('deleted', 1, inside, 'a', JSON.stringify(usage(700)))
    db.close()

    const overlay = (threadId: string, tokens: number, completedAt = inside) => ({
      threadId, model: 'a', workspace: '/two', completedAt, usage: usage(tokens), cumulative: true
    })
    const liveRecords = [
      overlay('indexed', 160), overlay('live', 65), overlay('deleted', 900),
      overlay('missing', 800), overlay('live', 90, range.toExclusive), overlay('live', 95, before)
    ]
    const daily = runUsageAggregateQuery({ sqlitePath, liveRecords, query: { ...day, ...range } })
    expect(daily).toMatchObject({ buckets: [{ date: day.from, total_tokens: 95, thread_count: 3 }] })
    const models = runUsageAggregateQuery({
      sqlitePath, liveRecords, query: { ...day, ...range, groupBy: 'model', scope: 'primary' }
    })
    expect(models).toMatchObject({
      totals: { total_tokens: 75, thread_count: 2 },
      buckets: [{ model: 'a', total_tokens: 75 }],
      projects: [{ workspace: '/one', total_tokens: 60 }, { workspace: '/two', total_tokens: 15 }]
    })
  })

  it('partitions visible tasks and subagents without losing model usage', async () => {
    const { db, sqlitePath } = await openUsageIndex()
    const thread = db.prepare('INSERT INTO threads (id, status, relation) VALUES (?, ?, ?)')
    const insert = db.prepare('INSERT INTO usage_events (thread_id, seq, timestamp, model, usage_json) VALUES (?, ?, ?, ?, ?)')
    const day = { groupBy: 'model' as const, from: '2026-12-12', to: '2026-12-12', timezone: 'UTC' }
    for (const [model, relation, tokens] of [['main', 'task', 70], ['step-5', 'side', 10], ['deepseek-flash', 'side', 20]] as const) {
      thread.run(model, 'active', relation)
      insert.run(model, 1, '2026-12-12T10:00:00.000Z', model, JSON.stringify({
        ...emptyUsageSnapshot(), promptTokens: tokens, totalTokens: tokens, turns: 1
      }))
    }
    db.close()
    const query = (scope: 'all' | 'primary' | 'side') => runUsageAggregateQuery({
      sqlitePath, liveRecords: [], query: { ...day, ...usageQueryUtcRange({ ...day, scope }), scope }
    })
    expect(query('primary')).toMatchObject({ totals: { total_tokens: 70 } })
    expect(query('side')).toMatchObject({ totals: { total_tokens: 30 }, buckets: [
      { model: 'deepseek-flash', total_tokens: 20 }, { model: 'step-5', total_tokens: 10 }
    ] })
    expect(query('all')).toMatchObject({ totals: { total_tokens: 100, thread_count: 3 } })
  })

  it('aggregates 2100 indexed threads within the worker budget', async () => {
    const { db, sqlitePath } = await openUsageIndex()
    const insertThread = db.prepare('INSERT INTO threads (id, status, workspace) VALUES (?, ?, ?)')
    const insertUsage = db.prepare(`
      INSERT INTO usage_events
        (thread_id, seq, timestamp, turn_id, model, provider_id, usage_json)
      VALUES (?, ?, ?, ?, ?, ?, ?)
    `)
    db.transaction(() => {
      for (let index = 0; index < 2_100; index += 1) {
        const threadId = `thread-${index}`
        insertThread.run(threadId, index === 0 ? 'deleted' : 'active', `/fixtures/project-${index % 2}`)
        insertUsage.run(
          threadId, 1, '2026-07-31T23:00:00.000Z', `turn-${index}-1`, 'model-a', 'provider-a',
          JSON.stringify({ ...emptyUsageSnapshot(), promptTokens: 10, totalTokens: 10, turns: 1 })
        )
        insertUsage.run(
          threadId, 2, '2026-08-01T01:00:00.000Z', `turn-${index}-2`, 'model-a', 'provider-a',
          JSON.stringify({ ...emptyUsageSnapshot(), promptTokens: 30, totalTokens: 30, turns: 2 })
        )
      }
    })()
    db.close()

    const range = {
      from: '2026-08-01',
      to: '2026-08-01',
      timezone: 'UTC',
      fromInclusive: '2026-08-01T00:00:00.000Z',
      toExclusive: '2026-08-02T00:00:00.000Z'
    }
    const startedAt = performance.now()
    const daily = runUsageAggregateQuery({
      sqlitePath,
      query: { groupBy: 'day', ...range }
    })
    const model = runUsageAggregateQuery({
      sqlitePath,
      query: { groupBy: 'model', ...range, scope: 'all' }
    })
    const elapsedMs = performance.now() - startedAt

    expect(daily).toMatchObject({
      group_by: 'day',
      buckets: [{ date: '2026-08-01', input_tokens: 41_980, thread_count: 2_099 }],
      totals: { input_tokens: 41_980, turns: 2_099, thread_count: 2_099 }
    })
    expect(model).toMatchObject({
      group_by: 'model',
      projects: [
        { workspace: '/fixtures/project-1', total_tokens: 21_000, thread_count: 1_050 },
        { workspace: '/fixtures/project-0', total_tokens: 20_980, thread_count: 1_049 }
      ],
      buckets: [{ model: 'model-a', input_tokens: 41_980, thread_count: 2_099 }],
      totals: { input_tokens: 41_980, turns: 2_099, thread_count: 2_099 }
    })
    expect(elapsedMs).toBeLessThan(5_000)
  })

  it.runIf(process.env.KUN_BENCH === '1')('measures sparse and full usage windows', { timeout: 90_000 }, async () => {
    const { db, sqlitePath } = await openUsageIndex()
    const thread = db.prepare('INSERT INTO threads (id, status, workspace, relation) VALUES (?, ?, ?, ?)')
    const event = db.prepare(`INSERT INTO usage_events
      (thread_id, seq, timestamp, turn_id, model, provider_id, usage_json) VALUES (?, ?, ?, ?, ?, ?, ?)`)
    const end = Date.parse('2026-08-01T09:00:00Z')
    const snapshots = Array.from({ length: 101 }, (_, index) => {
      const n = index + 1
      return JSON.stringify({ ...emptyUsageSnapshot(), promptTokens: n * 80, completionTokens: n * 20,
        totalTokens: n * 100, cacheHitTokens: n * 40, cacheMissTokens: n * 40, turns: n,
        billingKind: 'subscription', actualModelId: 'gpt-5.4', cacheHitRate: 0.5 })
    })
    db.transaction(() => {
      for (let i = 0; i < 6_000; i++) {
        const id = `thread-${i}`
        thread.run(id, 'active', `/project/${i % 20}`, i % 5 ? 'primary' : 'side')
        for (let j = 0; j <= (i < 600 ? 100 : 0); j++) {
          const timestamp = new Date(end - (100 - j) * 86_400_000).toISOString()
          event.run(id, j + 1, timestamp, `turn-${j}`, 'gpt-5.4', 'codex', snapshots[j])
        }
      }
    })()
    db.close()
    for (const [kind, days] of [['day', 90], ['model', 7], ['day', 7], ['day', 365], ['model', 365]] as const) {
      const from = new Date(end - (days - 1) * 86_400_000).toISOString().slice(0, 10)
      const base = { from, to: '2026-08-01', timezone: 'Asia/Shanghai' }
      const query = kind === 'day' ? { ...base, groupBy: kind } : { ...base, groupBy: kind, scope: 'primary' as const }
      const times: number[] = []
      for (let i = 0; i < 3; i++) {
        const start = performance.now()
        const result = runUsageAggregateQuery({ sqlitePath, query: { ...query, ...usageQueryUtcRange(query) } })
        times.push(Math.round(performance.now() - start))
        const calls = days > 100 ? 66_000 : 600 * days
        expect(result).toMatchObject({ totals: { total_tokens: calls * (kind === 'day' ? 100 : 80) } })
      }
      console.log(`[usage-bench] ${kind}/${days}d ms=${times.join(',')} median=${times.sort((a, b) => a - b)[1]}`)
    }
  })
})
