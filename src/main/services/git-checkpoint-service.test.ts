import '../../../kun/tests/support/disk-space-test-support'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { execFileSync } from 'node:child_process'
import { mkdtemp, mkdir, readFile, realpath, rm, stat, symlink, utimes, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, normalize } from 'node:path'
import {
  cleanupUnusedGitCheckpoints,
  cleanupUnusedGitCheckpointsIfDue,
  createGitCheckpoint,
  restoreGitCheckpoint,
  testResolvePathWithinRepository
} from './git-checkpoint-service'

let sandbox = ''
let repoRoot = ''
let dataDir = ''

beforeEach(async () => {
  sandbox = await mkdtemp(join(tmpdir(), 'kun-git-checkpoint-'))
  repoRoot = join(sandbox, 'repo')
  dataDir = join(sandbox, 'data')
  execFileSync('git', ['init', '-b', 'main', repoRoot], { stdio: 'pipe' })
  execFileSync('git', ['-C', repoRoot, 'config', 'user.email', 'test@example.com'], { stdio: 'pipe' })
  execFileSync('git', ['-C', repoRoot, 'config', 'user.name', 'Test'], { stdio: 'pipe' })
  execFileSync('git', ['-C', repoRoot, 'config', 'core.autocrlf', 'false'], { stdio: 'pipe' })
  execFileSync('git', ['-C', repoRoot, 'config', 'core.eol', 'lf'], { stdio: 'pipe' })
  await writeFile(join(repoRoot, 'tracked.txt'), 'base\n')
  await writeFile(join(repoRoot, 'staged.txt'), 'staged base\n')
  execFileSync('git', ['-C', repoRoot, 'add', '.'], { stdio: 'pipe' })
  execFileSync('git', ['-C', repoRoot, 'commit', '-m', 'init'], { stdio: 'pipe' })
})

afterEach(async () => {
  if (!sandbox) return
  await rm(sandbox, { recursive: true, force: true })
  sandbox = ''
  repoRoot = ''
  dataDir = ''
})

describe('git checkpoint service', () => {
  it('creates and restores a checkpoint before the repository has its first commit', async () => {
    const unbornRepo = join(sandbox, 'unborn-repo')
    execFileSync('git', ['init', '-b', 'main', unbornRepo], { stdio: 'pipe' })
    execFileSync('git', ['-C', unbornRepo, 'config', 'user.email', 'test@example.com'], { stdio: 'pipe' })
    execFileSync('git', ['-C', unbornRepo, 'config', 'user.name', 'Test'], { stdio: 'pipe' })
    execFileSync('git', ['-C', unbornRepo, 'config', 'core.autocrlf', 'false'], { stdio: 'pipe' })
    execFileSync('git', ['-C', unbornRepo, 'config', 'core.eol', 'lf'], { stdio: 'pipe' })

    await writeFile(join(unbornRepo, 'staged.txt'), 'staged checkpoint\n')
    execFileSync('git', ['-C', unbornRepo, 'add', 'staged.txt'], { stdio: 'pipe' })
    await writeFile(join(unbornRepo, 'staged.txt'), 'unstaged checkpoint\n')
    await writeFile(join(unbornRepo, 'untracked.txt'), 'untracked checkpoint\n')

    const checkpoint = await createGitCheckpoint({
      dataDir,
      workspaceRoot: unbornRepo,
      threadId: 'thr_unborn'
    })
    expect(checkpoint.ok).toBe(true)
    if (!checkpoint.ok) throw new Error(checkpoint.message)
    expect(checkpoint.head).toBeNull()
    expect(checkpoint.currentBranch).toBe('main')

    const checkpointDir = join(dataDir, 'git-checkpoints', checkpoint.checkpointId)
    await expect(stat(join(checkpointDir, 'head.bundle'))).rejects.toThrow()
    const metadata = JSON.parse(await readFile(join(checkpointDir, 'metadata.json'), 'utf-8')) as { head: string | null }
    expect(metadata.head).toBeNull()

    await writeFile(join(unbornRepo, 'later.txt'), 'created after checkpoint\n')
    execFileSync('git', ['-C', unbornRepo, 'add', '.'], { stdio: 'pipe' })
    execFileSync('git', ['-C', unbornRepo, 'commit', '-m', 'after checkpoint'], { stdio: 'pipe' })
    execFileSync('git', ['-C', unbornRepo, 'switch', '-c', 'later-work'], { stdio: 'pipe' })
    await writeFile(join(unbornRepo, 'later-work.txt'), 'later branch\n')
    execFileSync('git', ['-C', unbornRepo, 'add', 'later-work.txt'], { stdio: 'pipe' })
    execFileSync('git', ['-C', unbornRepo, 'commit', '-m', 'later work'], { stdio: 'pipe' })

    const restored = await restoreGitCheckpoint({ dataDir, checkpointId: checkpoint.checkpointId })
    expect(restored.ok).toBe(true)
    if (!restored.ok) throw new Error(restored.message)
    expect(restored.head).toBeNull()
    expect(restored.currentBranch).toBe('main')
    expect(execFileSync('git', ['-C', unbornRepo, 'branch', '--show-current'], { encoding: 'utf-8' }).trim()).toBe('main')
    expect(() => execFileSync('git', ['-C', unbornRepo, 'rev-parse', '--verify', '--quiet', 'HEAD'], { stdio: 'pipe' })).toThrow()
    expect(await readFile(join(unbornRepo, 'staged.txt'), 'utf-8')).toBe('unstaged checkpoint\n')
    expect(await readFile(join(unbornRepo, 'untracked.txt'), 'utf-8')).toBe('untracked checkpoint\n')
    await expect(stat(join(unbornRepo, 'later.txt'))).rejects.toThrow()
    await expect(stat(join(unbornRepo, 'later-work.txt'))).rejects.toThrow()
    expect(execFileSync('git', ['-C', unbornRepo, 'status', '--porcelain=v1'], { encoding: 'utf-8' })
      .trim().split('\n').sort()).toEqual(['AM staged.txt', '?? untracked.txt'].sort())
  })

  it('stores checkpoint heads outside visible git refs', async () => {
    const checkpoint = await createGitCheckpoint({
      dataDir,
      workspaceRoot: repoRoot,
      threadId: 'thr_1'
    })
    expect(checkpoint.ok).toBe(true)
    if (!checkpoint.ok) throw new Error(checkpoint.message)

    const checkpointDir = join(dataDir, 'git-checkpoints', checkpoint.checkpointId)
    const metadata = JSON.parse(await readFile(join(checkpointDir, 'metadata.json'), 'utf-8')) as {
      checkpointRef?: string
    }
    expect(metadata.checkpointRef).toBeUndefined()
    await expect(stat(join(checkpointDir, 'head.bundle'))).resolves.toBeTruthy()

    const refs = execFileSync('git', ['-C', repoRoot, 'show-ref'], { encoding: 'utf-8' })
    expect(refs).not.toContain('refs/kun/checkpoints')
  })

  it('writes a checkpoint manifest with canonical thread and workspace identity', async () => {
    const checkpoint = await createGitCheckpoint({
      dataDir,
      workspaceRoot: repoRoot,
      threadId: 'thr_manifest'
    })
    expect(checkpoint.ok).toBe(true)
    if (!checkpoint.ok) throw new Error(checkpoint.message)

    const manifest = JSON.parse(
      await readFile(join(dataDir, 'git-checkpoints', checkpoint.checkpointId, 'manifest.json'), 'utf-8')
    ) as {
      version: number
      checkpointId: string
      threadId: string
      repositoryRootCanonical: string
      workspaceRootCanonical?: string
    }

    const repoRootCanonical = normalize(await realpath(repoRoot))

    expect(manifest).toMatchObject({
      version: 1,
      checkpointId: checkpoint.checkpointId,
      threadId: 'thr_manifest',
      repositoryRootCanonical: repoRootCanonical,
      workspaceRootCanonical: repoRootCanonical
    })
  })

  it('restores staged, unstaged, and untracked files to the checkpoint state', async () => {
    await writeFile(join(repoRoot, 'tracked.txt'), 'checkpoint unstaged\n')
    await writeFile(join(repoRoot, 'staged.txt'), 'checkpoint staged\n')
    execFileSync('git', ['-C', repoRoot, 'add', 'staged.txt'], { stdio: 'pipe' })
    await writeFile(join(repoRoot, 'untracked.txt'), 'checkpoint untracked\n')

    const checkpoint = await createGitCheckpoint({
      dataDir,
      workspaceRoot: repoRoot,
      threadId: 'thr_1'
    })
    expect(checkpoint.ok).toBe(true)
    if (!checkpoint.ok) throw new Error(checkpoint.message)

    await writeFile(join(repoRoot, 'tracked.txt'), 'agent changed\n')
    await writeFile(join(repoRoot, 'staged.txt'), 'agent staged changed\n')
    execFileSync('git', ['-C', repoRoot, 'add', 'tracked.txt', 'staged.txt'], { stdio: 'pipe' })
    await writeFile(join(repoRoot, 'untracked.txt'), 'agent changed untracked\n')
    await writeFile(join(repoRoot, 'agent-new.txt'), 'agent new\n')

    const restored = await restoreGitCheckpoint({
      dataDir,
      checkpointId: checkpoint.checkpointId
    })
    expect(restored.ok).toBe(true)
    if (!restored.ok) throw new Error(restored.message)

    expect(await readFile(join(repoRoot, 'tracked.txt'), 'utf-8')).toBe('checkpoint unstaged\n')
    expect(await readFile(join(repoRoot, 'staged.txt'), 'utf-8')).toBe('checkpoint staged\n')
    expect(await readFile(join(repoRoot, 'untracked.txt'), 'utf-8')).toBe('checkpoint untracked\n')
    expect(execFileSync('git', ['-C', repoRoot, 'status', '--porcelain=v1'], { encoding: 'utf-8' })
      .split('\n')
      .filter(Boolean)
      .sort()).toEqual([' M tracked.txt', 'M  staged.txt', '?? untracked.txt'].sort())
  })

  it('rolls back commits created after the checkpoint', async () => {
    const checkpoint = await createGitCheckpoint({
      dataDir,
      workspaceRoot: repoRoot,
      threadId: 'thr_1'
    })
    expect(checkpoint.ok).toBe(true)
    if (!checkpoint.ok) throw new Error(checkpoint.message)

    await writeFile(join(repoRoot, 'tracked.txt'), 'committed by agent\n')
    execFileSync('git', ['-C', repoRoot, 'add', 'tracked.txt'], { stdio: 'pipe' })
    execFileSync('git', ['-C', repoRoot, 'commit', '-m', 'agent commit'], { stdio: 'pipe' })
    await writeFile(join(repoRoot, 'after-commit.txt'), 'uncommitted after commit\n')

    const restored = await restoreGitCheckpoint({
      dataDir,
      checkpointId: checkpoint.checkpointId
    })
    expect(restored.ok).toBe(true)
    if (!restored.ok) throw new Error(restored.message)

    expect(await readFile(join(repoRoot, 'tracked.txt'), 'utf-8')).toBe('base\n')
    expect(restored.rescueCheckpointId).toMatch(/^gcp_/)
    expect(execFileSync('git', ['-C', repoRoot, 'rev-parse', 'HEAD'], { encoding: 'utf-8' }).trim()).toBe(
      checkpoint.head
    )
    expect(execFileSync('git', ['-C', repoRoot, 'status', '--porcelain=v1'], { encoding: 'utf-8' }).trim()).toBe('')
  })

  it('restores from the head bundle when the checkpoint commit was pruned', async () => {
    const checkpoint = await createGitCheckpoint({
      dataDir,
      workspaceRoot: repoRoot,
      threadId: 'thr_1'
    })
    expect(checkpoint.ok).toBe(true)
    if (!checkpoint.ok) throw new Error(checkpoint.message)

    execFileSync('git', ['-C', repoRoot, 'checkout', '--orphan', 'replacement'], { stdio: 'pipe' })
    execFileSync('git', ['-C', repoRoot, 'rm', '-rf', '.'], { stdio: 'pipe' })
    await writeFile(join(repoRoot, 'tracked.txt'), 'replacement\n')
    execFileSync('git', ['-C', repoRoot, 'add', 'tracked.txt'], { stdio: 'pipe' })
    execFileSync('git', ['-C', repoRoot, 'commit', '-m', 'replacement'], { stdio: 'pipe' })
    execFileSync('git', ['-C', repoRoot, 'branch', '-D', 'main'], { stdio: 'pipe' })
    execFileSync('git', ['-C', repoRoot, 'branch', '-m', 'main'], { stdio: 'pipe' })
    execFileSync('git', ['-C', repoRoot, 'reflog', 'expire', '--expire=now', '--all'], { stdio: 'pipe' })
    execFileSync('git', ['-C', repoRoot, 'gc', '--prune=now'], { stdio: 'pipe' })

    expect(() => execFileSync('git', ['-C', repoRoot, 'cat-file', '-e', `${checkpoint.head}^{commit}`], {
      stdio: 'pipe'
    })).toThrow()

    const restored = await restoreGitCheckpoint({
      dataDir,
      checkpointId: checkpoint.checkpointId
    })
    expect(restored.ok).toBe(true)
    if (!restored.ok) throw new Error(restored.message)

    expect(await readFile(join(repoRoot, 'tracked.txt'), 'utf-8')).toBe('base\n')
    expect(execFileSync('git', ['-C', repoRoot, 'rev-parse', 'HEAD'], { encoding: 'utf-8' }).trim()).toBe(
      checkpoint.head
    )
    const refs = execFileSync('git', ['-C', repoRoot, 'show-ref'], { encoding: 'utf-8' })
    expect(refs).not.toContain('refs/kun/checkpoints')
  })

  it('refuses to restore when a tampered checkpoint smuggles a path-traversal untracked entry', async () => {
    // Build a legitimate checkpoint, then rewrite its metadata.json so an
    // untracked entry escapes the repository root (`../escape.txt`). The restore
    // must reject the traversal rather than copying the file outside the repo.
    const checkpoint = await createGitCheckpoint({
      dataDir,
      workspaceRoot: repoRoot,
      threadId: 'thr_traversal'
    })
    expect(checkpoint.ok).toBe(true)
    if (!checkpoint.ok) throw new Error(checkpoint.message)

    const checkpointDir = join(dataDir, 'git-checkpoints', checkpoint.checkpointId)
    const metadataPath = join(checkpointDir, 'metadata.json')
    const metadata = JSON.parse(await readFile(metadataPath, 'utf-8')) as {
      untrackedFiles: string[]
      [key: string]: unknown
    }
    metadata.untrackedFiles = ['../escape.txt']
    await writeFile(metadataPath, JSON.stringify(metadata, null, 2), 'utf-8')

    // Plant a payload at the smuggled source location inside the checkpoint
    // untracked dir so the existence check would succeed without the guard.
    const smuggledSource = join(checkpointDir, 'untracked', '..', 'escape.txt')
    await writeFile(smuggledSource, 'escaped payload\n')

    // The destination the traversal would write to, OUTSIDE the repo.
    const escapeTarget = join(repoRoot, '..', 'escape.txt')

    const restored = await restoreGitCheckpoint({
      dataDir,
      checkpointId: checkpoint.checkpointId
    })
    expect(restored.ok).toBe(false)
    if (restored.ok) throw new Error('expected restore to be refused')
    expect(restored.reason).toBe('error')
    expect(restored.message).toMatch(/escapes the repository root/)

    // Nothing must have been written outside the repository.
    await expect(stat(escapeTarget)).rejects.toThrow()
  })

  it('refuses to restore when a tampered checkpoint smuggles an absolute untracked path', async () => {
    const checkpoint = await createGitCheckpoint({
      dataDir,
      workspaceRoot: repoRoot,
      threadId: 'thr_absolute'
    })
    expect(checkpoint.ok).toBe(true)
    if (!checkpoint.ok) throw new Error(checkpoint.message)

    const checkpointDir = join(dataDir, 'git-checkpoints', checkpoint.checkpointId)
    const metadataPath = join(checkpointDir, 'metadata.json')
    const metadata = JSON.parse(await readFile(metadataPath, 'utf-8')) as {
      untrackedFiles: string[]
      [key: string]: unknown
    }
    metadata.untrackedFiles = ['/tmp/escape-absolute.txt']
    await writeFile(metadataPath, JSON.stringify(metadata, null, 2), 'utf-8')

    const restored = await restoreGitCheckpoint({
      dataDir,
      checkpointId: checkpoint.checkpointId
    })
    expect(restored.ok).toBe(false)
    if (restored.ok) throw new Error('expected restore to be refused')
    expect(restored.reason).toBe('error')
    expect(restored.message).toMatch(/invalid untracked path|escapes the repository root/)
  })

  it('resolvePathWithinRepository rejects a path that escapes via an in-repo symlink', async () => {
    // An in-repo symlink `repo/link -> /outside` makes the relative path
    // `link/payload.txt` lexically contained (target startsWith repo+sep), but
    // cp() would follow the link and write OUTSIDE the repo. The helper must
    // resolve the target's real path (walking up to the existing symlink dir)
    // and reject the escape. This is the regression for the symlink-anchored
    // traversal that a lexical-only check misses.
    const outsideDir = join(sandbox, 'outside')
    await mkdir(outsideDir, { recursive: true })
    await symlink(outsideDir, join(repoRoot, 'link'), process.platform === 'win32' ? 'junction' : 'dir')

    await expect(
      testResolvePathWithinRepository(repoRoot, 'link/payload.txt')
    ).rejects.toThrow(/escapes the repository root/)
    // And nothing should have been created outside the repo.
    await expect(stat(join(outsideDir, 'payload.txt'))).rejects.toThrow()
  })

  it('resolvePathWithinRepository accepts a legitimate path inside the repo', async () => {
    const { realpath } = await import('node:fs/promises')
    await mkdir(join(repoRoot, 'sub'), { recursive: true })
    // The helper anchors against the realpath'd root (macOS /var -> /private/var),
    // so compare against the canonical root, not the lexical repoRoot.
    const repoReal = await realpath(repoRoot)
    await expect(
      testResolvePathWithinRepository(repoRoot, 'sub/file.txt')
    ).resolves.toBe(normalize(join(repoReal, 'sub', 'file.txt')))
  })

  it('resolvePathWithinRepository rejects traversal, absolute, and null-byte paths', async () => {
    await expect(testResolvePathWithinRepository(repoRoot, '../escape.txt')).rejects.toThrow()
    await expect(testResolvePathWithinRepository(repoRoot, '/tmp/escape.txt')).rejects.toThrow()
    await expect(testResolvePathWithinRepository(repoRoot, 'evil\0.txt')).rejects.toThrow()
    await expect(testResolvePathWithinRepository(repoRoot, '.')).rejects.toThrow()
    await expect(testResolvePathWithinRepository(repoRoot, '..')).rejects.toThrow()
  })

  it('refuses to restore while a thread is running and leaves the working tree untouched', async () => {
    const checkpoint = await createGitCheckpoint({
      dataDir,
      workspaceRoot: repoRoot,
      threadId: 'thr_busy'
    })
    expect(checkpoint.ok).toBe(true)
    if (!checkpoint.ok) throw new Error(checkpoint.message)

    // Mutate the working tree after the checkpoint so we can assert the restore
    // did NOT clobber it. If the busy guard fails open, these changes vanish.
    await writeFile(join(repoRoot, 'tracked.txt'), 'agent editing\n')
    await writeFile(join(repoRoot, 'post-checkpoint.txt'), 'should survive\n')
    const headBefore = execFileSync('git', ['-C', repoRoot, 'rev-parse', 'HEAD'], { encoding: 'utf-8' }).trim()

    const runtimeRequest = vi.fn(async () => ({
      ok: true,
      status: 200,
      // ThreadSummary exposes `status` (idle|running|archived|deleted), NOT
      // `state`. A running thread must be reported as status === 'running'.
      body: JSON.stringify({ threads: [{ id: 'thr_running', status: 'running' }] })
    }))

    const restored = await restoreGitCheckpoint({
      dataDir,
      checkpointId: checkpoint.checkpointId,
      runtimeRequest
    })

    expect(restored.ok).toBe(false)
    if (restored.ok) throw new Error('expected restore to be refused')
    expect(restored.reason).toBe('error')
    expect(restored.message).toMatch(/Cannot restore checkpoint while a thread is running/)

    // The busy guard must fire BEFORE any destructive git op, so the runtime
    // probe is the only call made and the working tree is byte-for-byte intact.
    expect(runtimeRequest).toHaveBeenCalledTimes(1)
    expect(await readFile(join(repoRoot, 'tracked.txt'), 'utf-8')).toBe('agent editing\n')
    expect(await readFile(join(repoRoot, 'post-checkpoint.txt'), 'utf-8')).toBe('should survive\n')
    expect(execFileSync('git', ['-C', repoRoot, 'rev-parse', 'HEAD'], { encoding: 'utf-8' }).trim()).toBe(headBefore)
  })

  it('refuses to restore when the active thread does not match the checkpoint manifest', async () => {
    const checkpoint = await createGitCheckpoint({
      dataDir,
      workspaceRoot: repoRoot,
      threadId: 'thr_expected'
    })
    expect(checkpoint.ok).toBe(true)
    if (!checkpoint.ok) throw new Error(checkpoint.message)

    await writeFile(join(repoRoot, 'tracked.txt'), 'agent editing\n')

    const restored = await restoreGitCheckpoint({
      dataDir,
      checkpointId: checkpoint.checkpointId,
      expectedThreadId: 'thr_other',
      expectedWorkspaceRoot: repoRoot
    })
    expect(restored.ok).toBe(false)
    if (restored.ok) throw new Error('expected restore to be refused')
    expect(restored.reason).toBe('error')
    expect(restored.message).toContain('Checkpoint belongs to thread thr_expected, not thr_other.')
    expect(await readFile(join(repoRoot, 'tracked.txt'), 'utf-8')).toBe('agent editing\n')
  })

  it('restores when the runtime reports all threads idle (runtimeRequest exercised)', async () => {
    const checkpoint = await createGitCheckpoint({
      dataDir,
      workspaceRoot: repoRoot,
      threadId: 'thr_idle'
    })
    expect(checkpoint.ok).toBe(true)
    if (!checkpoint.ok) throw new Error(checkpoint.message)

    await writeFile(join(repoRoot, 'tracked.txt'), 'changed after checkpoint\n')
    await writeFile(join(repoRoot, 'new-after.txt'), 'new\n')

    const runtimeRequest = vi.fn(async () => ({
      ok: true,
      status: 200,
      body: JSON.stringify({ threads: [{ id: 'thr_a', status: 'idle' }, { id: 'thr_b', status: 'archived' }] })
    }))

    const restored = await restoreGitCheckpoint({
      dataDir,
      checkpointId: checkpoint.checkpointId,
      runtimeRequest
    })
    expect(restored.ok).toBe(true)
    if (!restored.ok) throw new Error(restored.message)
    // The guard ran and let the restore proceed.
    expect(runtimeRequest).toHaveBeenCalledTimes(1)
    // Restore rewound the tracked file to its checkpoint content and removed the
    // post-checkpoint untracked file (git clean -fd).
    expect(await readFile(join(repoRoot, 'tracked.txt'), 'utf-8')).toBe('base\n')
    await expect(stat(join(repoRoot, 'new-after.txt'))).rejects.toThrow()
  })

  it('deletes checkpoint directories that are not referenced by thread data', async () => {
    const used = 'gcp_used'
    const unused = 'gcp_unused'
    await mkdir(join(dataDir, 'git-checkpoints', used), { recursive: true })
    await mkdir(join(dataDir, 'git-checkpoints', unused), { recursive: true })
    await mkdir(join(dataDir, 'threads', 'thr_1'), { recursive: true })
    await writeFile(
      join(dataDir, 'threads', 'thr_1', 'items.jsonl'),
      `${JSON.stringify({ id: 'item_1', workspaceCheckpointId: used })}\n`,
      'utf-8'
    )

    const result = await cleanupUnusedGitCheckpoints({ dataDir, graceMs: 0 })

    expect(result.scanned).toBe(2)
    expect(result.kept).toBe(1)
    expect(result.deleted).toBe(1)
    expect(result.deletedIds).toEqual([unused])
    await expect(stat(join(dataDir, 'git-checkpoints', used))).resolves.toBeTruthy()
    await expect(stat(join(dataDir, 'git-checkpoints', unused))).rejects.toThrow()
  })

  it('evicts referenced checkpoints beyond the hard maxPerThread cap (issue #1156)', async () => {
    const now = new Date('2026-07-25T12:00:00.000Z')
    const ids = ['gcp_t1', 'gcp_t2', 'gcp_t3', 'gcp_t4']
    await mkdir(join(dataDir, 'threads', 'thr_cap'), { recursive: true })
    const lines: string[] = []
    for (let i = 0; i < ids.length; i += 1) {
      const id = ids[i]
      await mkdir(join(dataDir, 'git-checkpoints', id), { recursive: true })
      await writeFile(
        join(dataDir, 'git-checkpoints', id, 'metadata.json'),
        JSON.stringify({
          checkpointId: id,
          threadId: 'thr_cap',
          repositoryRoot: '/tmp/repo',
          head: null,
          currentBranch: null,
          createdAt: `2026-07-25T0${i}:00:00.000Z`,
          untrackedFiles: []
        }),
        'utf-8'
      )
      lines.push(JSON.stringify({ id: `item_${i}`, workspaceCheckpointId: id }))
    }
    await writeFile(join(dataDir, 'threads', 'thr_cap', 'items.jsonl'), `${lines.join('\n')}\n`, 'utf-8')

    const result = await cleanupUnusedGitCheckpoints({
      dataDir,
      graceMs: 0,
      maxAgeDays: 3,
      maxPerThread: 2,
      now
    })

    // The cap is hard: the two oldest checkpoints are removed even though
    // saved messages still reference them (their rollbacks show as expired).
    expect(result.deletedIds).toEqual(['gcp_t2', 'gcp_t1'])
    await expect(stat(join(dataDir, 'git-checkpoints', 'gcp_t1'))).rejects.toThrow()
    await expect(stat(join(dataDir, 'git-checkpoints', 'gcp_t2'))).rejects.toThrow()
    await expect(stat(join(dataDir, 'git-checkpoints', 'gcp_t3'))).resolves.toBeTruthy()
    await expect(stat(join(dataDir, 'git-checkpoints', 'gcp_t4'))).resolves.toBeTruthy()
  })

  it('preserves referenced checkpoints after maxAgeDays', async () => {
    const fresh = 'gcp_fresh_ref'
    const stale = 'gcp_stale_ref'
    const now = new Date('2026-07-25T12:00:00.000Z')
    await mkdir(join(dataDir, 'git-checkpoints', fresh), { recursive: true })
    await mkdir(join(dataDir, 'git-checkpoints', stale), { recursive: true })
    await writeFile(
      join(dataDir, 'git-checkpoints', fresh, 'metadata.json'),
      JSON.stringify({
        checkpointId: fresh,
        threadId: 'thr_1',
        repositoryRoot: '/tmp/repo',
        head: null,
        currentBranch: null,
        createdAt: '2026-07-24T12:00:00.000Z',
        untrackedFiles: []
      }),
      'utf-8'
    )
    await writeFile(
      join(dataDir, 'git-checkpoints', stale, 'metadata.json'),
      JSON.stringify({
        checkpointId: stale,
        threadId: 'thr_1',
        repositoryRoot: '/tmp/repo',
        head: null,
        currentBranch: null,
        createdAt: '2026-07-20T12:00:00.000Z',
        untrackedFiles: []
      }),
      'utf-8'
    )
    await mkdir(join(dataDir, 'threads', 'thr_1'), { recursive: true })
    await writeFile(
      join(dataDir, 'threads', 'thr_1', 'items.jsonl'),
      `${JSON.stringify({ id: 'item_1', workspaceCheckpointId: fresh })}\n` +
        `${JSON.stringify({ id: 'item_2', workspaceCheckpointId: stale })}\n`,
      'utf-8'
    )

    const result = await cleanupUnusedGitCheckpoints({
      dataDir,
      graceMs: 0,
      maxAgeDays: 3,
      now
    })

    expect(result.deletedIds).toEqual([])
    expect(result.kept).toBe(2)
    await expect(stat(join(dataDir, 'git-checkpoints', fresh))).resolves.toBeTruthy()
    await expect(stat(join(dataDir, 'git-checkpoints', stale))).resolves.toBeTruthy()
  })

  it('keeps recently created checkpoints (create-vs-flush grace) and deletes old ones', async () => {
    const fresh = 'gcp_fresh'
    const stale = 'gcp_stale'
    await mkdir(join(dataDir, 'git-checkpoints', fresh), { recursive: true })
    await mkdir(join(dataDir, 'git-checkpoints', stale), { recursive: true })
    // Backdate the stale checkpoint beyond the grace window; the fresh one keeps
    // its just-now mtime and must not be deleted (its referencing item may not
    // be flushed yet).
    const old = new Date('2020-01-01T00:00:00.000Z')
    await utimes(join(dataDir, 'git-checkpoints', stale), old, old)

    const result = await cleanupUnusedGitCheckpoints({ dataDir, graceMs: 10 * 60 * 1000 })

    expect(result.deletedIds).toEqual([stale])
    expect(result.kept).toBe(1)
    await expect(stat(join(dataDir, 'git-checkpoints', fresh))).resolves.toBeTruthy()
    await expect(stat(join(dataDir, 'git-checkpoints', stale))).rejects.toThrow()
  })

  it('records cleanup state and skips runs before the configured interval elapses', async () => {
    await mkdir(join(dataDir, 'git-checkpoints', 'gcp_first'), { recursive: true })

    const first = await cleanupUnusedGitCheckpointsIfDue({
      dataDir,
      intervalDays: 3,
      graceMs: 0,
      now: new Date('2026-01-01T00:00:00.000Z')
    })
    expect(first.due).toBe(true)
    if (!first.due) throw new Error('expected cleanup to run')
    expect(first.result.deletedIds).toEqual(['gcp_first'])

    await mkdir(join(dataDir, 'git-checkpoints', 'gcp_second'), { recursive: true })
    const skipped = await cleanupUnusedGitCheckpointsIfDue({
      dataDir,
      intervalDays: 3,
      graceMs: 0,
      now: new Date('2026-01-03T23:59:59.000Z')
    })
    expect(skipped.due).toBe(false)
    await expect(stat(join(dataDir, 'git-checkpoints', 'gcp_second'))).resolves.toBeTruthy()

    const second = await cleanupUnusedGitCheckpointsIfDue({
      dataDir,
      intervalDays: 3,
      graceMs: 0,
      now: new Date('2026-01-04T00:00:00.000Z')
    })
    expect(second.due).toBe(true)
    if (!second.due) throw new Error('expected cleanup to run after interval')
    expect(second.result.deletedIds).toEqual(['gcp_second'])
  })

  it('force and app-version upgrades bypass the interval gate', async () => {
    await mkdir(join(dataDir, 'git-checkpoints', 'gcp_a'), { recursive: true })
    const first = await cleanupUnusedGitCheckpointsIfDue({
      dataDir,
      intervalDays: 3,
      graceMs: 0,
      appVersion: '0.1.0',
      now: new Date('2026-01-01T00:00:00.000Z')
    })
    expect(first.due).toBe(true)

    await mkdir(join(dataDir, 'git-checkpoints', 'gcp_b'), { recursive: true })
    const skipped = await cleanupUnusedGitCheckpointsIfDue({
      dataDir,
      intervalDays: 3,
      graceMs: 0,
      appVersion: '0.1.0',
      now: new Date('2026-01-01T12:00:00.000Z')
    })
    expect(skipped.due).toBe(false)

    const forced = await cleanupUnusedGitCheckpointsIfDue({
      dataDir,
      intervalDays: 3,
      graceMs: 0,
      force: true,
      appVersion: '0.1.0',
      now: new Date('2026-01-01T12:00:01.000Z')
    })
    expect(forced.due).toBe(true)
    if (!forced.due) throw new Error('expected forced cleanup')
    expect(forced.result.deletedIds).toEqual(['gcp_b'])

    await mkdir(join(dataDir, 'git-checkpoints', 'gcp_c'), { recursive: true })
    const upgraded = await cleanupUnusedGitCheckpointsIfDue({
      dataDir,
      intervalDays: 3,
      graceMs: 0,
      appVersion: '0.2.0',
      now: new Date('2026-01-01T12:00:02.000Z')
    })
    expect(upgraded.due).toBe(true)
    if (!upgraded.due) throw new Error('expected version-upgrade cleanup')
    expect(upgraded.result.deletedIds).toEqual(['gcp_c'])
  })
})
