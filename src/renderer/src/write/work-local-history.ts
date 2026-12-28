import { normalizeWritePath } from './write-path-normalization'

// Private, best-effort history, outside both the checkout and the chat context.
// Keep the baseline before a burst of edits, not a new copy on every keystroke.
export type WorkSnapshot = { key: string; at: number; content: string }
const LIMIT = 20
const MAX_CHARS = 500_000
const MAX_FILES = 40
const STORE = 'snapshots'
let opening: Promise<IDBDatabase> | undefined
function database(): Promise<IDBDatabase> {
  if (!opening) {
    opening = new Promise<IDBDatabase>((resolve, reject) => {
      const req = indexedDB.open('kun-work-history', 1)
      req.onupgradeneeded = () => req.result.createObjectStore(STORE)
      req.onerror = () => reject(req.error)
      req.onblocked = () => reject(new Error('History is blocked by another window.'))
      req.onsuccess = () => {
        req.result.onversionchange = () => { req.result.close(); opening = undefined }
        resolve(req.result)
      }
    }).catch((error) => {
      opening = undefined
      throw error
    })
  }
  return opening
}
const keyOf = (root: string, path: string): string => JSON.stringify([normalizeWritePath(root), normalizeWritePath(path)])

export function nextHistory(rows: WorkSnapshot[], key: string, content: string, at: number, force: boolean): WorkSnapshot[] {
  const latest = rows.find((row) => row.key === key)
  if (content.length > MAX_CHARS || latest?.content === content || (!force && latest && at - latest.at < 120_000)) return rows
  const counts = new Map<string, number>()
  let total = 0
  return [{ key, content, at }, ...rows].filter((row) => {
    const n = counts.get(row.key) ?? 0
    if (n >= LIMIT || (!n && counts.size >= MAX_FILES) || total + row.content.length > 6_000_000) return false
    counts.set(row.key, n + 1)
    total += row.content.length
    return true
  }).slice(0, 200)
}

async function historyTransaction(update?: (rows: WorkSnapshot[]) => WorkSnapshot[]): Promise<WorkSnapshot[]> {
  const db = await database()
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE, update ? 'readwrite' : 'readonly')
    const store = tx.objectStore(STORE)
    const req = store.get('recent')
    let rows: WorkSnapshot[] = []
    req.onsuccess = () => {
      rows = req.result ?? []
      const next = update?.(rows)
      if (next && next !== rows) store.put(next, 'recent')
    }
    tx.oncomplete = () => resolve(rows)
    tx.onabort = () => reject(tx.error)
  })
}
export async function workHistory(root: string, path: string): Promise<WorkSnapshot[]> {
  return (await historyTransaction()).filter((row) => row.key === keyOf(root, path))
}
export async function clearWorkHistory(root: string, path: string): Promise<void> {
  await historyTransaction((rows) => rows.filter((row) => row.key !== keyOf(root, path)))
}
export async function snapshotWorkText(root: string, path: string, content: string, force = false): Promise<void> {
  if (!/\.(md|markdown|mdx)$/i.test(path) || content.length > MAX_CHARS || typeof indexedDB === 'undefined') {
    if (force) throw new Error('Cannot back up the current draft.')
    return
  }
  const key = keyOf(root, path)
  await historyTransaction((rows) => nextHistory(rows, key, content, Date.now(), force))
}
