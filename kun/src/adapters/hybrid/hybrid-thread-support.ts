import { mkdir, open, stat } from 'node:fs/promises'
import { dirname } from 'node:path'
import type { Database as BetterSqliteDatabase } from 'better-sqlite3'
import type { RuntimeEvent } from '../../contracts/events.js'
import type { TurnItem } from '../../contracts/items.js'
import { UsageSnapshotSchema, type UsageSnapshot } from '../../contracts/usage.js'
import { LEGACY_HARNESS_USAGE_SOURCE, UsageDeltaFold } from '../../domain/usage-legacy-harness.js'
import type { SessionLatestUsageSnapshot, SessionUsageRecord } from '../../ports/session-store.js'

export type UsageRuntimeEvent = Extract<RuntimeEvent, { kind: 'usage' }> & {
  /** Set by the usage backfill for raw pre-ledger external-Agent reports. */
  legacyHarness?: true
}

export type UsageRow = {
  thread_id: string
  seq: number
  timestamp: string
  turn_id: string | null
  model: string | null
  provider_id: string | null
  source?: string | null
  harness_id?: string | null
  relation?: string | null
  workspace?: string | null
  usage_json: string
}


export function previewFromItems(items: TurnItem[]): string {
  for (let index = items.length - 1; index >= 0; index -= 1) {
    const item = items[index]
    if (!item) continue
    if (item.kind === 'user_message' || item.kind === 'assistant_text') {
      return item.text.slice(0, 500)
    }
    if (item.kind === 'error') return item.message.slice(0, 500)
    if (item.kind === 'tool_call') return (item.summary ?? item.toolName).slice(0, 500)
  }
  return ''
}

export function usageRowFromEvent(event: UsageRuntimeEvent): UsageRow {
  return {
    thread_id: event.threadId,
    seq: event.seq,
    timestamp: event.timestamp,
    turn_id: event.turnId ?? null,
    model: event.model ?? null,
    provider_id: event.providerId ?? null,
    source: event.legacyHarness ? LEGACY_HARNESS_USAGE_SOURCE : event.source ?? null,
    harness_id: event.harnessId ?? null,
    relation: null,
    usage_json: JSON.stringify({ ...event.usage, usageAccountId: event.accountId })
  }
}

export function usageRecordsFromRows(rows: Iterable<UsageRow>): SessionUsageRecord[] {
  return Array.from(iterateUsageRecordsFromRows(rows))
}

export function* iterateUsageRecordsFromRows(
  rows: Iterable<UsageRow>,
  range?: { from: string; to: string } | null
): Generator<SessionUsageRecord> {
  const folds = new Map<string, UsageDeltaFold>()
  for (const row of rows) {
    const usage = parseUsageSnapshot(row.usage_json)
    if (!usage) continue
    let fold = folds.get(row.thread_id)
    if (!fold) {
      fold = new UsageDeltaFold()
      folds.set(row.thread_id, fold)
    }
    const legacy = row.source === LEGACY_HARNESS_USAGE_SOURCE
    const delta = fold.next(usage, legacy, row.seq)
    // The predecessor seeds the fold but must not contribute to the requested window.
    if (!delta || (range && (row.timestamp < range.from || row.timestamp >= range.to))) continue
    yield {
      threadId: row.thread_id,
      ...(row.turn_id ? { turnId: row.turn_id } : {}),
      ...(row.model ? { model: row.model } : {}),
      ...(row.provider_id ? { providerId: row.provider_id } : {}),
      ...(usage.usageAccountId ? { accountId: usage.usageAccountId } : {}),
      ...(row.workspace ? { workspace: row.workspace } : {}),
      ...(legacy ? { source: 'harness-reported' as const }
        : row.source === 'native' || row.source === 'harness-gateway' || row.source === 'harness-reported' || row.source === 'public-gateway' || row.source === 'utility'
          ? { source: row.source }
          : {}),
      ...(row.harness_id ? { harnessId: row.harness_id } : {}),
      ...(row.relation === 'primary' || row.relation === 'fork' || row.relation === 'side'
        ? { relation: row.relation }
        // Task sessions are user-visible conversations; usage scopes count them as primary.
        : row.relation === 'task' ? { relation: 'primary' as const } : {}),
      completedAt: row.timestamp,
      usage: delta
    }
  }
}

export function latestUsageSnapshotsFromRows(
  rows: Pick<UsageRow, 'thread_id' | 'seq' | 'usage_json'>[]
): SessionLatestUsageSnapshot[] {
  return rows.flatMap((row) => {
    const usage = parseUsageSnapshot(row.usage_json)
    if (!usage) return []
    return [{
      threadId: row.thread_id,
      seq: row.seq,
      usage
    }]
  })
}

function parseUsageSnapshot(raw: string): UsageSnapshot | null {
  try {
    const parsed = UsageSnapshotSchema.safeParse(JSON.parse(raw))
    return parsed.success ? parsed.data : null
  } catch {
    return null
  }
}

export function addColumnIfMissing(db: BetterSqliteDatabase, table: string, columnSql: string): void {
  const column = columnSql.trim().split(/\s+/)[0]
  if (!column) return
  try {
    const rows = db.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name: string }>
    if (rows.some((row) => row.name === column)) return
    db.exec(`ALTER TABLE ${table} ADD COLUMN ${columnSql}`)
  } catch (error) {
    warnSqlite(`add column ${column}`, error)
  }
}

export const METADATA_COMPACT_MIN_BYTES = 1_000_000

export async function appendJsonlLine(
  path: string,
  value: unknown,
  options: { sync?: boolean } = {}
): Promise<void> {
  const line = `${JSON.stringify(value)}\n`
  await mkdir(dirname(path), { recursive: true })
  const handle = await open(path, 'a')
  try {
    await handle.writeFile(line, 'utf-8')
    if (options.sync !== false) await handle.sync()
  } finally {
    await handle.close()
  }
}

export async function pathExists(path: string): Promise<boolean> {
  try {
    await stat(path)
    return true
  } catch {
    return false
  }
}

export async function yieldToEventLoop(): Promise<void> {
  await new Promise<void>((resolve) => setTimeout(resolve, 0))
}

/**
 * Classifies the common better-sqlite3 failure — a prebuilt `.node` binary
 * compiled for a different Node/Electron ABI — so operators see the exact
 * compiled vs current ABI instead of a generic "JSONL fallback" line.
 */
export function describeSqliteAbiMismatch(message: string): string | null {
  const compiled = /NODE_MODULE_VERSION (\d+)/.exec(message)?.[1]
  if (!compiled) return null
  return `abi: compiled=${compiled} current=${process.versions.modules ?? 'unknown'} ` +
    `(node ${process.version}, ${process.platform}/${process.arch})`
}

export function warnSqlite(action: string, error: unknown): void {
  const message = error instanceof Error ? error.message : String(error)
  const abi = describeSqliteAbiMismatch(message)
  const hint = abi
    ? ' Run `npm rebuild better-sqlite3` (or `npm ci`) with the same Node/Electron runtime that launches Kun.'
    : ' Run `npm rebuild better-sqlite3` if the module is missing or stale.'
  console.warn(
    `[kun] hybrid sqlite ${action} failed; using JSONL fallback: ${message}` +
      `${abi ? ` [${abi}]` : ''}${hint}`
  )
}
