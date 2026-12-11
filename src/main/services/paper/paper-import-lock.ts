import { resolve } from 'node:path'

/** Serialize allocation/dedupe within one destination, including PDF and BibTeX imports. */
const imports = new Map<string, Promise<void>>()

function lockKeyFor(key: string): string {
  return process.platform === 'win32' ? resolve(key).toLowerCase() : key
}

export async function withPaperImportLock<T>(key: string, operation: () => Promise<T>): Promise<T> {
  const normalizedKey = lockKeyFor(key)
  const previous = imports.get(normalizedKey) ?? Promise.resolve()
  let release!: () => void
  const current = new Promise<void>((resolveLock) => { release = resolveLock })
  imports.set(normalizedKey, current)
  await previous
  try {
    return await operation()
  } finally {
    release()
    if (imports.get(normalizedKey) === current) imports.delete(normalizedKey)
  }
}
