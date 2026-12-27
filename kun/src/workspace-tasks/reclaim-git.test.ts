import { chmod, lstat, mkdir, mkdtemp, readFile, realpath, rename, rm, symlink, unlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { git, line, type ReclaimGitRecord } from './reclaim-git-identity.js'
import { digest } from './reclaim-git-tree.js'
import { workspaceWriteMutexContext } from './workspace-git.js'
import {
  captureReclaimGitEnvironment, captureReclaimGitIdentity, collectDeliveryEvidence, collectNoChangeReclaimEvidence,
  evaluateReclaimGit, executeReclaimGit, expectedReclaimWorktreePath, type ReclaimGitOptions
} from './reclaim-git.js'

const fixtures: string[] = []
afterEach(async () => {
  for (const fixture of fixtures.splice(0)) await rm(fixture, { recursive: true })
})

async function fixture() {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'kun-reclaim-git-test-')))
  fixtures.push(root)
  const repo = join(root, 'source'), worktreeRoot = join(root, 'checkouts')
  await mkdir(repo)
  await mkdir(worktreeRoot)
  await git(repo, ['init', '-b', 'main'])
  await git(repo, ['config', 'user.name', 'Kun Test'])
  await git(repo, ['config', 'user.email', 'kun@example.test'])
  await git(repo, ['config', 'commit.gpgSign', 'false'])
  await writeFile(join(repo, 'a.txt'), 'base a\n')
  await writeFile(join(repo, 'b.txt'), 'base b\n')
  await writeFile(join(repo, '.gitignore'), 'cache/\nshared\ncopy.txt\n')
  await git(repo, ['add', '.'])
  await git(repo, ['commit', '-m', 'baseline'])
  const base = await line(repo, ['rev-parse', 'HEAD'])
  const workspaceId = 'tws_reclaim01', branch = 'kun/task-reclaim01'
  const path = expectedReclaimWorktreePath(worktreeRoot, repo, workspaceId)
  await mkdir(dirname(path))
  await git(repo, ['worktree', 'add', '-b', branch, path, base])
  const opts = { worktreeRoot, mode: 'reclaim' } as const satisfies ReclaimGitOptions
  const record: ReclaimGitRecord = { workspaceId, branch, path, sourceRoot: repo, repositoryRoot: repo, isolation: 'worktree', baseRevision: base, state: 'ready' }
  record.reclaimGitIdentity = await captureReclaimGitIdentity(record, opts)
  return { root, repo, base, path, branch, record, opts }
}

type Fixture = Awaited<ReturnType<typeof fixture>>
async function noChange(x: Fixture, report?: string) {
  x.record.deliveryEvidence = await collectNoChangeReclaimEvidence(x.record, x.opts, report)
}
async function applied(x: Fixture) {
  await git(x.path, ['add', '-A'])
  const patch = (await git(x.path, ['diff', '--cached', '--binary', '--no-ext-diff', x.base])).bytes
  if (patch.length) await git(x.repo, ['apply', '--index', '-'], { input: patch })
  x.record.state = 'integrated'
  x.record.delivery = { mode: 'apply-patch', baseRevision: x.base, patchDigest: digest(patch) }
  x.record.deliveryEvidence = await collectDeliveryEvidence(x.record, 'apply-patch', x.opts)
}
async function merged(x: Fixture) {
  await writeFile(join(x.path, 'a.txt'), 'merged a\n')
  await git(x.path, ['commit', '-am', 'merged'])
  const head = await line(x.path, ['rev-parse', 'HEAD'])
  await git(x.repo, ['merge', '--ff-only', x.branch])
  x.record.state = 'integrated'
  x.record.delivery = { mode: 'merge-branch', baseRevision: x.base, headRevision: head, targetRef: 'refs/heads/main' }
  x.record.deliveryEvidence = await collectDeliveryEvidence(x.record, 'merge-branch', x.opts)
}
async function safe(x: Fixture) {
  const evaluation = await evaluateReclaimGit(x.record, x.opts)
  expect(evaluation.classification, evaluation.reason).toBe('safe')
  return evaluation
}
async function blocked(x: Fixture) {
  const evaluation = await evaluateReclaimGit(x.record, x.opts)
  expect(evaluation.classification, evaluation.reason).toBe('attention')
  expect((await lstat(x.path)).isDirectory()).toBe(true)
}

const timeout = 30_000

describe('production Git reclamation using isolated temporary repositories', () => {
  it('does not infer a zero result from a clean checkout', async () => blocked(await fixture()), timeout)
  it('does not backfill a missing allocation identity', async () => {
    const x = await fixture(); await noChange(x)
    delete x.record.reclaimGitIdentity
    await blocked(x)
  }, timeout)
  it('proves a zero result, preserves its branch, and positively reconciles absence', async () => {
    const x = await fixture(); await noChange(x)
    const confirmation = await safe(x)
    const journal = { ...x.record, reclamation: { status: 'reclaiming', branchTip: x.base } }
    expect(await executeReclaimGit(journal, confirmation, x.opts)).toMatchObject({ branchKept: true })
    expect(await evaluateReclaimGit(journal, x.opts)).toMatchObject({ classification: 'safe', absent: true, branchKept: true })
    expect(await evaluateReclaimGit(x.record, x.opts)).toMatchObject({ classification: 'attention' })
  }, timeout)
  it('rejects directory absence when Git still registers it', async () => {
    const x = await fixture(); await noChange(x)
    await rename(x.path, `${x.path}.moved`)
    expect(await evaluateReclaimGit({ ...x.record, reclamation: { status: 'reclaiming' } }, x.opts)).toMatchObject({ classification: 'attention' })
  }, timeout)
  it('rejects the source checkout', async () => {
    const x = await fixture(); await noChange(x)
    expect(await evaluateReclaimGit({ ...x.record, path: x.repo }, x.opts)).toMatchObject({ classification: 'attention' })
  }, timeout)
  it('rejects a same-branch replacement worktree', async () => {
    const x = await fixture(); await noChange(x)
    await git(x.repo, ['worktree', 'remove', x.path])
    await git(x.repo, ['worktree', 'add', x.path, x.branch])
    await blocked(x)
  }, timeout)
  it('rejects a path alias', async () => {
    const x = await fixture(); await noChange(x)
    await rename(x.path, `${x.path}.moved`)
    await symlink(`${x.path}.moved`, x.path, 'junction')
    expect(await evaluateReclaimGit(x.record, x.opts)).toMatchObject({ classification: 'attention' })
  }, timeout)
  it('rejects a locked worktree', async () => {
    const x = await fixture(); await noChange(x)
    await git(x.repo, ['worktree', 'lock', '--reason', 'hold', x.path]); await blocked(x)
  }, timeout)
  it('rejects rebase administration state', async () => {
    const x = await fixture(); await noChange(x)
    await mkdir(join(x.record.reclaimGitIdentity!.gitDir, 'rebase-merge')); await blocked(x)
  }, timeout)
  it('rejects a detached task HEAD', async () => {
    const x = await fixture(); await noChange(x)
    await git(x.path, ['checkout', '--detach', x.base]); await blocked(x)
  }, timeout)
  it('rejects unstaged data even with assume-unchanged', async () => {
    const x = await fixture(); await noChange(x)
    await git(x.path, ['update-index', '--assume-unchanged', 'a.txt'])
    await writeFile(join(x.path, 'a.txt'), 'do not lose\n'); await blocked(x)
  }, timeout)
  it('rejects a new untracked report', async () => {
    const x = await fixture(); await noChange(x)
    await writeFile(join(x.path, 'report.md'), '# Findings\n'); await blocked(x)
  }, timeout)
  it('rejects a new ignored entry after approval', async () => {
    const x = await fixture(); await noChange(x)
    const confirmation = await safe(x)
    await mkdir(join(x.path, 'cache')); await writeFile(join(x.path, 'cache', 'only-copy'), 'data')
    await expect(executeReclaimGit(x.record, confirmation, x.opts)).rejects.toThrow()
    await blocked(x)
  }, timeout)
  it('rejects an ignored nested Git repository', async () => {
    const x = await fixture(); await noChange(x)
    await mkdir(join(x.path, 'cache')); await git(join(x.path, 'cache'), ['init']); await blocked(x)
  }, timeout)
  it('accepts known initialization links without traversing the source', async () => {
    const x = await fixture()
    await mkdir(join(x.repo, 'shared')); await writeFile(join(x.repo, 'shared', 'preserve'), 'source')
    await symlink(join(x.repo, 'shared'), join(x.path, 'shared'), 'junction')
    x.record.environmentFill = { shared: ['shared'], copied: [] }
    await noChange(x)
    await executeReclaimGit(x.record, await safe(x), x.opts)
    expect(await readFile(join(x.repo, 'shared', 'preserve'), 'utf8')).toBe('source')
  }, timeout)
  it('preserves an unverifiable initialization copy', async () => {
    const x = await fixture(); await noChange(x)
    x.record.environmentFill = { shared: [], copied: ['copy.txt'] }
    await writeFile(join(x.path, 'copy.txt'), 'unknown'); await blocked(x)
  }, timeout)
  it('verifies initialization copies and blocks subsequent edits', async () => {
    const x = await fixture()
    x.record.environmentFill = { shared: [], copied: ['copy.txt'] }
    await writeFile(join(x.path, 'copy.txt'), 'initial')
    x.record.reclaimGitEnvironment = await captureReclaimGitEnvironment(x.record, x.opts)
    await noChange(x); await safe(x)
    await writeFile(join(x.path, 'copy.txt'), 'new'); await blocked(x)
  }, timeout)
  it('recognizes a durable external research report and blocks if it changes', async () => {
    const x = await fixture()
    const report = join(x.root, 'report.md')
    await writeFile(report, '# Durable findings\n'); await noChange(x, report); await safe(x)
    await writeFile(report, '# Changed findings\n'); await blocked(x)
  }, timeout)
  it('rejects a report inside the worktree', async () => {
    const x = await fixture()
    await expect(noChange(x, join(x.path, 'a.txt'))).rejects.toThrow()
  }, timeout)
  it('retains even a verified merged branch by default', async () => {
    const x = await fixture(); await merged(x)
    expect(await executeReclaimGit(x.record, await safe(x), x.opts)).toMatchObject({ branchKept: true })
    expect(await line(x.repo, ['rev-parse', x.branch])).toBe(await line(x.repo, ['rev-parse', 'HEAD']))
  }, timeout)
  it('deletes only an explicitly selected merged task branch when the verified target contains it', async () => {
    const x = await fixture(); await merged(x)
    await git(x.repo, ['branch', 'keep-me'])
    expect(await executeReclaimGit(x.record, await safe(x), { ...x.opts, deleteMergedBranch: true })).toEqual({ branchKept: false })
    expect((await git(x.repo, ['branch', '--list', x.branch])).text).toBe('')
    expect((await git(x.repo, ['branch', '--list', 'keep-me'])).text).toContain('keep-me')
    expect(await readFile(join(x.repo, 'a.txt'), 'utf8')).toBe('merged a\n')
  }, timeout)
  it('blocks a merge receipt after target history no longer contains the tip', async () => {
    const x = await fixture(); await merged(x)
    const head = await line(x.repo, ['rev-parse', 'HEAD'])
    await git(x.repo, ['update-ref', 'refs/heads/main', x.base, head]); await blocked(x)
  }, timeout)
  it('proves binary bytes, deletion and executable mode; preview leaves index, HEAD and refs untouched', async () => {
    const x = await fixture()
    await writeFile(join(x.path, 'a.txt'), Buffer.from([0, 255, 127, 42]))
    if (process.platform !== 'win32') await chmod(join(x.path, 'a.txt'), 0o755)
    await unlink(join(x.path, 'b.txt')); await applied(x)
    const index = join(x.record.reclaimGitIdentity!.gitDir, 'index')
    const original = await readFile(index)
    const refs = (await git(x.repo, ['show-ref'])).text
    const first = await safe(x)
    expect((await safe(x)).fingerprint).toBe(first.fingerprint)
    expect(await readFile(index)).toEqual(original)
    expect((await git(x.repo, ['show-ref'])).text).toBe(refs)
    expect(await executeReclaimGit(x.record, first, x.opts)).toMatchObject({ branchKept: true })
    expect(await line(x.repo, ['rev-parse', `${x.branch}^`])).toBe(x.base)
    expect((await git(x.repo, ['show', `${x.branch}:a.txt`])).bytes).toEqual(Buffer.from([0, 255, 127, 42]))
    await expect(lstat(join(x.repo, 'b.txt'))).rejects.toMatchObject({ code: 'ENOENT' })
  }, timeout)
  it('reconciles an interrupted snapshot using the original journal tip', async () => {
    const x = await fixture(); await writeFile(join(x.path, 'a.txt'), 'delivered\n'); await applied(x)
    const preview = await safe(x)
    const journal = { ...x.record, reclamation: { status: 'reclaiming', branchTip: x.base } }
    const context = {
      resource: x.repo, signal: new AbortController().signal,
      withCommit: <T>(operation: () => Promise<T>) => operation(),
      assertCurrent: async () => {
        if (await line(x.path, ['rev-parse', 'HEAD']) !== x.base) throw new Error('interrupted after CAS')
      }
    }
    await expect(workspaceWriteMutexContext.run(context, () => executeReclaimGit(journal, preview, x.opts))).rejects.toThrow('interrupted after CAS')
    expect((await lstat(x.path)).isDirectory()).toBe(true)
    const recovery = await evaluateReclaimGit(journal, x.opts)
    expect(recovery, recovery.reason).toMatchObject({ classification: 'safe', branchTip: x.base })
    expect(await executeReclaimGit(journal, recovery, x.opts)).toMatchObject({ branchKept: true })
  }, timeout)
  it('accepts an explicitly applied empty patch, without fabricating a commit', async () => {
    const x = await fixture(); await applied(x)
    expect(x.record.deliveryEvidence).toMatchObject({ kind: 'apply-patch', patchDigest: digest('') })
    expect(await executeReclaimGit(x.record, await safe(x), { ...x.opts, deleteMergedBranch: true })).toMatchObject({ branchKept: true })
    expect(await line(x.repo, ['rev-parse', 'HEAD'])).toBe(x.base)
  }, timeout)
  it('blocks changed delivered target disk content', async () => {
    const x = await fixture(); await writeFile(join(x.path, 'a.txt'), 'delivered\n'); await applied(x); await safe(x)
    await writeFile(join(x.repo, 'a.txt'), 'new target work\n'); await blocked(x)
  }, timeout)
  it('blocks changed delivered target index content', async () => {
    const x = await fixture(); await writeFile(join(x.path, 'a.txt'), 'delivered\n'); await applied(x); await safe(x)
    await git(x.repo, ['restore', '--staged', 'a.txt']); await blocked(x)
  }, timeout)
  it('blocks an extra staged path even if the target has matching bytes', async () => {
    const x = await fixture(); await writeFile(join(x.path, 'a.txt'), 'delivered\n'); await applied(x); await safe(x)
    for (const cwd of [x.path, x.repo]) {
      await writeFile(join(cwd, 'b.txt'), 'extra, not delivered\n')
      await git(cwd, ['add', 'b.txt'])
    }
    await blocked(x)
  }, timeout)
  it('allows unrelated target work without touching it', async () => {
    const x = await fixture(); await writeFile(join(x.path, 'a.txt'), 'delivered\n'); await applied(x); await safe(x)
    await writeFile(join(x.repo, 'b.txt'), 'unrelated target edit\n')
    await executeReclaimGit(x.record, await safe(x), x.opts)
    expect(await readFile(join(x.repo, 'b.txt'), 'utf8')).toBe('unrelated target edit\n')
  }, timeout)
  it('a patch does not prove a unique commit was retained', async () => {
    const x = await fixture(); await git(x.path, ['commit', '--allow-empty', '-m', 'unique intent']); await applied(x)
    expect(x.record.deliveryEvidence).toBeUndefined(); await blocked(x)
  }, timeout)
  it('explicit discard preserves the branch and cannot reuse a reclaim preview', async () => {
    const x = await fixture(); await noChange(x)
    const opts = { ...x.opts, mode: 'discard' } as const
    await expect(executeReclaimGit(x.record, await safe(x), opts)).rejects.toThrow('preview expired')
    delete x.record.deliveryEvidence
    const preview = await evaluateReclaimGit(x.record, opts)
    expect(preview.classification, preview.reason).toBe('safe')
    expect(await executeReclaimGit(x.record, preview, opts)).toMatchObject({ branchKept: true })
  }, timeout)
  it('explicit discard still blocks unique commits', async () => {
    const x = await fixture(); await git(x.path, ['commit', '--allow-empty', '-m', 'only copy'])
    expect(await evaluateReclaimGit(x.record, { ...x.opts, mode: 'discard' })).toMatchObject({ classification: 'attention' })
  }, timeout)
})
