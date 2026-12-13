import {
  lstat,
  mkdir,
  mkdtemp,
  readFile,
  rm,
  writeFile
} from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  markCanonicalKunRuntimeMigrationRuntimeVerified,
  runCanonicalKunRuntimeDataMigration as runCanonicalKunRuntimeDataMigrationWithPreservation
} from './runtime-data-dir-migration'

const tempRoots: string[] = []

const runCanonicalKunRuntimeDataMigration = (
  input: Parameters<typeof runCanonicalKunRuntimeDataMigrationWithPreservation>[0]
) => runCanonicalKunRuntimeDataMigrationWithPreservation({
  ...input,
  skipHistoryPreservationForTests: true
})

async function fixture(dataDir = '~/.deepseekgui/kun'): Promise<{
  root: string
  home: string
  userData: string
  legacy: string
  current: string
  settingsPath: string
}> {
  const root = await mkdtemp(join(tmpdir(), 'kun-runtime-dir-migration-'))
  tempRoots.push(root)
  const home = join(root, 'home')
  const userData = join(root, 'appData', 'Kun')
  const legacy = join(home, '.deepseekgui', 'kun')
  const current = join(home, '.kun', 'data')
  const settingsPath = join(userData, 'kun-settings.json')
  await mkdir(userData, { recursive: true })
  await writeFile(
    settingsPath,
    JSON.stringify({ version: 1, agents: { kun: { dataDir } } }),
    'utf8'
  )
  return { root, home, userData, legacy, current, settingsPath }
}

async function writeThread(dataDir: string, id: string, title: string): Promise<void> {
  const threadDir = join(dataDir, 'threads', id)
  await mkdir(threadDir, { recursive: true })
  await writeFile(
    join(threadDir, 'metadata.jsonl'),
    `${JSON.stringify({ kind: 'thread_metadata', thread: { id, title } })}\n`,
    'utf8'
  )
  await writeFile(join(threadDir, 'messages.jsonl'), '', 'utf8')
}

afterEach(async () => {
  while (tempRoots.length > 0) {
    const root = tempRoots.pop()
    if (root) await rm(root, { recursive: true, force: true })
  }
})

describe('canonical Kun Runtime data migration', () => {
  it('rejects an unsafe extension registry backup path in a completed journal', async () => {
    const test = await fixture()
    await writeThread(test.legacy, 'thr_legacy', 'legacy')
    const first = runCanonicalKunRuntimeDataMigration({
      userDataPath: test.userData,
      homeDir: test.home,
      sleep: () => undefined
    })
    expect(first.status).toBe('completed')

    const victim = join(test.root, 'unrelated-registry-backup.json')
    await writeFile(victim, '{"keep":true}\n', 'utf8')
    const journal = JSON.parse(await readFile(first.journalPath, 'utf8'))
    journal.extensionRegistryBackupPaths = [victim]
    await writeFile(first.journalPath, `${JSON.stringify(journal, null, 2)}\n`, 'utf8')

    const result = runCanonicalKunRuntimeDataMigration({
      userDataPath: test.userData,
      homeDir: test.home,
      sleep: () => undefined
    })

    expect(result.status).toBe('blocked')
    expect(result.message).toMatch(/unsafe extension registry backup path/)
    expect(await readFile(victim, 'utf8')).toBe('{"keep":true}\n')
  })

  it('blocks before mutation while an active Runtime owns the destination directory', async () => {
    const test = await fixture()
    await writeThread(test.legacy, 'thr_legacy', 'legacy')
    await writeThread(test.current, 'thr_current', 'current')
    const inspected: string[] = []

    const result = runCanonicalKunRuntimeDataMigration({
      userDataPath: test.userData,
      homeDir: test.home,
      sleep: () => undefined,
      assertLegacyRuntimeInactive: (dataDir) => {
        inspected.push(dataDir)
        if (dataDir === test.current) throw new Error('simulated active destination owner')
      }
    })

    expect(result.status).toBe('blocked')
    expect(result.message).toMatch(/active destination owner/)
    expect(inspected).toEqual([test.legacy, test.current])
    expect((await lstat(test.legacy)).isDirectory()).toBe(true)
    expect((await lstat(test.current)).isDirectory()).toBe(true)
  })

  it('rejects cross-volume promotion before mutating either store', async () => {
    const test = await fixture()
    await writeThread(test.legacy, 'thr_legacy', 'legacy')
    await writeThread(test.current, 'thr_new', 'new')

    const result = runCanonicalKunRuntimeDataMigration({
      userDataPath: test.userData,
      homeDir: test.home,
      sleep: () => undefined,
      statDevice: (path) => path === test.legacy ? 1 : 2
    })

    expect(result.status).toBe('blocked')
    expect(result.message).toMatch(/same-volume/)
    expect((await lstat(test.legacy)).isDirectory()).toBe(true)
    expect((await lstat(test.current)).isDirectory()).toBe(true)
  })

  it('records Runtime verification only after a completed migration', async () => {
    const test = await fixture()
    await writeThread(test.legacy, 'thr_legacy', 'legacy')
    const result = runCanonicalKunRuntimeDataMigration({
      userDataPath: test.userData,
      homeDir: test.home,
      sleep: () => undefined
    })

    expect(markCanonicalKunRuntimeMigrationRuntimeVerified(
      test.userData,
      [],
      () => new Date('2026-07-26T04:00:00.000Z')
    )).toMatchObject({
      status: 'incomplete',
      missingThreadIds: ['thr_legacy']
    })
    expect(JSON.parse(await readFile(result.journalPath, 'utf8')).runtimeVerifiedAt)
      .toBeUndefined()

    expect(markCanonicalKunRuntimeMigrationRuntimeVerified(
      test.userData,
      ['thr_legacy'],
      () => new Date('2026-07-26T04:00:00.000Z')
    )).toMatchObject({
      status: 'verified',
      expectedThreadCount: 1,
      visibleThreadCount: 1
    })
    expect(markCanonicalKunRuntimeMigrationRuntimeVerified(
      test.userData,
      ['thr_legacy']
    ).status).toBe('not-needed')
    expect(JSON.parse(await readFile(result.journalPath, 'utf8')).runtimeVerifiedAt)
      .toBe('2026-07-26T04:00:00.000Z')
    expect(JSON.parse(await readFile(result.reportPath!, 'utf8')).runtimeVerifiedAt)
      .toBe('2026-07-26T04:00:00.000Z')
  })
})
