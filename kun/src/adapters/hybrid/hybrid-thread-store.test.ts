import { afterEach, describe, expect, it, vi } from 'vitest'
import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { HybridThreadStore } from './hybrid-thread-store.js'
import { HybridThreadDocumentRepository } from './hybrid-thread-documents.js'
import type { UsageEvent } from '../../contracts/events.js'
import type { UsageSnapshot } from '../../contracts/usage.js'
import type { ThreadRecord } from '../../contracts/threads.js'
import { makeUserItem } from '../../domain/item.js'
import { createThreadRecord } from '../../domain/thread.js'
import { appendTurnItem, createTurnRecord } from '../../domain/turn.js'
import { stripThreadItemBodies } from './hybrid-thread-projection.js'

const roots: string[] = []

afterEach(async () => {
  for (const root of roots.splice(0)) {
    await rm(root, { recursive: true, force: true })
  }
})

async function createStore(): Promise<{ root: string; store: HybridThreadStore }> {
  const root = await mkdtemp(join(tmpdir(), 'kun-hybrid-usage-'))
  roots.push(root)
  return { root, store: new HybridThreadStore({ dataDir: root }) }
}

describe('HybridThreadStore metadata queue', () => {
  it('orders touch behind the entire revision commit, including metadata compaction', async () => {
    const { root, store } = await createStore()
    try {
      await store.waitForBackfill()
      const original = await store.upsert(createThreadRecord({
        id: 'queued', title: 'before', model: 'test', workspace: root
      }))
      const path = join(root, 'threads', original.id, 'metadata.jsonl')
      const internals = store as unknown as { metadataCompactFloor: Map<string, number> }
      internals.metadataCompactFloor.set(original.id, 1)
      const updatedAt = '2026-12-22T12:00:00.000Z'
      const [commit, touched] = await Promise.all([
        store.upsertIfRevision({ ...original, title: 'after' }, original.revision!),
        store.touch(original.id, updatedAt)
      ])
      expect(commit).toMatchObject({ applied: true, revision: 1 })
      expect(touched).toBe(true)
      const lines = (await readFile(path, 'utf8')).trim().split('\n')
      expect(lines).toHaveLength(2)
      expect(JSON.parse(lines[1]!).thread).toMatchObject({ title: 'after', updatedAt, revision: 1 })
      expect(await store.upsertIfRevision(original, 0)).toEqual({ applied: false, revision: 1 })
      expect(await store.list()).toMatchObject([{ title: 'after', updatedAt }])
      expect(await store.touch(original.id, updatedAt)).toBe(true)
      expect((await readFile(path, 'utf8')).trim().split('\n')).toHaveLength(2)
    } finally { await store.shutdown() }
  })

  it('reads one snapshot per upsert and does not resurrect a queued deletion', async () => {
    const { root, store } = await createStore()
    const read = vi.spyOn(HybridThreadDocumentRepository.prototype, 'readMetadata')
    try {
      await store.waitForBackfill()
      const original = await store.upsert(createThreadRecord({
        id: 'deleted', title: 'before', model: 'test', workspace: root
      }))
      expect(read).toHaveBeenCalledTimes(1)
      read.mockClear()
      const [, deleted, touched] = await Promise.all([
        store.upsertIfRevision({ ...original, title: 'after' }, 0),
        store.delete(original.id),
        store.touch(original.id, '2026-12-22T12:00:00.000Z')
      ])
      expect(read).toHaveBeenCalledTimes(2)
      expect([deleted, touched]).toEqual([true, false])
      expect(await store.getMetadata(original.id)).toBeNull()
    } finally {
      read.mockRestore()
      await store.shutdown()
    }
  })
})

function backfillInternals(store: HybridThreadStore): {
  db: {
    prepare(sql: string): {
      get(...args: unknown[]): unknown
      all(...args: unknown[]): unknown[]
    }
  } | null
  backfill: { wait(): Promise<void>; isIndexReady(): boolean } | null
} {
  return store as unknown as {
    db: {
      prepare(sql: string): {
        get(...args: unknown[]): unknown
        all(...args: unknown[]): unknown[]
      }
    } | null
    backfill: { wait(): Promise<void>; isIndexReady(): boolean } | null
  }
}

function usageEvent(seq: number, usage: UsageSnapshot, extra: Partial<UsageEvent> = {}): UsageEvent {
  return {
    kind: 'usage',
    threadId: 'thread-usage-1',
    seq,
    timestamp: `2026-08-08T00:00:${String(seq).padStart(2, '0')}.000Z`,
    turnId: `turn-${seq}`,
    model: 'gpt-5.6-sol',
    usage,
    ...extra
  }
}

describe('HybridThreadStore usage timing persistence', () => {
  it('creates the composite range-baseline usage index', async () => {
    const { store } = await createStore()
    try {
      await store.list({ limit: 1 })
      const db = backfillInternals(store).db
      const indexes = db?.prepare(`PRAGMA index_list('usage_events')`).all() as
        | Array<{ name?: string }>
        | undefined
      expect(indexes?.map((index) => index.name)).toContain(
        'usage_events_thread_timestamp_seq_idx'
      )
    } finally {
      store.close()
    }
  })

  it('keeps cumulative TTFT/TPS averages after the differential fold', async () => {
    const { store } = await createStore()
    try {
      await store.noteEvent(usageEvent(1, {
        promptTokens: 100,
        completionTokens: 20,
        totalTokens: 120,
        cacheHitRate: null,
        turns: 1,
        avgTtftMs: 800,
        avgTokensPerSecond: 30
      }))
      await store.noteEvent(usageEvent(2, {
        promptTokens: 300,
        completionTokens: 80,
        totalTokens: 380,
        cacheHitRate: null,
        turns: 2,
        avgTtftMs: 1_000,
        avgTokensPerSecond: 42.5
      }))

      const records = await store.loadUsageRecords({ threadId: 'thread-usage-1' })
      // Two differential records: token counters are deltas, timing aggregates
      // are the latest snapshot's cumulative values.
      expect(records).toHaveLength(2)
      expect(records[0].usage).toMatchObject({
        promptTokens: 100,
        completionTokens: 20,
        avgTtftMs: 800,
        avgTokensPerSecond: 30
      })
      expect(records[1].usage).toMatchObject({
        promptTokens: 200,
        completionTokens: 60,
        avgTtftMs: 1_000,
        avgTokensPerSecond: 42.5
      })
    } finally {
      store.close()
    }
  })

  it('round-trips gateway source and harness id through the SQLite usage index', async () => {
    const { store } = await createStore()
    try {
      await store.noteEvent(usageEvent(1, {
        promptTokens: 100,
        completionTokens: 10,
        totalTokens: 110,
        cacheHitRate: null,
        turns: 1
      }))
      await store.noteEvent(usageEvent(2, {
        promptTokens: 300,
        completionTokens: 30,
        totalTokens: 330,
        cacheHitRate: null,
        turns: 2
      }, {
        providerId: 'anthropic-sub',
        source: 'harness-gateway',
        harnessId: 'claude-code'
      }))

      const records = await store.loadUsageRecords({ threadId: 'thread-usage-1' })
      expect(records).toHaveLength(2)
      expect(records[0].source).toBeUndefined()
      expect(records[1]).toMatchObject({
        turnId: 'turn-2',
        providerId: 'anthropic-sub',
        source: 'harness-gateway',
        harnessId: 'claude-code',
        usage: { promptTokens: 200, completionTokens: 20 }
      })
    } finally {
      store.close()
    }
  })

  it('keeps turn, cache-write, and current request attribution in differential records', async () => {
    const { store } = await createStore()
    try {
      await store.noteEvent(usageEvent(1, {
        promptTokens: 25_300,
        completionTokens: 700,
        totalTokens: 26_000,
        cacheHitRate: 0,
        cacheWriteTokens: 300,
        actualProviderId: 'codex-work',
        actualModelId: 'gpt-5.6-luna',
        billingKind: 'subscription',
        serviceTier: 'priority',
        turns: 1
      }))
      await store.noteEvent(usageEvent(2, {
        promptTokens: 30_000,
        completionTokens: 1_000,
        totalTokens: 31_000,
        cacheHitRate: 0,
        cacheWriteTokens: 500,
        actualProviderId: 'openai-api',
        actualModelId: 'gpt-5.4-mini',
        billingKind: 'api',
        turns: 2
      }))

      const records = await store.loadUsageRecords({ threadId: 'thread-usage-1' })
      expect(records[0]).toMatchObject({
        turnId: 'turn-1',
        usage: {
          cacheWriteTokens: 300,
          actualProviderId: 'codex-work',
          actualModelId: 'gpt-5.6-luna',
          billingKind: 'subscription',
          serviceTier: 'priority'
        }
      })
      expect(records[1]).toMatchObject({
        turnId: 'turn-2',
        usage: {
          promptTokens: 4_700,
          cacheWriteTokens: 200,
          actualProviderId: 'openai-api',
          actualModelId: 'gpt-5.4-mini',
          billingKind: 'api'
        }
      })
      expect(records[1]?.usage.serviceTier).toBeUndefined()
    } finally {
      store.close()
    }
  })

  it('keeps the pre-range cumulative snapshot as the differential baseline', async () => {
    const { store } = await createStore()
    try {
      await store.noteEvent(usageEvent(1, {
        promptTokens: 100,
        completionTokens: 10,
        totalTokens: 110,
        cacheHitRate: null,
        turns: 1
      }))
      await store.noteEvent(usageEvent(2, {
        promptTokens: 140,
        completionTokens: 15,
        totalTokens: 155,
        cacheHitRate: null,
        turns: 2
      }))

      const records = await store.loadUsageRecords({
        fromInclusive: '2026-08-08T00:00:02.000Z',
        toExclusive: '2026-08-08T00:00:03.000Z'
      })

      expect(records).toHaveLength(1)
      expect(records[0]).toMatchObject({
        turnId: 'turn-2',
        usage: { promptTokens: 40, completionTokens: 5, totalTokens: 45, turns: 1 }
      })
    } finally {
      store.close()
    }
  })

  it('defaults timing aggregates to null when snapshots omit them', async () => {
    const { store } = await createStore()
    try {
      await store.noteEvent(usageEvent(1, {
        promptTokens: 10,
        completionTokens: 5,
        totalTokens: 15,
        cacheHitRate: null,
        turns: 1
      }))

      const records = await store.loadUsageRecords({ threadId: 'thread-usage-1' })
      expect(records).toHaveLength(1)
      expect(records[0].usage.avgTtftMs).toBeUndefined()
      expect(records[0].usage.avgTokensPerSecond).toBeUndefined()
    } finally {
      store.close()
    }
  })
})

describe('HybridThreadStore filesystem surface fallback', () => {
  it('hydrates only legacy Work candidates before classifying summaries', async () => {
    const { root, store } = await createStore()
    const legacy = legacyWorkThread('thread_legacy_work', 'Write Assistant')
    const code = legacyWorkThread('thread_code', 'Repository notes')
    await Promise.all([writeThreadDocument(root, legacy), writeThreadDocument(root, code)])
    await store.ready()
    // Exercise the JSONL listing path regardless of whether this host has a
    // usable better-sqlite3 native module.
    store.close()
    const fallback = store as unknown as {
      readThreadFromDisk(threadId: string): Promise<ThreadRecord | null>
    }
    const fullRead = vi.spyOn(fallback, 'readThreadFromDisk')

    try {
      const summaries = await store.list({ includeArchived: true })
      expect(summaries).toEqual(expect.arrayContaining([
        expect.objectContaining({ id: legacy.id, agentSurface: 'write' }),
        expect.objectContaining({ id: code.id, agentSurface: 'code' })
      ]))
      expect(fullRead).toHaveBeenCalledTimes(1)
      expect(fullRead).toHaveBeenCalledWith(legacy.id)
      const page = await store.listPage({ workbenchScope: 'work', workspace: '/tmp/workspace', limit: 1 })
      expect(page.threads.map((thread) => thread.id)).toEqual([legacy.id])
      expect(page.hasMore).toBe(false)
    } finally {
      fullRead.mockRestore()
      store.close()
    }
  })

  it('reuses one filesystem scan across cursor pages', async () => {
    const { root, store } = await createStore()
    const records = [
      legacyWorkThread('thread_cache_c', 'Cache C'),
      legacyWorkThread('thread_cache_b', 'Cache B')
    ]
    await Promise.all(records.map((record) => writeThreadDocument(root, record)))
    await store.ready()
    store.close()
    const source = store as unknown as { filesystemThreadIds(): Promise<string[]> }
    const scan = vi.spyOn(source, 'filesystemThreadIds')

    const first = await store.listPage({ includeArchived: true, limit: 1 })
    const second = await store.listPage({
      includeArchived: true,
      limit: 1,
      cursor: first.nextCursor
    })

    expect(first).toMatchObject({ hasMore: true, total: 2 })
    expect(second).toMatchObject({ hasMore: false })
    expect([...first.threads, ...second.threads]).toHaveLength(2)
    expect(scan).toHaveBeenCalledTimes(1)
  })
})

describe('HybridThreadStore SQLite pagination', () => {
  it('uses the index count for filtered pages without scanning JSONL', async () => {
    const { store } = await createStore()
    const records = [
      createThreadRecord({ id: 'thread_alpha', title: 'Alpha', workspace: '/tmp/a', model: 'test-model' }),
      createThreadRecord({ id: 'thread_beta', title: 'Beta', workspace: '/tmp/a', model: 'test-model' }),
      createThreadRecord({ id: 'thread_other', title: 'Alpha other', workspace: '/tmp/b', model: 'test-model' })
    ]
    await Promise.all(records.map((record) => store.upsert(record)))
    const source = store as unknown as { listFromFilesystem(): Promise<unknown[]> }
    const filesystemScan = vi.spyOn(source, 'listFromFilesystem')

    try {
      const first = await store.listPage({
        workspace: '/tmp/a', search: 'a', includeArchived: true, limit: 1
      })
      expect(first).toMatchObject({ total: 2, hasMore: true })
      expect(first.threads).toHaveLength(1)
      expect(first.nextCursor).toEqual(expect.any(String))

      const second = await store.listPage({
        workspace: '/tmp/a', search: 'a', includeArchived: true,
        limit: 1, cursor: first.nextCursor
      })
      expect(second).toMatchObject({ hasMore: false })
      expect(second.threads).toHaveLength(1)
      expect(second).not.toHaveProperty('total')
      expect(filesystemScan).not.toHaveBeenCalled()
    } finally {
      filesystemScan.mockRestore()
      store.close()
    }
  })
})

describe('HybridThreadStore usage backfill scan failures', () => {
  it('leaves the thread eligible for a later backfill when events.jsonl is unreadable', async () => {
    if (process.platform === 'win32' || process.getuid?.() === 0) return
    const root = await mkdtemp(join(tmpdir(), 'kun-hybrid-usage-'))
    roots.push(root)
    const thread = createThreadRecord({
      id: 'thread_unreadable_events',
      title: 'Unreadable events',
      workspace: '/tmp/workspace',
      model: 'test-model'
    })
    await writeThreadDocument(root, thread)
    const eventsPath = join(root, 'threads', thread.id, 'events.jsonl')
    await writeFile(eventsPath, `${JSON.stringify(usageEvent(1, {
      promptTokens: 10,
      completionTokens: 5,
      totalTokens: 15,
      cacheHitRate: null,
      turns: 1
    }))}\n`)
    await chmod(eventsPath, 0o000)

    // Construction starts backfill; seed the unreadable fixture first.
    const store = new HybridThreadStore({ dataDir: root })
    try {
      await store.ready()
      const internals = backfillInternals(store)
      if (!internals.db || !internals.backfill) return
      await internals.backfill.wait()
      const row = internals.db.prepare(
        'SELECT usage_backfilled, event_seq_high_water FROM threads WHERE id = ?'
      ).get(thread.id) as { usage_backfilled: number; event_seq_high_water: number } | undefined
      expect(row?.usage_backfilled ?? 0).toBe(0)
      expect(row?.event_seq_high_water ?? 0).toBe(0)
      expect(await store.loadUsageRecords({ threadId: thread.id })).toHaveLength(0)
    } finally {
      await chmod(eventsPath, 0o600).catch(() => undefined)
      await store.shutdown()
    }
  })
})

function legacyWorkThread(id: string, title: string): ThreadRecord {
  const turnId = `${id}_turn`
  const prompt = '[写作上下文]\n交互约定: 需要更多信息时通常直接用普通文本向用户提问。仅当当前激活的专用工作流明确要求结构化确认（例如 PPT 视觉评审）时，调用该工作流提供的确认工具；其他写作任务不要滥用结构化交互。\n\n润色当前文件'
  const item = makeUserItem({
    id: `${id}_user`,
    threadId: id,
    turnId,
    text: prompt
  })
  return {
    ...createThreadRecord({ id, title, workspace: '/tmp/workspace', model: 'test-model' }),
    turns: [appendTurnItem(createTurnRecord({
      id: turnId, threadId: id, prompt, status: 'completed'
    }), item)]
  }
}

async function writeThreadDocument(root: string, thread: ThreadRecord): Promise<void> {
  const dir = join(root, 'threads', thread.id)
  await mkdir(dir, { recursive: true })
  await Promise.all([
    writeFile(join(dir, 'metadata.jsonl'), `${JSON.stringify({
      kind: 'thread_metadata', version: 1, timestamp: thread.updatedAt,
      thread: stripThreadItemBodies(thread)
    })}\n`),
    writeFile(join(dir, 'messages.jsonl'), thread.turns.flatMap((turn) => turn.items)
      .map((item) => JSON.stringify(item)).join('\n').concat('\n'))
  ])
}

describe('HybridThreadStore index backfill failure fallback', () => {
  it('falls back to the filesystem when startup index backfill fails mid-startup', async () => {
    const { root, store: first } = await createStore()
    const indexed = createThreadRecord({
      id: 'thread_indexed',
      title: 'Indexed',
      workspace: '/tmp/workspace',
      model: 'test-model'
    })
    await first.upsert(indexed)
    await first.shutdown()

    const diskOnly = legacyWorkThread('thread_on_disk_only', 'Disk only')
    await writeThreadDocument(root, diskOnly)

    const store = new HybridThreadStore({ dataDir: root })
    const source = store as unknown as { filesystemThreadIds(): Promise<string[]> }
    const real = source.filesystemThreadIds.bind(source)
    let failNext = true
    const enumeration = vi.spyOn(source, 'filesystemThreadIds').mockImplementation(async () => {
      if (failNext) { failNext = false; throw new Error('simulated enumeration failure') }
      return real()
    })

    try {
      await store.ready()
      const internals = backfillInternals(store)
      expect(internals.db).not.toBeNull()
      expect(internals.backfill?.isIndexReady()).toBe(false)

      const summaries = await store.list({ includeArchived: true })
      expect(summaries.map((summary) => summary.id).sort()).toEqual(
        ['thread_indexed', 'thread_on_disk_only'].sort()
      )

      const page = await store.listPage({ includeArchived: true })
      expect(page.total).toBe(2)
      expect(page.threads.map((summary) => summary.id).sort()).toEqual(
        ['thread_indexed', 'thread_on_disk_only'].sort()
      )
    } finally {
      enumeration.mockRestore()
      store.close()
    }
  })
})

describe('HybridThreadStore cold-index transition', () => {
  async function createColdStore(): Promise<{ root: string; store: HybridThreadStore }> {
    const root = await mkdtemp(join(tmpdir(), 'kun-hybrid-cold-'))
    roots.push(root)
    return { root, store: new HybridThreadStore({ dataDir: root }) }
  }

  it('serves the first page from the transition merge without waiting for backfill', async () => {
    const { root, store } = await createColdStore()
    const records = [
      legacyWorkThread('thread_cold_a', 'Cold A'),
      legacyWorkThread('thread_cold_b', 'Cold B'),
      legacyWorkThread('thread_cold_c', 'Cold C')
    ]
    await Promise.all(records.map((record) => writeThreadDocument(root, record)))

    try {
      const first = await store.listPage({ includeArchived: true, limit: 2 })
      expect(first).toMatchObject({ hasMore: true, total: 3 })
      expect(first.threads).toHaveLength(2)

      const collected = [...first.threads.map((thread) => thread.id)]
      let cursor = first.nextCursor
      while (cursor) {
        const next = await store.listPage({ includeArchived: true, limit: 2, cursor })
        collected.push(...next.threads.map((thread) => thread.id))
        cursor = next.hasMore ? next.nextCursor : undefined
      }
      expect(collected).toHaveLength(3)
      expect(new Set(collected)).toEqual(new Set(['thread_cold_a', 'thread_cold_b', 'thread_cold_c']))

      await store.waitForBackfill()
      const ready = await store.listPage({ includeArchived: true })
      expect(ready.total).toBe(3)
    } finally {
      store.close()
    }
  })

  it('shows threads created through live upsert during a cold index', async () => {
    const { root, store } = await createColdStore()
    await writeThreadDocument(root, legacyWorkThread('thread_on_disk', 'On disk'))

    try {
      await store.upsert(createThreadRecord({
        id: 'thread_live',
        title: 'Live',
        workspace: '/tmp/workspace',
        model: 'test-model'
      }))
      const page = await store.listPage({ includeArchived: true })
      expect(page.threads.map((thread) => thread.id).sort()).toEqual(
        ['thread_live', 'thread_on_disk'].sort()
      )
    } finally {
      store.close()
    }
  })
})

describe('HybridThreadStore event high-water buffering', () => {
  it('merges buffered marks into reads and commits them on close', async () => {
    const { root, store } = await createStore()
    const threadId = 'thread-high-water'
    try {
      await store.upsert(createThreadRecord({
        id: threadId,
        title: 'High water',
        workspace: '/tmp/workspace',
        model: 'test-model'
      }))
      await store.noteEventSeq(threadId, 7)
      await store.noteEventSeq(threadId, 4)
      // Buffered marks must be visible to readers before the flush window.
      await expect(store.getEventSeqHighWater(threadId)).resolves.toBe(7)
    } finally {
      store.close()
    }

    const reopened = new HybridThreadStore({ dataDir: root })
    try {
      await reopened.ready()
      await expect(reopened.getEventSeqHighWater(threadId)).resolves.toBe(7)
    } finally {
      reopened.close()
    }
  })
})

describe('HybridThreadStore multi-workspace listing', () => {
  async function seedWorkspaces(store: HybridThreadStore): Promise<void> {
    const records: ThreadRecord[] = []
    for (const workspace of ['/repo', '/wt-a', '/other']) {
      for (let index = 0; index < 30; index += 1) {
        records.push(createThreadRecord({
          id: `thr-${workspace.slice(1)}-${index}`,
          title: `Session ${index} ${workspace}`,
          workspace,
          model: 'test-model'
        }))
      }
    }
    await Promise.all(records.map((record) => store.upsert(record)))
  }

  it('pages a combined workspace + workspaces query through the SQLite IN branch', async () => {
    const { store } = await createStore()
    try {
      await seedWorkspaces(store)
      const first = await store.listPage({
        workspace: '/repo',
        workspaces: ['/wt-a'],
        includeArchived: true,
        limit: 25
      })
      expect(first).toMatchObject({ total: 60, hasMore: true })
      expect(first.threads).toHaveLength(25)
      expect(first.nextCursor).toEqual(expect.any(String))

      const second = await store.listPage({
        workspace: '/repo',
        workspaces: ['/wt-a'],
        includeArchived: true,
        limit: 25,
        cursor: first.nextCursor
      })
      expect(second.threads).toHaveLength(25)
      expect(second.hasMore).toBe(true)

      const third = await store.listPage({
        workspace: '/repo',
        workspaces: ['/wt-a'],
        includeArchived: true,
        limit: 25,
        cursor: second.nextCursor
      })
      expect(third.threads).toHaveLength(10)
      expect(third.hasMore).toBe(false)

      const ids = [...first.threads, ...second.threads, ...third.threads]
        .map((thread) => thread.id)
      expect(new Set(ids).size).toBe(60)
      const workspaces = new Set(
        [...first.threads, ...second.threads, ...third.threads]
          .map((thread) => thread.workspace)
      )
      expect(workspaces).toEqual(new Set(['/repo', '/wt-a']))
    } finally {
      store.close()
    }
  })

  it('still filters a single workspace through the equality branch', async () => {
    const { store } = await createStore()
    try {
      await seedWorkspaces(store)
      const page = await store.listPage({
        workspace: '/wt-a',
        includeArchived: true,
        limit: 100
      })
      expect(page.total).toBe(30)
      expect(page.threads.every((thread) => thread.workspace === '/wt-a')).toBe(true)
    } finally {
      store.close()
    }
  })

  it('combines workspaces IN with the search LIKE filter', async () => {
    const { store } = await createStore()
    try {
      await seedWorkspaces(store)
      const page = await store.listPage({
        workspace: '/repo',
        workspaces: ['/wt-a'],
        search: 'session 7 ',
        includeArchived: true,
        limit: 100
      })
      // 'Session 7 /repo' and 'Session 7 /wt-a' only — /other never matches
      // the workspace predicate regardless of the title match.
      expect(page.total).toBe(2)
      expect(page.threads.map((thread) => thread.workspace).sort())
        .toEqual(['/repo', '/wt-a'])
    } finally {
      store.close()
    }
  })
})
