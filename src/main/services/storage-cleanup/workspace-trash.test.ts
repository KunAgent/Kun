import { lstat, mkdir, mkdtemp, readFile, readdir, realpath, rename, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { TaskWorkspaceReclaimGitIdentitySchema, type TaskWorkspaceRecord } from '../../../../kun/src/contracts/task-workspace.js'
import { captureReclaimGitIdentity, expectedReclaimWorktreePath, git, line } from '../../../../kun/src/workspace-tasks/reclaim-git-identity.js'
import { workspaceWriteMutexContext } from '../../../../kun/src/workspace-tasks/workspace-git.js'
import { inspectResidue, quarantineResidue } from '../../../../kun/src/workspace-tasks/workspace-residue.js'
import { StorageTrash } from './trash'

const intercept = vi.hoisted(() => ({ afterMove: undefined as undefined | ((target: string) => Promise<void>) }))
vi.mock('node:fs/promises', async importOriginal => {
  const fs = await importOriginal<typeof import('node:fs/promises')>()
  return { ...fs, rename: async (from: string, to: string) => {
    await fs.rename(from, to)
    if (to.endsWith('/entry')) await intercept.afterMove?.(to)
  } }
})

const fixtures: string[] = []
afterEach(async () => {
  intercept.afterMove = undefined
  for (const dir of fixtures.splice(0)) await rm(dir, { recursive: true, force: true })
})

async function setup() {
  const home = await realpath(await mkdtemp(join(tmpdir(), 'kun-quarantine-')))
  fixtures.push(home)
  const root = join(home, 'worktrees', 'tasks'), repo = join(home, 'project')
  const trashRoot = join(home, 'trash', 'storage-cleanup')
  await mkdir(repo)
  await git(repo, ['init', '-b', 'main'])
  await writeFile(join(repo, '.gitignore'), '__pycache__/\n')
  await writeFile(join(repo, 'a.py'), 'pass')
  await git(repo, ['add', '.'])
  await git(repo, ['-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.test', 'commit', '--no-gpg-sign', '-m', 'fixture'])
  const workspaceId = 'tws_fixture01', branch = 'kun/fixture'
  const path = expectedReclaimWorktreePath(root, repo, workspaceId)
  await mkdir(dirname(path), { recursive: true })
  await git(repo, ['worktree', 'add', '-b', branch, path])
  const record = { path, workspaceId, branch, sourceRoot: repo, repositoryRoot: repo, isolation: 'worktree',
    state: 'ready', baseRevision: await line(repo, ['rev-parse', 'HEAD']) } as TaskWorkspaceRecord
  record.reclaimGitIdentity = TaskWorkspaceReclaimGitIdentitySchema.parse(await captureReclaimGitIdentity(record, { worktreeRoot: root }))
  const cache = join(path, '__pycache__')
  await mkdir(cache)
  const file = 'a.cpython-311.pyc'
  await writeFile(join(cache, file), Buffer.from([167, 13, 13, 10, ...Array(12).fill(0), 227]))
  const now = Date.now() + 10 * 86_400_000
  const [item] = await inspectResidue(record, root, now)
  expect(item?.kind).toBe('cache')
  const move = (check = async () => true) => workspaceWriteMutexContext.run({ resource: repo,
    signal: new AbortController().signal, withCommit: operation => operation(), assertCurrent: async () => {}
  }, () => quarantineResidue(root, item!, record, now, check))
  const trash = new StorageTrash(trashRoot, () => new Date(now + 10 * 86_400_000))
  return { cache, home, path, repo, branch, trash, trashRoot, file, move }
}

describe('workspace journal across runtime and desktop', () => {
  it('detects a user file added during the last idle check before the move', async () => {
    const { cache, move, trash } = await setup()
    const note = join(cache, 'new-user-note.txt')
    await expect(move(async () => { await writeFile(note, 'new'); return true })).rejects.toThrow(/changed/)
    expect(await readFile(note, 'utf8')).toBe('new')
    expect((await trash.summary()).entries).toBe(0)
  })

  it('rolls back a late write observed only after the rename', async () => {
    const { cache, move, trash } = await setup()
    intercept.afterMove = target => writeFile(join(target, 'late'), 'keep')
    await expect(move()).rejects.toThrow(/restored/)
    expect(await readFile(join(cache, 'late'), 'utf8')).toBe('keep')
    expect((await trash.summary()).entries).toBe(0)
  })

  it('protects a failed rollback on restart, including against purge and empty, and recovers elsewhere', async () => {
    const { cache, move, home, trash, trashRoot } = await setup()
    intercept.afterMove = async target => {
      await writeFile(join(target, 'late'), 'keep')
      await mkdir(cache)
      await writeFile(join(cache, 'other'), 'replacement')
    }
    await expect(move()).rejects.toThrow(/protected/)
    expect(await trash.purgeExpired()).toBe(0)
    await trash.empty()
    const reopened = new StorageTrash(trashRoot)
    const { runs } = await reopened.summary()
    expect(runs).toMatchObject([{ original: cache, protected: true }])
    expect(await reopened.restore(runs[0]!.runId)).toMatchObject({ restored: 0, kept: 1 })
    expect(await reopened.restore(runs[0]!.runId, home)).toMatchObject({ restored: 1 })
    expect(await readFile(join(home, 'recovered-__pycache__', 'late'), 'utf8')).toBe('keep')
    expect(await readFile(join(cache, 'other'), 'utf8')).toBe('replacement')
  })

  it('recovers a crash between rename and commit to the same verified Git checkout', async () => {
    const { cache, file, move, trash, trashRoot } = await setup()
    await move()
    const [run] = (await trash.summary()).runs
    expect(run?.protected).toBe(false)
    const dir = join(trashRoot, run!.runId)
    await rename(join(dir, 'manifest.json'), join(dir, 'manifest.pending'))
    expect(await trash.purgeExpired()).toBe(0)
    expect(await trash.restore(run!.runId)).toMatchObject({ restored: 1, kept: 0 })
    expect(await readdir(cache)).toEqual([file])
  })

  it('never recreates a removed checkout or restores over a new checkout at the same address', async () => {
    const { home, path, repo, branch, move, trash } = await setup()
    await move()
    const [run] = (await trash.summary()).runs
    await git(repo, ['worktree', 'remove', path])
    expect(await trash.restore(run!.runId)).toMatchObject({ restored: 0, kept: 1 })
    await expect(lstat(path)).rejects.toMatchObject({ code: 'ENOENT' })
    await git(repo, ['worktree', 'add', path, branch])
    expect(await trash.restore(run!.runId)).toMatchObject({ restored: 0, kept: 1 })
    expect(await trash.restore(run!.runId, home)).toMatchObject({ restored: 1 })
  })

  it('revalidates a finalized entry before expiry rather than trusting the original seal', async () => {
    const { move, trash, trashRoot } = await setup()
    await move()
    const [run] = (await trash.summary()).runs
    await writeFile(join(trashRoot, run!.runId, 'entry', 'later'), 'new')
    expect(await trash.purgeExpired()).toBe(0)
    expect((await trash.summary()).runs).toMatchObject([{ protected: true }])
  })
})
