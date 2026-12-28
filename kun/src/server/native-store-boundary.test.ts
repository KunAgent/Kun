import { writeFileSync } from 'node:fs'
import { AccountNoteStore } from '../adapters/file/account-notes/account-store.js'
import { HybridMemoryStore } from '../adapters/hybrid/hybrid-memory-store.js'
import { DEFAULT_KUN_CAPABILITIES_CONFIG } from '../contracts/capabilities.js'
import { runUsageAggregateQuery } from '../manager/usage-query-runner.js'
import { SqliteRoomStore } from '../rooms/room-store-sqlite.js'
import { ThreadSnapshotStore } from '../services/thread-snapshot-store.js'
import { link, mkdir, mkdtemp, readdir, readFile, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { FileSessionStore } from '../adapters/file/file-session-store.js'
import { FileThreadStore } from '../adapters/file/file-thread-store.js'
import { HybridThreadStore } from '../adapters/hybrid/hybrid-thread-store.js'
import { assertSafeMemoryIndexPath } from '../memory/memory-canonical-files.js'
import { acquireRuntimeDataDirLease, withRuntimeDataDirAncillaryWriter, withRuntimeDataDirConfigWriter } from './runtime-data-dir-lease.js'
import { acquireRuntimeDataDirMigrationLock, acquireRuntimeDataDirWriterClaim, runtimeDataDirClaimsPath } from './runtime-data-dir-migration-lock.js'

let root: string
let dataDir: string
beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'kun-boundary-'))
  dataDir = join(root, 'data')
  await mkdir(dataDir)
})
afterEach(async () => rm(root, { recursive: true, force: true }))

const blocked = /native storage/i

describe('legacy writer admission', () => {
  it.each(['.kun-native-store', 'core.sqlite3', 'core.sqlite3-wal', 'core.sqlite3-shm', 'core.sqlite3-journal',
    'import.partial', 'import.partial-wal', 'import.partial-shm', 'import.partial-journal'])(
    'does not create a legacy owner or stores beside %s', async marker => {
      await writeFile(join(dataDir, marker), 'preserve me')
      const mutate = vi.fn(async () => {})
      await expect(acquireRuntimeDataDirLease(dataDir).then(lease => lease.release())).rejects.toThrow(blocked)
      await expect(acquireRuntimeDataDirMigrationLock(dataDir).then(lease => lease.release())).rejects.toThrow(blocked)
      await expect(withRuntimeDataDirConfigWriter(dataDir, mutate)).rejects.toThrow(blocked)
      await expect(withRuntimeDataDirAncillaryWriter(dataDir, mutate)).rejects.toThrow(blocked)
      expect(mutate).not.toHaveBeenCalled()
      expect(() => new FileThreadStore({ dataDir })).toThrow(blocked)
      expect(() => new FileSessionStore({ dataDir })).toThrow(blocked)
      expect(() => new HybridThreadStore({ dataDir })).toThrow(blocked)
      expect(() => assertSafeMemoryIndexPath(dataDir, join(dataDir, 'memory-index.sqlite3'))).toThrow(blocked)
      expect(await readdir(dataDir)).toEqual([marker])
      expect(await readFile(join(dataDir, marker), 'utf8')).toBe('preserve me')
    })

  it('rechecks on admission and removes its own racing claim', async () => {
    await expect(acquireRuntimeDataDirWriterClaim(dataDir, 'runtime', {
      afterClaimCreated: () => writeFile(join(dataDir, 'import.partial'), 'in progress')
    }).then(claim => claim.release())).rejects.toThrow(blocked)
    expect(await readdir(runtimeDataDirClaimsPath(dataDir))).toEqual([])
  })

  it('does not run an ancillary mutation after the storage generation changes', async () => {
    const mutate = vi.fn(async () => {})
    await expect(withRuntimeDataDirAncillaryWriter(dataDir, mutate, {
      afterClaimAcquired: () => writeFile(join(dataDir, '.kun-native-store'), '')
    })).rejects.toThrow(blocked)
    expect(mutate).not.toHaveBeenCalled()
  })

  it('does not treat a configured native filename as a disposable hybrid index', async () => {
    for (const name of ['core.sqlite3', 'CORE.SQLITE3', 'import.partial', 'core.sqlite3-wal']) {
      const sqlitePath = join(root, name)
      expect(() => new HybridThreadStore({ dataDir, sqlitePath })).toThrow(blocked)
    }
    expect(() => assertSafeMemoryIndexPath(dataDir, join(dataDir, 'core.sqlite3'))).toThrow(blocked)
    expect(await readdir(dataDir)).toEqual([])
  })

  it.skipIf(process.platform === 'win32')('refuses dangling markers and index aliases', async () => {
    await symlink(join(root, 'missing'), join(dataDir, 'core.sqlite3'))
    expect(() => new FileThreadStore({ dataDir })).toThrow(blocked)
    const clean = join(root, 'clean')
    await mkdir(clean)
    const core = join(root, 'core.sqlite3')
    const header = Buffer.alloc(100)
    header.write('SQLite format 3\0')
    header.write('KUN1', 68)
    await writeFile(core, header)
    await link(core, join(clean, 'index.sqlite3'))
    await symlink(core, join(clean, 'memory-index.sqlite3'))
    expect(() => new HybridThreadStore({ dataDir: clean })).toThrow(blocked)
    expect(() => assertSafeMemoryIndexPath(clean, join(clean, 'memory-index.sqlite3'))).toThrow(blocked)
    expect(await readFile(core)).toEqual(header)
  })
})

it('rejects a native generation that arrives during async index initialization', async () => {
  const thread = new HybridThreadStore({ dataDir })
  const memory = new HybridMemoryStore({ dataDir, config: DEFAULT_KUN_CAPABILITIES_CONFIG.memory })
  // Synchronous: both constructors have yielded to mkdir, neither factory has run.
  writeFileSync(join(dataDir, '.kun-native-store'), 'new generation')
  const results = await Promise.allSettled([thread.ready(), memory.ready()])
  thread.close()
  if (results[1].status === 'fulfilled') await memory.shutdown()
  for (const result of results) {
    expect(result.status).toBe('rejected')
    if (result.status === 'rejected') expect(result.reason.message).toMatch(blocked)
  }
  expect((await readdir(dataDir)).filter(name => name.includes('.sqlite'))).toEqual([])
})

it('keeps snapshot retention and the usage worker out of native recovery', async () => {
  const snapshots = new ThreadSnapshotStore({ dataDir, nowIso: () => new Date().toISOString() })
  await writeFile(join(dataDir, '.kun-native-store'), 'recover')
  await expect(snapshots.capture({ threadId: 't', reason: 'manual', threadRevision: 0,
    itemRevision: 0, eventHighWaterSeq: 0 })).rejects.toThrow(blocked)
  await expect(snapshots.enforceRetention({ threadId: 't', keepLast: 1, keepDays: 30 })).rejects.toThrow(blocked)
  expect(() => runUsageAggregateQuery({ sqlitePath: join(dataDir, 'index.sqlite3'),
    query: { groupBy: 'thread', threadId: 't' } })).toThrow(blocked)
  expect(await readdir(dataDir)).toEqual(['.kun-native-store'])
})

it('refuses to bootstrap room and notebook databases within a native store', async () => {
  await writeFile(join(dataDir, '.kun-native-store'), 'recover')
  const rooms = new SqliteRoomStore({ path: join(dataDir, 'rooms', 'rooms.sqlite') })
  try { await expect(rooms.get('room', 'r')).rejects.toThrow(blocked) } finally { await rooms.close() }
  expect(() => new AccountNoteStore(join(dataDir, 'domains'), 'owner')).toThrow(blocked)
  expect(await readdir(dataDir)).toEqual(['.kun-native-store'])
})

it('never adopts a renamed core file as an independent local database', async () => {
  const header = Buffer.alloc(100)
  header.write('SQLite format 3\0')
  header.write('KUN1', 68)
  const sqlitePath = join(dataDir, 'todos.sqlite')
  await writeFile(sqlitePath, header)
  expect(() => new AccountNoteStore(dataDir, 'owner')).toThrow(blocked)
  expect(() => runUsageAggregateQuery({ sqlitePath, query: { groupBy: 'thread', threadId: 't' } })).toThrow(blocked)
  expect(await readFile(sqlitePath)).toEqual(header)
})
