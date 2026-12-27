import { readBrowserStorageItem, writeBrowserStorageItem } from '../lib/browser-storage'
import { normalizePath } from './write-workspace-store-helpers'

// Keep bookmarks independent of the recent list. No document text or thumbnails are stored.
const KEY = 'kun.work.reading.v1'
export type ReadingPosition = { ratio: number; page?: number; pages?: number; offset?: number }
type Entry = [string, ReadingPosition]
const id = (root: string, path: string): string => JSON.stringify([normalizePath(root), normalizePath(path)])
function entries(): Entry[] {
  try {
    const data = JSON.parse(readBrowserStorageItem(KEY) ?? '[]')
    if (!Array.isArray(data)) return []
    return data.filter((entry) => {
      if (!Array.isArray(entry) || typeof entry[0] !== 'string') return false
      const p = entry[1]
      if (!Number.isFinite(p?.ratio) || p.ratio < 0 || p.ratio > 1) return false
      return p.page === undefined || (Number.isInteger(p.page) && p.page > 0 && Number.isInteger(p.pages) && p.pages >= p.page && Number.isFinite(p.offset))
    }).slice(0, 160) as Entry[]
  } catch { return [] }
}
export function readingPosition(root: string, path: string): ReadingPosition | undefined {
  const key = id(root, path)
  return entries().find(([name]) => name === key)?.[1]
}
export function saveReadingPosition(root: string, path: string, value: ReadingPosition): void {
  if (!root || !path || !Number.isFinite(value.ratio)) return
  const key = id(root, path)
  const next = entries().filter(([name]) => name !== key)
  if (value.ratio > 0 || (value.page ?? 1) > 1) next.unshift([key, value])
  writeBrowserStorageItem(KEY, JSON.stringify(next.slice(0, 160)))
}

/** Flush on tab switch even if the animation frame or idle delay hasn't elapsed. */
export function readingRecorder(root: string, path: string) {
  let pending: ReadingPosition | undefined
  let timer: ReturnType<typeof setTimeout> | undefined
  const flush = (): void => {
    clearTimeout(timer)
    if (pending) saveReadingPosition(root, path, pending)
    pending = undefined
  }
  return {
    record(value: ReadingPosition) {
      pending = value
      clearTimeout(timer)
      timer = setTimeout(flush, 320)
    },
    flush
  }
}
