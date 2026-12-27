import { readBrowserStorageItem, writeBrowserStorageItem } from '../lib/browser-storage'
import { normalizeWritePath } from './write-path-normalization'

// Only the opaque id travels with the quote. Neither the answer nor its
// clipboard attribution needs to disclose directories to disambiguate files.
const KEY = 'kun.work.quote-locations.v1'
const MAX_LOCATIONS = 512
type Entry = [id: string, root: string, relative: string]

function entries(): Entry[] {
  try {
    const parsed: unknown = JSON.parse(readBrowserStorageItem(KEY) ?? '[]')
    return Array.isArray(parsed) ? parsed.slice(0, MAX_LOCATIONS).filter((entry) =>
      Array.isArray(entry) && entry.length === 3 && entry.every((v) => typeof v === 'string')) : []
  } catch { return [] }
}

/** Never turn an untrusted transcript or stale bookmark into an arbitrary open. */
export function quoteRelativePath(workspaceRoot: string, path: string): string | null {
  const root = normalizeWritePath(workspaceRoot)
  if (!root) return null
  const prefix = root.endsWith('/') ? root : `${root}/`
  const absolute = path.replaceAll('\\', '/')
  const windows = /^[a-z]:\//i.test(root) || root.startsWith('//')
  const match = windows ? absolute.toLowerCase().startsWith(prefix.toLowerCase()) : absolute.startsWith(prefix)
  if (!match) return null
  const relative = absolute.slice(prefix.length)
  if (!/\.(?:md|markdown|mdx|pdf)$/i.test(relative) || /[:\p{Cc}]/u.test(relative) ||
    relative.split('/').some((part) => !part || part === '.' || part === '..' || (windows && /[. ]$/.test(part)))) return null
  return relative
}

export function rememberQuoteLocations(items: Entry[]): void {
  if (!items.length) return
  const ids = new Set(items.map(([id]) => id))
  const rest = entries().filter(([id]) => !ids.has(id))
  writeBrowserStorageItem(KEY, JSON.stringify([...items, ...rest].slice(0, MAX_LOCATIONS)))
}

export function resolveQuoteLocation(workspaceRoot: string, id: string): string | undefined {
  const root = normalizeWritePath(workspaceRoot)
  const entry = entries().find(([key, workspace]) => key === id && workspace === root)
  if (!entry) return undefined
  const path = `${root.endsWith('/') ? root : `${root}/`}${entry[2]}`
  return quoteRelativePath(root, path) === entry[2] ? path : undefined
}
