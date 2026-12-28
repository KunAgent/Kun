import { DidaSyncStore } from './daily-notes/dida365/sync-store'
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { runCanonicalKunRuntimeDataMigration } from './runtime-data-dir-migration'
import { copyRuntimeTreePreservingSource, validateSqliteIndex } from './runtime-data-dir-migration-copy'
import { validateRuntimeSqlite } from './storage-relocation/engine-support'
import { buildCleanupPlan } from './services/storage-cleanup/planner'

let root: string
let dataDir: string
let userData: string
beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'kun-gui-native-boundary-'))
  dataDir = join(root, '.kun', 'data')
  userData = join(root, 'gui')
  await mkdir(dataDir, { recursive: true })
  await mkdir(userData)
})
afterEach(async () => rm(root, { recursive: true, force: true }))

it.each(['core.sqlite3', 'core.sqlite3-wal', 'import.partial', '.kun-native-store'])(
  'blocks migration, relocation and cleanup before modifying %s', async name => {
    await writeFile(join(dataDir, name), 'unchanged')
    const blocked = /native storage/i
    const result = runCanonicalKunRuntimeDataMigration({ homeDir: root, userDataPath: userData })
    expect(result.status).toBe('blocked')
    expect(result.message).toMatch(blocked)
    expect(() => validateSqliteIndex(dataDir)).toThrow(blocked)
    expect(() => validateRuntimeSqlite(dataDir)).toThrow(blocked)
    expect(() => copyRuntimeTreePreservingSource(dataDir, join(root, 'copy'))).toThrow(blocked)
    expect(() => copyRuntimeTreePreservingSource(userData, dataDir)).toThrow(blocked)
    const preview = vi.fn(async () => [])
    await expect(buildCleanupPlan({ paths: { dataDir, kunHome: join(root, '.kun'), userData },
      olderThanDays: 90, runtime: { preview, apply: vi.fn() } })).rejects.toThrow(blocked)
    expect(preview).not.toHaveBeenCalled()
    expect(await readFile(join(dataDir, name), 'utf8')).toBe('unchanged')
    expect(await readdir(dataDir)).toEqual([name])
    expect(await readdir(userData)).toEqual([])
    expect(await readdir(root)).not.toContain('copy')
  })

it('does not block a custom authority because an unrelated canonical directory is native', async () => {
  await writeFile(join(dataDir, 'core.sqlite3'), 'untouched')
  await writeFile(join(userData, 'kun-settings.json'), JSON.stringify({
    version: 1, agents: { kun: { dataDir: join(root, 'custom') } }
  }))
  expect(runCanonicalKunRuntimeDataMigration({ homeDir: root, userDataPath: userData }))
    .toMatchObject({ authority: 'custom', status: 'not-needed' })
})

it('keeps ordinary indexes and nested files with similar names eligible for legacy copy', async () => {
  const dir = join(dataDir, 'extension')
  await mkdir(dir)
  await writeFile(join(dir, 'core.sqlite3'), 'extension data')
  copyRuntimeTreePreservingSource(dataDir, join(root, 'copy'))
  expect(await readFile(join(root, 'copy/extension/core.sqlite3'), 'utf8')).toBe('extension data')
  expect(validateSqliteIndex(dataDir)).toBe('missing')
})

it('does not initialize notebook sync beside a recovery marker', async () => {
  await writeFile(join(dataDir, '.kun-native-store'), 'recover')
  expect(() => new DidaSyncStore(dataDir).close()).toThrow(/native storage/i)
  expect(await readdir(dataDir)).toEqual(['.kun-native-store'])
})
