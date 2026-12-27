import { stat } from 'node:fs/promises'
import type { Stats } from 'node:fs'
import type { TurnItem } from '../../contracts/items.js'
import type { ItemHistoryCompactionResult } from '../../ports/session-store.js'
import { atomicWriteFile } from './atomic-write.js'
import { readLatestItemsFromJsonl } from './file-session-jsonl.js'
import { serializeItemRecords, readLiveItems, overlayLiveItems } from './file-session-live-items.js'
import { assertLegacyRepairDiskSpace, shouldRepairLegacyHistory } from './file-session-repair.js'
import type { JsonlFileAccessCoordinator } from './jsonl-file-access.js'
import { ensureItemTailReady } from './file-session-item-tail.js'

type CleanHistory = { signature: string; itemCount: number }
// Maintenance must not repeatedly scan a large unchanged history that cannot
// fit in the item cache. Scope this bounded hint to its file-access owner.
const cleanHistories = new WeakMap<JsonlFileAccessCoordinator, Map<string, CleanHistory>>()
const CLEAN_HISTORY_LIMIT = 128
// Rewriting a large conversation for every tiny tool update can cost much
// more than the space reclaimed. Batch obsolete rows up to 1/8 or 4 MiB.
const LARGE_HISTORY_BYTES = 4 * 1024 * 1024
const signature = (info: Stats, revision: number): string =>
  `${info.dev}:${info.ino}:${info.size}:${info.mtimeMs}:${info.ctimeMs}:${revision}`

type CompactionInput = {
  path: string
  threadId: string
  evidencePath: string
  force: boolean
  minimumBytes: number
  cachedItemCount: () => number
  fileAccess: JsonlFileAccessCoordinator
  readRevision: () => number
  bumpRevision: () => void
  bumpItemsVersion: () => void
  cacheItems?: (items: TurnItem[], canonicalCount?: number) => void
  invalidateItems?: () => void
  /** Live checkpoints overlay canonical items, exactly as a cold load does. */
  liveItemsPath: string
  refreshIndex: (items: readonly TurnItem[]) => Promise<void>
  scheduleRetry: () => void
  withThreadWrite: <T>(operation: () => Promise<T>) => Promise<T>
}

type Gate = <T>(operation: () => Promise<T>) => Promise<T>
const alreadyLocked: Gate = operation => operation()

export function compactFileSessionItems(input: CompactionInput): Promise<ItemHistoryCompactionResult> {
  const replace: Gate = operation => input.withThreadWrite(() =>
    input.fileAccess.withReplacement(input.path, operation))
  // Explicit compaction is a barrier: an append queued behind a reader must
  // not overtake the scan between tail repair and publication. Never request
  // a nested read lease while owning the exclusive replacement lease.
  if (input.force) return replace(() => compact(input, alreadyLocked, alreadyLocked))
  // Background scans can yield to appends. Revalidate before publishing.
  return compact(input, replace, operation => input.fileAccess.withRead(input.path, operation))
}

async function historyStat(path: string): Promise<Stats | null> {
  try {
    return await stat(path)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null
    throw error
  }
}

async function compact(input: CompactionInput, replace: Gate, read: Gate): Promise<ItemHistoryCompactionResult> {
  const { info, revisionBefore } = await replace(async () => {
    await ensureItemTailReady({
      verified: new Set<string>(), threadId: input.threadId,
      path: input.path, evidencePath: input.evidencePath
    })
    const info = await historyStat(input.path)
    return { info, revisionBefore: input.readRevision() }
  })
  if (!info) return unchanged(0, 0, 0)
  if (!input.force && info.size < input.minimumBytes) {
    return unchanged(info.size, info.size, input.cachedItemCount())
  }

  const beforeSignature = signature(info, revisionBefore)
  const clean = cleanHistories.get(input.fileAccess) ?? new Map<string, CleanHistory>()
  cleanHistories.set(input.fileAccess, clean)
  const prior = clean.get(input.path)
  if (!input.force && prior?.signature === beforeSignature) {
    return unchanged(info.size, info.size, prior.itemCount)
  }
  clean.delete(input.path)
  const rememberClean = (itemCount: number): void => {
    clean.set(input.path, { signature: beforeSignature, itemCount })
    while (clean.size > CLEAN_HISTORY_LIMIT) clean.delete(clean.keys().next().value!)
  }
  const parsed = await read(() => readLatestItemsFromJsonl(input.path, {
    measureSupersededBytes: !input.force && info.size >= LARGE_HISTORY_BYTES
  }))
  const needsLegacyRepair = (canonicalBytes: number) => shouldRepairLegacyHistory({
    sourceBytes: info.size, canonicalBytes, rawCount: parsed.rawCount,
    uniqueCount: parsed.items.length, minimumBytes: input.minimumBytes
  })
  const noDuplicates = parsed.rawCount === parsed.items.length
  const deferRewrite = parsed.supersededBytes !== undefined &&
    parsed.supersededBytes < Math.min(info.size / 8, LARGE_HISTORY_BYTES) &&
    !needsLegacyRepair(info.size - parsed.supersededBytes)
  if (
    !input.force &&
    (noDuplicates || deferRewrite) &&
    parsed.malformedCount === 0 &&
    !parsed.incompleteTrailingRecord
  ) {
    await input.withThreadWrite(async () => {
      const latest = await historyStat(input.path)
      if (latest && signature(latest, input.readRevision()) === beforeSignature) {
        // A deferred rewrite didn't change the canonical history or its index.
        if (noDuplicates || input.cacheItems) await cacheCompactedItems(input, parsed.items)
        rememberClean(parsed.items.length)
      } else if (!noDuplicates) input.scheduleRetry()
    })
    return unchanged(info.size, info.size, parsed.items.length)
  }
  const output = serializeItemRecords(parsed.items)
  const afterBytes = Buffer.byteLength(output, 'utf8')
  if (!input.force && noDuplicates && !needsLegacyRepair(afterBytes)) {
    return unchanged(info.size, info.size, parsed.items.length)
  }

  await assertLegacyRepairDiskSpace(input.path, info.size)
  return replace(async () => {
    const currentInfo = await historyStat(input.path)
    if (!currentInfo || signature(currentInfo, input.readRevision()) !== beforeSignature) {
      input.scheduleRetry()
      return unchanged(info.size, info.size, parsed.items.length)
    }
    const malformed = parsed.malformedCount + (parsed.incompleteTrailingRecord ? 1 : 0)
    if (malformed > 0) throw new Error(`item history contains ${malformed} malformed record(s)`)
    if (afterBytes >= currentInfo.size) {
      await cacheCompactedItems(input, parsed.items)
      rememberClean(parsed.items.length)
      return unchanged(currentInfo.size, currentInfo.size, parsed.items.length)
    }
    await atomicWriteFile(input.path, output, { allowDirectWriteFallback: false })
    input.bumpItemsVersion()
    input.bumpRevision()
    await cacheCompactedItems(input, parsed.items)
    await input.refreshIndex(parsed.items)
    return {
      compacted: true,
      beforeBytes: info.size,
      afterBytes,
      itemCount: parsed.items.length
    }
  })
}

/** Cache what a cold read returns: canonical order plus the live suffix. */
async function cacheCompactedItems(
  input: Pick<CompactionInput, 'cacheItems' | 'invalidateItems' | 'liveItemsPath'>,
  items: readonly TurnItem[]
): Promise<void> {
  // FileSessionStore recovers deltas on the next read; don't build an overlay just to discard it.
  if (!input.cacheItems) return input.invalidateItems?.()
  const live = await readLiveItems(input.liveItemsPath)
  input.cacheItems(overlayLiveItems(items, live), items.length)
}

function unchanged(
  beforeBytes: number,
  afterBytes: number,
  itemCount: number
): ItemHistoryCompactionResult {
  return { compacted: false, beforeBytes, afterBytes, itemCount }
}
