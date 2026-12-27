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
  favoriteFor?: string | null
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
      const unit = value as Record<string, unknown>
      units[key] = {
        ...(typeof unit.favoriteFor === 'string' ? { favoriteFor: unit.favoriteFor } : {}),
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

async function readOnDiskState(filePath: string, forWrite = false): Promise<PaperLocalLibraryState> {
  try {
    const raw = JSON.parse(await readFile(filePath, 'utf8')) as Partial<PaperLocalLibraryState> | null
    if (forWrite && (raw?.version !== 1 || !raw.units || typeof raw.units !== 'object' || Array.isArray(raw.units))) {
      throw new Error('Unrecognized paper library state. The original file was kept.')
    }
    return normalizeState(raw)
  } catch (error) {
    // An unavailable progress file must not hide the library, but it is not
    // safe to write an empty replacement over existing favorites and notes state.
    if (forWrite && (error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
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
  // Reserve these changes before yielding. A second star must await the write
  // containing its own change, not a no-op after a failed shared flush.
  const pending = pendingWrites.get(filePath)
  if (!pending) return previous
  clearTimeout(pending.timer)
  pendingWrites.delete(filePath)
  const snapshot = pending.units
  const next = previous.catch(() => undefined).then(async () => {
    flushingUnits.set(filePath, snapshot)
    try {
      const onDisk = await readOnDiskState(filePath, true)
      const merged: PaperLocalLibraryState = { version: 1, units: mergeUnitMaps(onDisk.units, snapshot) }
      await atomicWriteFile(filePath, `${JSON.stringify(merged, null, 2)}\n`)
    } finally {
      if (flushingUnits.get(filePath) === snapshot) flushingUnits.delete(filePath)
    }
  })
  flushChains.set(filePath, next)
  const cleanup = (): void => {
    if (flushChains.get(filePath) === next) flushChains.delete(filePath)
  }
  void next.then(cleanup, cleanup)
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
    ...(patch.favoriteFor !== undefined ? { favoriteFor: patch.favoriteFor } : {}),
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
    void flushNow(userDataDir, libraryRoot).catch(() => undefined)
  }, WRITE_THROTTLE_MS)
  if (typeof timer.unref === 'function') timer.unref()
  pendingWrites.set(filePath, { units, timer })
  // Page updates have already been debounced and can be the final flush on exit.
  if (patch.favoriteFor !== undefined || patch.lastPage != null) await flushNow(userDataDir, libraryRoot)
  return readPaperLocalLibraryState(userDataDir, libraryRoot)
}

