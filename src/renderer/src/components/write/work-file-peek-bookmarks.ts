import { useMemo, useSyncExternalStore } from 'react'
import { readBrowserStorageItem, subscribeBrowserStorageMutations } from '../../lib/browser-storage'
import { normalizeWritePath } from '../../write/write-path-normalization'

// A presence index only. Do not run readingPosition (which parses the whole list)
// for each file. The panel reads its actual position through the reader API.
const key = 'kun.work.reading.v1'
function subscribe(update: () => void): () => void {
  const unsubscribe = subscribeBrowserStorageMutations((change) => {
    if (change.key === key) update()
  })
  const onStorage = (event: StorageEvent): void => {
    if (event.key === key || event.key === null) update()
  }
  window.addEventListener('storage', onStorage)
  return () => {
    window.removeEventListener('storage', onStorage)
    unsubscribe()
  }
}

function bookmarkIds(snapshot: string | null): Set<string> {
  const ids = new Set<string>()
  try {
    const entries: unknown = JSON.parse(snapshot ?? '[]')
    if (!Array.isArray(entries)) return ids
    for (const item of entries) {
      if (!Array.isArray(item) || typeof item[0] !== 'string') continue
      const p = item[1]
      if (!Number.isFinite(p?.ratio) || p.ratio < 0 || p.ratio > 1) continue
      if (p.page !== undefined && !(Number.isInteger(p.page) && p.page > 0 && Number.isInteger(p.pages) && p.pages >= p.page && Number.isFinite(p.offset))) continue
      if (p.ratio > 0 || p.page > 1) ids.add(item[0])
      if (ids.size >= 160) break
    }
  } catch { /* Ignore damaged local storage, as the reader does. */ }
  return ids
}

const noSubscription = (): (() => void) => () => {}
const empty = (): null => null
const snapshot = (): string | null => readBrowserStorageItem(key)

export function useWorkFileBookmarks(root?: string): (path: string) => boolean {
  const raw = useSyncExternalStore(root ? subscribe : noSubscription, root ? snapshot : empty, empty)
  const ids = useMemo(() => bookmarkIds(raw), [raw])
  const workspace = root && normalizeWritePath(root)
  return (path) => ids.has(JSON.stringify([workspace, normalizeWritePath(path)]))
}
