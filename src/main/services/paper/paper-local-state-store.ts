/**
 * Local reading state: last-opened time, last page, page count per unit
 * under `<userData>/paper-library/<sha1(libraryRoot)>.json`. Local-only data —
 * deliberately not written into the library folder so git stays clean.
 */
import { createHash } from 'node:crypto'
import { join } from 'node:path'
import { readFile } from 'node:fs/promises'
import type { PaperLocalLibraryState } from '../../../shared/paper/paper-library-types'
import { atomicWriteFile } from '../../atomic-json-file'

const WRITE_THROTTLE_MS = 2_000

export type PaperUnitLocalStatePatch = {
  lastOpenedAt?: string
  lastPage?: number | null
  pageCount?: number | null
}

function stateFilePath(userDataDir: string, libraryRoot: string): string {
  const key = createHash('sha1').update(libraryRoot).digest('hex')
  return join(userDataDir, 'paper-library', `${key}.json`)
}

function emptyState(): PaperLocalLibraryState {
  return { version: 1, units: {} }
}

function normalizeState(raw: unknown): PaperLocalLibraryState {
  if (!raw || typeof raw !== 'object') return emptyState()
  const record = raw as { units?: unknown }
  const units: PaperLocalLibraryState['units'] = {}
  if (record.units && typeof record.units === 'object') {
    for (const [key, value] of Object.entries(record.units as Record<string, unknown>)) {
      if (!value || typeof value !== 'object') continue
      const unit = value as { lastOpenedAt?: unknown; lastPage?: unknown; pageCount?: unknown }
      units[key] = {
        ...(typeof unit.lastOpenedAt === 'string' ? { lastOpenedAt: unit.lastOpenedAt } : {}),
        ...(typeof unit.lastPage === 'number' && Number.isFinite(unit.lastPage)
          ? { lastPage: Math.max(1, Math.floor(unit.lastPage)) }
          : {}),
        ...(typeof unit.pageCount === 'number' && Number.isFinite(unit.pageCount)
          ? { pageCount: Math.max(1, Math.floor(unit.pageCount)) }
          : {})
      }
    }
  }
  return { version: 1, units }
}

const pendingWrites = new Map<string, { units: PaperLocalLibraryState['units']; timer: NodeJS.Timeout }>()
const flushingUnits = new Map<string, PaperLocalLibraryState['units']>()
const flushChains = new Map<string, Promise<void>>()

function mergeUnitMaps(
  base: PaperLocalLibraryState['units'],
  overlay: PaperLocalLibraryState['units'] | undefined
): PaperLocalLibraryState['units'] {
  if (!overlay) return { ...base }
  const merged = { ...base }
  for (const [unitDir, patch] of Object.entries(overlay)) {
    merged[unitDir] = { ...(merged[unitDir] ?? {}), ...patch }
  }
  return merged
}

async function readOnDiskState(filePath: string): Promise<PaperLocalLibraryState> {
  try {
    const raw = await readFile(filePath, 'utf8')
    return normalizeState(JSON.parse(raw))
  } catch {
    return emptyState()
  }
}

export async function readPaperLocalLibraryState(
  userDataDir: string,
  libraryRoot: string
): Promise<PaperLocalLibraryState> {
  const filePath = stateFilePath(userDataDir, libraryRoot)
  const inFlight = flushChains.get(filePath)
  if (inFlight) await inFlight.catch(() => undefined)
  const onDisk = await readOnDiskState(filePath)
  const withFlushing = mergeUnitMaps(onDisk.units, flushingUnits.get(filePath))
  const withPending = mergeUnitMaps(withFlushing, pendingWrites.get(filePath)?.units)
  return { version: 1, units: withPending }
}

function flushNow(userDataDir: string, libraryRoot: string): Promise<void> {
  const filePath = stateFilePath(userDataDir, libraryRoot)
  const previous = flushChains.get(filePath) ?? Promise.resolve()
  const next = previous.catch(() => undefined).then(async () => {
    const pending = pendingWrites.get(filePath)
    if (!pending) return
    clearTimeout(pending.timer)
    pendingWrites.delete(filePath)
    const snapshot = mergeUnitMaps(flushingUnits.get(filePath) ?? {}, pending.units)
    flushingUnits.set(filePath, snapshot)
    try {
      const onDisk = await readOnDiskState(filePath)
      const merged: PaperLocalLibraryState = { version: 1, units: mergeUnitMaps(onDisk.units, snapshot) }
      await atomicWriteFile(filePath, `${JSON.stringify(merged, null, 2)}\n`)
    } finally {
      if (flushingUnits.get(filePath) === snapshot) flushingUnits.delete(filePath)
    }
  })
  flushChains.set(filePath, next)
  void next.finally(() => {
    if (flushChains.get(filePath) === next) flushChains.delete(filePath)
  })
  return next
}

/** Merge a unit patch and schedule a throttled atomic write. */
export async function writePaperLocalUnitState(
  userDataDir: string,
  libraryRoot: string,
  unitDir: string,
  patch: PaperUnitLocalStatePatch
): Promise<PaperLocalLibraryState> {
  const filePath = stateFilePath(userDataDir, libraryRoot)
  // Record only the normalized delta synchronously before awaiting disk reads so
  // concurrent writes and timer flushes cannot overwrite each other with stale fields.
  const delta: PaperLocalLibraryState['units'][string] = {
    ...(patch.lastOpenedAt !== undefined ? { lastOpenedAt: patch.lastOpenedAt } : {}),
    ...(patch.lastPage !== undefined && patch.lastPage !== null
      ? { lastPage: Math.max(1, Math.floor(patch.lastPage)) }
      : {}),
    ...(patch.pageCount !== undefined && patch.pageCount !== null
      ? { pageCount: Math.max(1, Math.floor(patch.pageCount)) }
      : {})
  }
  const pending = pendingWrites.get(filePath)
  const units = mergeUnitMaps(pending?.units ?? {}, { [unitDir]: delta })
  if (pending) clearTimeout(pending.timer)
  const timer = setTimeout(() => {
    void flushNow(userDataDir, libraryRoot)
  }, WRITE_THROTTLE_MS)
  if (typeof timer.unref === 'function') timer.unref()
  pendingWrites.set(filePath, { units, timer })
  return readPaperLocalLibraryState(userDataDir, libraryRoot)
}

