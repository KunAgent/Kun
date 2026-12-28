import { execFile } from 'node:child_process'
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { TaskWorkspaceStore } from './task-workspace-store.js'
import {
  TaskWorkspaceService,
  type TaskWorkspaceServiceOptions
} from './task-workspace-service.js'
import {
  TaskWorkspaceDiscardPending,
  type TaskWorkspaceArtifacts
} from './task-workspace-integration.js'
import { createWorktreeLifecycle } from './worktree-lifecycle.js'
import {
  assertWorkspaceWriteFence,
  workspaceCommitGit,
  workspaceGit,
  withWorkspaceWriteCommit
} from './workspace-git.js'
import type {
  CreateTaskWorkspaceRequest,
  TaskWorkspaceRecord
} from '../contracts/task-workspace.js'

const execFileAsync = promisify(execFile)
const roots: string[] = []
const stores: TaskWorkspaceStore[] = []

afterEach(async () => {
  await Promise.all(stores.splice(0).map((store) => store.flush()))
  while (roots.length) await rm(roots.pop()!, { recursive: true, force: true })
})

async function git(cwd: string, args: string[]): Promise<void> {
  await execFileAsync('git', ['-C', cwd, ...args], { encoding: 'utf8' })
}

async function gitOutput(cwd: string, args: string[]): Promise<string> {
  return (await execFileAsync('git', ['-C', cwd, ...args], { encoding: 'utf8' })).stdout
}

async function initRepo(dir: string, files: Record<string, string>): Promise<string> {
  await mkdir(dir, { recursive: true })
  await git(dir, ['init', '-b', 'main'])
  await git(dir, ['config', 'user.email', 'twi-test@example.test'])
  await git(dir, ['config', 'user.name', 'TW Integration'])
  for (const [name, content] of Object.entries(files)) {
    await writeFile(join(dir, name), content)
  }
  await git(dir, ['add', '.'])
  await git(dir, ['commit', '-m', 'test: base'])
  return (await gitOutput(dir, ['rev-parse', 'HEAD'])).trim()
}

function harness(extra: Partial<TaskWorkspaceServiceOptions> = {}) {
  const make = async () => {
    const dataDir = await mkdtemp(join(tmpdir(), 'kun-twi-data-'))
    const worktreeRoot = await mkdtemp(join(tmpdir(), 'kun-twi-wt-'))
    roots.push(dataDir, worktreeRoot)
    // Tiny fixture repositories use their own volume policy, not the user's settings.
    await writeFile(join(worktreeRoot, '.kun-limits.json'), JSON.stringify({ maxWorktrees: 5, minFreeGiB: 1 }))
    const store = new TaskWorkspaceStore({ dataDir, flushDelayMs: 1 })
    await store.load()
    stores.push(store)
    const service = new TaskWorkspaceService({ store, lifecycle, worktreeRoot, ...extra })
    service.setReclaimOccupancyProbe(() => 'idle')
    return { service, store, worktreeRoot, dataDir }
  }
  const lifecycle = createWorktreeLifecycle({
    git: workspaceGit,
    commitGit: workspaceCommitGit,
    fence: assertWorkspaceWriteFence,
    withCommit: withWorkspaceWriteCommit
  })
  return { make, lifecycle }
}

async function makeRepo(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), 'kun-twi-repo-'))
  roots.push(root)
  const repo = join(root, 'repo')
  await initRepo(repo, { 'a.txt': 'a\n', 'b.txt': 'b\n' })
  return repo
}

async function waitReady(
  service: TaskWorkspaceService,
  id: string
): Promise<TaskWorkspaceRecord> {
  let record: TaskWorkspaceRecord | undefined
  await vi.waitFor(() => {
    record = service.get(id)
    if (!record || record.state === 'creating' || record.state === 'setting-up') {
      throw new Error(`waiting; state=${record?.state}`)
    }
  }, { timeout: 15_000, interval: 10 })
  if (record!.state !== 'ready') throw new Error(`workspace failed: ${record!.lastError}`)
  return record!
}

async function makeWorkspace(
  service: TaskWorkspaceService,
  repo: string,
  extra: Partial<CreateTaskWorkspaceRequest> = {}
): Promise<TaskWorkspaceRecord> {
  const created = service.create({
    ownerThreadId: 'thread-1',
    label: 'Integration Task',
    sourceRoot: repo,
    isolation: 'worktree',
    startFrom: { kind: 'current-head' },
    ...extra
  })
  return waitReady(service, created.workspaceId)
}

async function commitInWorktree(path: string, file: string, content: string): Promise<void> {
  await writeFile(join(path, file), content)
  await git(path, ['add', '.'])
  await git(path, ['commit', '-m', `test: ${file}`])
}

function memoryArtifacts(): TaskWorkspaceArtifacts & { puts: string[] } {
  const puts: string[] = []
  let next = 0
  return {
    puts,
    put: async (input) => {
      puts.push(input.content)
      return { meta: { id: `art-${++next}` } }
    }
  }
}

describe('task workspace capture', { timeout: 20_000 }, () => {
  it('captures committed and uncommitted changes into a patch artifact', async () => {
    const artifacts = memoryArtifacts()
    const { service } = await harness({ artifacts }).make()
    const repo = await makeRepo()
    const ws = await makeWorkspace(service, repo)
    await commitInWorktree(ws.path, 'a.txt', 'a committed\n')
    await writeFile(join(ws.path, 'new.txt'), 'dirty\n')
    const captured = await service.capture(ws.workspaceId)
    expect(captured.state).toBe('captured')
    expect(captured.changedFiles).toEqual(['a.txt', 'new.txt'])
    expect(captured.headRevision).not.toBe(captured.baseRevision)
    expect(captured.patchArtifactId).toBe('art-1')
    expect(artifacts.puts[0]).toContain('a committed')
    // Capture is repeatable and overwrites the previous patch.
    await writeFile(join(ws.path, 'new.txt'), 'dirty v2\n')
    const again = await service.capture(ws.workspaceId)
    expect(again.changedFiles).toEqual(['a.txt', 'new.txt'])
    expect(again.patchArtifactId).toBe('art-2')
    expect(artifacts.puts[1]).toContain('dirty v2')
  })
})

describe('task workspace apply-patch integration', { timeout: 20_000 }, () => {
  it('applies the worktree diff onto the source checkout', async () => {
    const { service } = await harness().make()
    const repo = await makeRepo()
    const ws = await makeWorkspace(service, repo)
    await commitInWorktree(ws.path, 'a.txt', 'a updated\n')
    const result = await service.integrate(ws.workspaceId, 'apply-patch')
    expect(result.outcome).toBe('applied')
    expect(result.record.state).toBe('integrated')
    expect(await readFile(join(repo, 'a.txt'), 'utf8')).toBe('a updated\n')
    // Applied content stays staged in the source checkout (apply --index).
    const staged = await gitOutput(repo, ['diff', '--cached', '--name-only'])
    expect(staged.trim()).toBe('a.txt')
  })

  it('returns needs_human when the source HEAD moved', async () => {
    const { service } = await harness().make()
    const repo = await makeRepo()
    const ws = await makeWorkspace(service, repo)
    await commitInWorktree(ws.path, 'a.txt', 'a updated\n')
    await git(repo, ['commit', '--allow-empty', '-m', 'advance source'])
    const before = await gitOutput(repo, ['status', '--porcelain'])
    const result = await service.integrate(ws.workspaceId, 'apply-patch')
    expect(result.outcome).toBe('needs_human')
    expect(result.record.state).toBe('conflict')
    expect(result.record.recovery?.length).toBeGreaterThan(0)
    expect(await gitOutput(repo, ['status', '--porcelain'])).toBe(before)
    expect(await readFile(join(repo, 'a.txt'), 'utf8')).toBe('a\n')
  })

  it('preserves three independent uncommitted edits to the same line on conflict', async () => {
    const artifacts = memoryArtifacts()
    const { service } = await harness({ artifacts }).make()
    const repo = await makeRepo()
    const first = await makeWorkspace(service, repo, { label: 'first' })
    const second = await makeWorkspace(service, repo, { ownerThreadId: 'thread-2', label: 'second' })
    const paths = [repo, first.path, second.path]
    expect(new Set(paths).size).toBe(3)
    const contents = ['user edit\n', 'first edit\n', 'second edit\n']
    await Promise.all(paths.map((path, i) => writeFile(join(path, 'a.txt'), contents[i])))
    const inspect = async () => Promise.all(paths.map(async (path) => ({
      text: await readFile(join(path, 'a.txt'), 'utf8'),
      index: await gitOutput(path, ['show', ':a.txt']),
      head: await gitOutput(path, ['rev-parse', 'HEAD']),
      status: await gitOutput(path, ['status', '--porcelain'])
    })))
    const before = await inspect()
    expect(before.map(row => row.text)).toEqual(contents)
    for (const [i, ws] of [first, second].entries()) {
      const { stat } = await service.captureForDispatch(ws.workspaceId)
      expect(stat).toMatchObject({ changedFiles: 1, patchArtifactId: `art-${i + 1}` })
      expect(artifacts.puts[i]).toContain(`+${contents[i + 1]}`)
      expect(artifacts.puts[i]).not.toContain(contents[2 - i])
    }
    for (const ws of [first, second]) {
      const result = await service.integrate(ws.workspaceId, 'apply-patch')
      expect(result.outcome).toBe('needs_human')
      expect(result.record.state).toBe('conflict')
      expect(await inspect()).toEqual(before)
    }
  })

  it('returns needs_human on overlapping dirty source changes', async () => {
    const { service } = await harness().make()
    const repo = await makeRepo()
    const ws = await makeWorkspace(service, repo)
    await commitInWorktree(ws.path, 'a.txt', 'a updated\n')
    await writeFile(join(repo, 'a.txt'), 'user edit\n')
    const result = await service.integrate(ws.workspaceId, 'apply-patch')
    expect(result.outcome).toBe('needs_human')
    expect(result.reason).toContain('uncommitted changes overlapping')
    // Source file content is preserved byte-for-byte.
    expect(await readFile(join(repo, 'a.txt'), 'utf8')).toBe('user edit\n')
    const status = await gitOutput(repo, ['status', '--porcelain'])
    expect(status).toContain('a.txt')
    expect(status).not.toContain('new.txt')
  })

  it('does not count files staged by an earlier integration as user overlap', async () => {
    const { service } = await harness().make()
    const repo = await makeRepo()
    const first = await makeWorkspace(service, repo, { label: 'first' })
    await commitInWorktree(first.path, 'a.txt', 'a from first\n')
    expect((await service.integrate(first.workspaceId, 'apply-patch')).outcome).toBe('applied')
    const second = await makeWorkspace(service, repo, { ownerThreadId: 'thread-2', label: 'second' })
    expect(second.workspaceId).not.toBe(first.workspaceId)
    await commitInWorktree(second.path, 'b.txt', 'b from second\n')
    const result = await service.integrate(second.workspaceId, 'apply-patch')
    expect(result.outcome).toBe('applied')
    expect(await readFile(join(repo, 'b.txt'), 'utf8')).toBe('b from second\n')
  })
})

describe('task workspace merge-branch integration', { timeout: 20_000 }, () => {
  it('rebases onto an advanced target and fast-forwards it', async () => {
    const { service } = await harness().make()
    const repo = await makeRepo()
    const ws = await makeWorkspace(service, repo)
    expect(ws.targetBranch).toBe('main')
    await commitInWorktree(ws.path, 'feature.txt', 'feature\n')
    // Advance the target after the workspace was created.
    await writeFile(join(repo, 'upstream.txt'), 'upstream\n')
    await git(repo, ['add', '.'])
    await git(repo, ['commit', '-m', 'advance main'])
    const result = await service.integrate(ws.workspaceId, 'merge-branch')
    expect(result.outcome).toBe('merged')
    expect(result.record.state).toBe('integrated')
    expect(await gitOutput(repo, ['rev-parse', 'main'])).toBe(
      await gitOutput(repo, ['rev-parse', ws.branch!])
    )
    expect(await readFile(join(repo, 'feature.txt'), 'utf8')).toBe('feature\n')
    expect(await readFile(join(repo, 'upstream.txt'), 'utf8')).toBe('upstream\n')
  })

  it('fast-forwards without a rebase when the target did not move', async () => {
    const { service } = await harness().make()
    const repo = await makeRepo()
    const ws = await makeWorkspace(service, repo)
    await commitInWorktree(ws.path, 'feature.txt', 'feature\n')
    const result = await service.integrate(ws.workspaceId, 'merge-branch')
    expect(result.outcome).toBe('merged')
    const log = await gitOutput(repo, ['log', '--oneline', 'main'])
    expect(log).toContain('feature.txt')
  })

  it('returns conflict and preserves the worktree on a rebase conflict', async () => {
    const { service } = await harness().make()
    const repo = await makeRepo()
    const ws = await makeWorkspace(service, repo)
    await commitInWorktree(ws.path, 'a.txt', 'worker edit\n')
    await writeFile(join(repo, 'a.txt'), 'conflicting upstream\n')
    await git(repo, ['add', '.'])
    await git(repo, ['commit', '-m', 'conflicting upstream'])
    const result = await service.integrate(ws.workspaceId, 'merge-branch')
    expect(result.outcome).toBe('conflict')
    expect(result.record.state).toBe('conflict')
    expect(result.record.recovery?.join(' ')).toContain('preserved')
    await git(ws.path, ['rebase', '--abort']).catch(() => undefined)
    // The user's commit on main is untouched.
    expect(await readFile(join(repo, 'a.txt'), 'utf8')).toBe('conflicting upstream\n')
    expect(await stat(ws.path)).toBeTruthy()
  })

  it('returns needs_human when there is no local integration branch', async () => {
    const { service } = await harness().make()
    const repo = await makeRepo()
    const ws = await makeWorkspace(service, repo, {
      startFrom: { kind: 'commit', sha: await gitOutput(repo, ['rev-parse', 'HEAD']).then((s) => s.trim()) }
    })
    expect(ws.targetBranch).toBeUndefined()
    const result = await service.integrate(ws.workspaceId, 'merge-branch')
    expect(result.outcome).toBe('needs_human')
    expect(result.reason).toContain('no local integration branch')
  })

  it('serializes concurrent integrations against the same repository', async () => {
    const base = createWorktreeLifecycle({
      git: workspaceGit,
      commitGit: workspaceCommitGit,
      fence: assertWorkspaceWriteFence,
      withCommit: withWorkspaceWriteCommit
    })
    const order: string[] = []
    const instrumented = {
      ...base,
      applyPatch: async (...args: Parameters<typeof base.applyPatch>) => {
        order.push('start')
        await new Promise((resolve) => setTimeout(resolve, 25))
        order.push('end')
        return base.applyPatch(...args)
      }
    }
    const { service } = await harness({ lifecycle: instrumented }).make()
    const repo = await makeRepo()
    const first = await makeWorkspace(service, repo, { label: 'one' })
    const second = await makeWorkspace(service, repo, { ownerThreadId: 'thread-2', label: 'two' })
    await commitInWorktree(first.path, 'a.txt', 'a1\n')
    expect(second.workspaceId).not.toBe(first.workspaceId)
    await commitInWorktree(second.path, 'b.txt', 'b2\n')
    const [a, b] = await Promise.all([
      service.integrate(first.workspaceId, 'apply-patch'),
      service.integrate(second.workspaceId, 'apply-patch')
    ])
    expect(a.outcome).toBe('applied')
    expect(b.outcome).toBe('applied')
    expect(order).toEqual(['start', 'end', 'start', 'end'])
  })
})

describe('task workspace discard and cleanup', { timeout: 20_000 }, () => {
  it('keeps dirty and unique work even when discard is confirmed', async () => {
    const { service } = await harness().make()
    const repo = await makeRepo()
    const ws = await makeWorkspace(service, repo)
    await commitInWorktree(ws.path, 'a.txt', 'a updated\n')
    await writeFile(join(ws.path, 'dirty.txt'), 'dirty\n')
    const pending = await service.discard(ws.workspaceId, false).then(
      () => { throw new Error('expected discard preview') },
      (error: unknown) => error
    )
    expect(pending).toBeInstanceOf(TaskWorkspaceDiscardPending)
    const preview = (pending as TaskWorkspaceDiscardPending).preview
    expect(preview.version).toBeUndefined()
    await expect(service.discard(ws.workspaceId, true, '0'.repeat(64))).rejects.toBeInstanceOf(TaskWorkspaceDiscardPending)
    expect(service.get(ws.workspaceId)?.state).toBe('ready')
    expect(await readFile(join(ws.path, 'dirty.txt'), 'utf8')).toBe('dirty\n')
    expect(await readFile(join(ws.path, 'a.txt'), 'utf8')).toBe('a updated\n')
    expect((await gitOutput(repo, ['rev-parse', '--verify', ws.branch!])).trim()).toBe((await gitOutput(ws.path, ['rev-parse', 'HEAD'])).trim())
  })

  it('cleanup preserves branches with unmerged commits', async () => {
    const { service } = await harness().make()
    const repo = await makeRepo()
    const ws = await makeWorkspace(service, repo)
    await commitInWorktree(ws.path, 'a.txt', 'a updated\n')
    // apply-patch leaves the worktree branch unmerged relative to main.
    expect((await service.integrate(ws.workspaceId, 'apply-patch')).outcome).toBe('applied')
    const preview = await service.previewReclaim(ws.workspaceId)
    expect(preview.classification).toBe('attention')
    await expect(service.cleanupIntegrated(ws.workspaceId, preview.version)).rejects.toThrow()
    expect(service.get(ws.workspaceId)?.state).toBe('integrated')
    expect(await readFile(join(ws.path, 'a.txt'), 'utf8')).toBe('a updated\n')
    expect((await gitOutput(repo, ['rev-parse', '--verify', ws.branch!])).trim()).not.toBe(ws.baseRevision)
  })

  it('rejects an expired cleanup confirmation and preserves data added after delivery', async () => {
    const { service } = await harness().make()
    const repo = await makeRepo()
    const ws = await makeWorkspace(service, repo)
    await writeFile(join(ws.path, 'dirty.txt'), 'uncommitted\n')
    expect((await service.integrate(ws.workspaceId, 'apply-patch')).outcome).toBe('applied')
    const preview = await service.previewReclaim(ws.workspaceId)
    expect(preview.classification, preview.reason).toBe('safe')
    await writeFile(join(ws.path, 'after-delivery.txt'), 'only copy\n')
    await expect(service.cleanupIntegrated(ws.workspaceId, preview.version)).rejects.toThrow(/preview expired/)
    const fresh = await service.previewReclaim(ws.workspaceId)
    expect(fresh.classification).toBe('attention')
    await expect(service.cleanupIntegrated(ws.workspaceId, fresh.version)).rejects.toThrow()
    expect(await readFile(join(ws.path, 'after-delivery.txt'), 'utf8')).toBe('only copy\n')
    expect(await readFile(join(ws.path, 'dirty.txt'), 'utf8')).toBe('uncommitted\n')
    expect(await readFile(join(repo, 'dirty.txt'), 'utf8')).toBe('uncommitted\n')
  })

  it('discards a clean checkout only with current confirmation and keeps its branch', async () => {
    const { service } = await harness().make()
    const repo = await makeRepo()
    const ws = await makeWorkspace(service, repo)
    const preview = async () => service.discard(ws.workspaceId, false).then((): never => { throw new Error('preview unexpectedly discarded workspace') }).catch((error: unknown) => {
      if (!(error instanceof TaskWorkspaceDiscardPending)) throw error
      return error.preview
    })
    const first = await preview()
    expect(first.version).toMatch(/^[a-f0-9]{64}$/)
    service.setReclaimOccupancyProbe(() => 'unknown')
    await expect(service.discard(ws.workspaceId, true, first.version)).rejects.toBeInstanceOf(TaskWorkspaceDiscardPending)
    expect(await readFile(join(ws.path, 'a.txt'), 'utf8')).toBe('a\n')
    service.setReclaimOccupancyProbe(() => 'idle')
    const fresh = await preview()
    expect(fresh.version).toMatch(/^[a-f0-9]{64}$/)
    expect(fresh.version).not.toBe(first.version)
    expect(await service.discard(ws.workspaceId, true, fresh.version)).toMatchObject({
      state: 'removed', reclamation: { status: 'reclaimed', branchKept: true }
    })
    await expect(stat(ws.path)).rejects.toMatchObject({ code: 'ENOENT' })
    expect((await gitOutput(repo, ['rev-parse', '--verify', ws.branch!])).trim()).toBe(ws.baseRevision)
  })

  it('recovers a verified top-level integration after restart, never before 48 hours', async () => {
    let now = '2026-01-01T00:00:00.000Z'
    const nowIso = () => now
    const { make, lifecycle } = harness({ nowIso })
    const { service, store, dataDir, worktreeRoot } = await make()
    const repo = await makeRepo()
    const { workspaceId: id, path } = await makeWorkspace(service, repo)
    await commitInWorktree(path, 'a.txt', 'delivered\n')
    expect((await service.integrate(id, 'merge-branch')).outcome).toBe('merged')
    expect(service.get(id)?.reclamation?.eligibleAt).toBe('2026-01-03T00:00:00.000Z')
    now = '2026-01-02T23:59:59.999Z'
    expect((await service.reevaluateReclaim(id)).reclamation?.status).toBe('pending')
    // Previous versions persisted positive delivery evidence but no automatic deadline.
    store.update(id, { reclamation: undefined })
    await store.flush()
    const loaded = new TaskWorkspaceStore({ dataDir })
    await loaded.load()
    stores.push(loaded)
    now = '2026-01-03T00:00:00.000Z'
    const restarted = new TaskWorkspaceService({ store: loaded, lifecycle, worktreeRoot, nowIso })
    restarted.setReclaimOccupancyProbe((_record, automatic) => automatic ? 'idle' : 'unknown')
    await vi.waitFor(() => expect(restarted.get(id)?.reclamation?.status).toBe('reclaimed'), { timeout: 10_000 })
    await expect(stat(path)).rejects.toMatchObject({ code: 'ENOENT' })
    expect(await readFile(join(repo, 'a.txt'), 'utf8')).toBe('delivered\n')
  })

  it('preserves pinned, rebound and changed checkouts after the deadline', async () => {
    let now = '2026-01-01T00:00:00.000Z'
    const { service, store } = await harness({ nowIso: () => now }).make()
    const { workspaceId: id, path } = await makeWorkspace(service, await makeRepo())
    await writeFile(join(path, 'a.txt'), 'delivered\n')
    expect((await service.integrate(id, 'apply-patch')).outcome).toBe('applied')
    await service.setReclaimKeep(id, true)
    now = '2026-01-04T00:00:00.000Z'
    expect((await service.reevaluateReclaim(id)).reclamation?.status).toBe('kept')
    await service.setReclaimKeep(id, false)
    service.bindUnit(id, 'different-worker')
    now = '2026-01-07T00:00:00.000Z'
    expect((await service.reevaluateReclaim(id)).reclamation?.status).toBe('pending')
    store.update(id, { unitId: undefined })
    await writeFile(join(path, 'notes'), 'only copy')
    expect((await service.reevaluateReclaim(id)).reclamation?.reason).toMatch(/untracked/)
    expect(await readFile(join(path, 'notes'), 'utf8')).toBe('only copy')
  })

  it('cleanup removes the merged checkout but keeps its branch and exact commit by default', async () => {
    const { service } = await harness().make()
    const repo = await makeRepo()
    const ws = await makeWorkspace(service, repo)
    await commitInWorktree(ws.path, 'a.txt', 'a updated\n')
    const originalTip = (await gitOutput(ws.path, ['rev-parse', 'HEAD'])).trim()
    expect((await service.integrate(ws.workspaceId, 'merge-branch')).outcome).toBe('merged')
    const preview = await service.previewReclaim(ws.workspaceId)
    expect(preview.classification).toBe('safe')
    const cleaned = await service.cleanupIntegrated(ws.workspaceId, preview.version)
    expect(cleaned.state).toBe('integrated')
    expect(cleaned.reclamation?.status).toBe('reclaimed')
    expect(await readFile(join(repo, 'a.txt'), 'utf8')).toBe('a updated\n')
    await expect(stat(ws.path)).rejects.toMatchObject({ code: 'ENOENT' })
    expect(cleaned.reclamation?.branchKept).toBe(true)
    const tip = (await gitOutput(repo, ['rev-parse', '--verify', `refs/heads/${ws.branch}`])).trim()
    expect(tip).toBe(originalTip)
    expect(cleaned.deliveryEvidence).toMatchObject({ kind: 'merge-branch', headRevision: originalTip })
    expect(await service.preservedBranches(repo)).toMatchObject([{ branch: ws.branch, aheadBy: 0 }])
  })

  it('storage removes a verified merged branch only with an explicit branch grant', async () => {
    let now = '2026-01-01T00:00:00.000Z'
    const { service } = await harness({ nowIso: () => now, pressureOnly: true }).make()
    const repo = await makeRepo()
    const ws = await makeWorkspace(service, repo)
    await commitInWorktree(ws.path, 'a.txt', 'delivered\n')
    const tip = (await gitOutput(ws.path, ['rev-parse', 'HEAD'])).trim()
    expect((await service.integrate(ws.workspaceId, 'merge-branch')).outcome).toBe('merged')
    now = '2026-01-04T00:00:00.000Z'
    const { preview } = await service.previewStorage(ws.workspaceId)
    expect(preview).toMatchObject({ mergedBranch: true, branch: ws.branch })
    const cleaned = await service.reclaimPressure(ws.workspaceId, preview!.version, true)
    expect(cleaned.reclamation).toMatchObject({ status: 'reclaimed', branchKept: false })
    await expect(stat(ws.path)).rejects.toMatchObject({ code: 'ENOENT' })
    expect(await gitOutput(repo, ['branch', '--list', ws.branch!])).toBe('')
    await git(repo, ['merge-base', '--is-ancestor', tip, 'HEAD'])
    expect(await readFile(join(repo, 'a.txt'), 'utf8')).toBe('delivered\n')
    expect(await service.preservedBranches(repo)).toHaveLength(0)
  })
})
