import { closeSync, lstatSync, openSync, readSync, realpathSync, statSync } from 'node:fs'
import { basename, dirname, join, resolve } from 'node:path'

// Only at a store root, never a recursive basename blacklist. A missing DB
// beside a marker or WAL means recovery, not permission to start a new store.
const reserved = new Set([
  '.kun-native-store',
  ...['core.sqlite3', 'import.partial'].flatMap(base => [base, `${base}-wal`, `${base}-shm`, `${base}-journal`])
])

function incompatible(): never {
  throw new Error('Native storage or incomplete migration detected. Preserve the directory and use a compatible Manager; do not rebuild or remove its files.')
}

/** Admission check, not a lock. Never cache a negative result across acquisitions. */
export function assertLegacyStoreRoot(dataDir: string): void {
  // Archived SQLite domains and room stores are opened with their own directory
  // as the root. Do not let those callers bootstrap inside a staged candidate.
  const leaf = basename(dataDir).toLowerCase()
  if (leaf === 'domains' || leaf === 'rooms') {
    if (lstatSync(join(dirname(dataDir), '.kun-native-store'), { throwIfNoEntry: false })) incompatible()
  }
  for (const name of reserved) {
    // lstat also catches broken symlinks. Errors other than missing must propagate.
    if (lstatSync(join(dataDir, name), { throwIfNoEntry: false })) incompatible()
  }
}

/** Check the configured store and the database path before opening SQLite.
 * This must be outside fallback handlers, immediately after any asynchronous setup. */
export function assertLegacyIndex(dataDir: string, sqlitePath: string): void {
  const root = resolve(dataDir)
  const path = resolve(sqlitePath)
  assertLegacyStoreRoot(root)
  const check = (file: string): void => {
    if (reserved.has(basename(file).toLowerCase())) incompatible()
    if (dirname(file) !== root) assertLegacyStoreRoot(dirname(file))
  }
  check(path)
  // A symlink higher up the path can lead into a candidate even for a file
  // that SQLite is about to create. Check the nearest existing parent too.
  let dir = dirname(path)
  while (!lstatSync(dir, { throwIfNoEntry: false }) && dirname(dir) !== dir) dir = dirname(dir)
  const physical = realpathSync(dir)
  if (physical !== dir) assertLegacyStoreRoot(physical)
  const entry = lstatSync(path, { throwIfNoEntry: false })
  if (!entry) return
  if (entry.isSymbolicLink()) check(realpathSync(path))
  const info = entry.isSymbolicLink() ? statSync(path) : entry
  if (!info.isFile() || info.size < 72) return
  // SQLite application_id at offset 68 survives a rename, copy or hard link.
  // Read the header without opening SQLite (which can create sidecars).
  const fd = openSync(path, 'r')
  try {
    const header = Buffer.alloc(72)
    if (readSync(fd, header, 0, header.length, 0) !== header.length) incompatible()
    if (header.toString('latin1', 0, 16) === 'SQLite format 3\0' && header.readUInt32BE(68) === 0x4b554e31) incompatible()
  } finally {
    closeSync(fd)
  }
}
