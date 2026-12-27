import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { RuntimeEventDraft } from '../services/runtime-event-recorder.js'
import { TaskWorkspaceStore } from './task-workspace-store.js'
import {
  TaskWorkspaceService,
  type TaskWorkspaceServiceOptions
} from './task-workspace-service.js'
import { createWorktreeLifecycle } from './worktree-lifecycle.js'
import {
  assertWorkspaceWriteFence,
  workspaceCommitGit,
  workspaceGit,
  withWorkspaceWriteCommit
} from './workspace-git.js'
import type { CreateTaskWorkspaceRequest, TaskWorkspaceRecord } from '../contracts/task-workspace.js'

const execFileAsync = promisify(execFile)
const roots: string[] = []
const stores: TaskWorkspaceStore[] = []

afterEach(async () => {
  await Promise.all(stores.splice(0).map((store) => store.flush()))
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })))
})

async function git(cwd: string, args: string[]): Promise<void> {
  await execFileAsync('git', ['-C', cwd, ...args], { encoding: 'utf8' })
}

async function gitOutput(cwd: string, args: string[]): Promise<string> {
  return (await execFileAsync('git', ['-C', cwd, ...args], { encoding: 'utf8' })).stdout
}

async function initRepo(dir: string, files: Record<string, string>): Promise<string> {
  await mkdir(dir, { recursive: true })
  await git(dir, ['init'])
  await git(dir, ['config', 'user.email', 'tw-test@example.test'])
  await git(dir, ['config', 'user.name', 'TW Test'])
  for (const [name, content] of Object.entries(files)) {
    await writeFile(join(dir, name), content)
  }
  await git(dir, ['add', '.'])
  await git(dir, ['commit', '-m', 'test: base'])
  return (await gitOutput(dir, ['rev-parse', 'HEAD'])).trim()
}

function harness(extra: Partial<TaskWorkspaceServiceOptions> = {}) {
  const drafts: RuntimeEventDraft[] = []
  const lifecycle = createWorktreeLifecycle({
    git: workspaceGit,
    commitGit: workspaceCommitGit,
    fence: assertWorkspaceWriteFence,
    withCommit: withWorkspaceWriteCommit
  })
  const make = async (): Promise<{
    service: TaskWorkspaceService
    store: TaskWorkspaceStore
    drafts: RuntimeEventDraft[]
    dataDir: string
    worktreeRoot: string
  }> => {
    const dataDir = await mkdtemp(join(tmpdir(), 'kun-tws-data-'))
    const worktreeRoot = await mkdtemp(join(tmpdir(), 'kun-tws-wt-'))
    roots.push(dataDir, worktreeRoot)
    const store = new TaskWorkspaceStore({ dataDir, flushDelayMs: 1 })
    await store.load()
    stores.push(store)
    const service = new TaskWorkspaceService({
      store,
      lifecycle,
      worktreeRoot,
      events: { record: (draft) => { drafts.push(draft) } },
      ...extra
    })
    return { service, store, drafts, dataDir, worktreeRoot }
  }
  return { make, drafts }
}

async function waitState(
  service: TaskWorkspaceService,
  id: string,
  states: string[]
): Promise<TaskWorkspaceRecord> {
  let record: TaskWorkspaceRecord | undefined
  await vi.waitFor(() => {
    record = service.get(id)
    if (!record || !states.includes(record.state)) {
      throw new Error(`waiting; state=${record?.state}`)
    }
  }, { timeout: 15_000, interval: 10 })
  return record as TaskWorkspaceRecord
}

function input(sourceRoot: string, extra: Partial<CreateTaskWorkspaceRequest> = {}) {
  return {
    ownerThreadId: 'thread-1',
    unitId: 'unit-1',
    label: 'Test Task',
    sourceRoot,
    isolation: 'worktree',
    startFrom: { kind: 'default-branch' },
    ...extra
  } satisfies CreateTaskWorkspaceRequest
}

describe('TaskWorkspaceService', () => {
  it('keeps independent worktrees pinned across branch movement, duplicate admission and reload', async () => {
    const { service, store, dataDir } = await harness().make()
    const repo = await mkdtemp(join(tmpdir(), 'kun-parallel-'))
    roots.push(repo)
    const sha = await initRepo(repo, { 'a.txt': 'base' })
    const targetBranch = (await gitOutput(repo, ['branch', '--show-current'])).trim()
    const signal = new AbortController().signal
    const pin = await service.resolveParallelStart(repo, { kind: 'current-head' }, signal)
    expect(pin).toMatchObject({ sha, targetBranch })
    const group = { parallelGroupId: 'intent-1', targetBranch: pin.targetBranch }
    const request = input(repo, { startFrom: { kind: 'commit', sha: pin.sha } })
    const first = service.create(request, signal, group)
    expect(service.create(request, signal, group).workspaceId).toBe(first.workspaceId)
    const a = await waitState(service, first.workspaceId, ['ready'])
    await git(repo, ['commit', '--allow-empty', '-m', 'move source'])
    const second = service.create({ ...request, unitId: 'unit-2' }, signal, group)
    const b = await waitState(service, second.workspaceId, ['ready'])
    expect(b.path).not.toBe(a.path)
    expect(b.branch).not.toBe(a.branch)
    await store.flush()
    const loaded = new TaskWorkspaceStore({ dataDir })
    await loaded.load()
    stores.push(loaded)
    for (const record of [a, b]) {
      expect((await gitOutput(record.path, ['rev-parse', 'HEAD'])).trim()).toBe(sha)
      expect(loaded.get(record.workspaceId)).toMatchObject({ ...group, baseRevision: sha })
    }
    expect(() => service.create(request, signal, { ...group, targetBranch: 'other' })).toThrow(/baseline changed/)
  }, 30_000)

  it('does not backfill a legacy checkout or infer delivery from a clean worktree', async () => {
    const { service, store } = await harness().make()
    const root = await mkdtemp(join(tmpdir(), 'kun-tws-identity-'))
    roots.push(root)
    const repo = join(root, 'repo')
    await initRepo(repo, { 'a.txt': 'preserve\n' })
    const created = service.create(input(repo))
    const ready = await waitState(service, created.workspaceId, ['ready'])
    const id = ready.workspaceId
    expect(ready.reclaimGitIdentity?.workspaceId).toBe(id)
    expect(ready.reclaimGitEnvironment).toEqual({})
    await service.registerAdeOwnership(id, { kind: 'worker', ownerId: 'unit-1' })
    service.setReclaimOccupancyProbe(() => 'idle')
    expect(await service.previewReclaim(id)).toMatchObject({ classification: 'attention', reason: expect.stringMatching(/no positive delivery/) })
    store.update(id, { reclaimGitIdentity: undefined, reclaimGitEnvironment: undefined })
    await store.flush()
    service.recoverInterrupted()
    await service.recordReclaimClosureEvidence(id)
    expect(service.get(id)?.reclaimGitIdentity).toBeUndefined()
    expect(service.get(id)?.deliveryEvidence).toBeUndefined()
    const preview = await service.previewReclaim(id)
    expect(preview.classification).toBe('attention')
    await expect(service.reclaim(id, preview.version)).rejects.toThrow()
    expect(await readFile(join(ready.path, 'a.txt'), 'utf8')).toBe('preserve\n')
  })

  it('keeps a closed checkout for 48h even with a legacy deadline and requires known idle occupancy', async () => {
    let now = '2026-01-01T00:00:00.000Z'
    const { service, store } = await harness({ nowIso: () => now }).make()
    const root = await mkdtemp(join(tmpdir(), 'kun-tws-grace-'))
    roots.push(root)
    const repo = join(root, 'repo')
    await initRepo(repo, { 'a.txt': 'preserve\n' })
    const created = service.create(input(repo))
    const id = created.workspaceId
    const ready = await waitState(service, id, ['ready'])
    await service.registerAdeOwnership(id, { kind: 'worker', ownerId: 'unit-1' })
    let occupancy: 'idle' | 'unknown' = 'idle'
    service.setReclaimOccupancyProbe(() => occupancy)
    await service.recordReclaimClosureEvidence(id)
    const closed = await service.noteReclaimClosure(id)
    expect(closed.reclamation?.eligibleAt).toBe('2026-01-03T00:00:00.000Z')
    expect((await service.previewReclaim(id)).classification).toBe('attention')
    now = '2026-01-01T00:10:00.000Z'
    expect((await service.previewReclaim(id)).classification).toBe('safe')
    store.update(id, { reclamation: { status: 'pending', eligibleAt: now } })
    service.recoverInterrupted()
    now = '2026-01-02T23:59:59.999Z'
    expect((await service.reevaluateReclaim(id)).reclamation?.status).toBe('pending')
    now = closed.reclamation!.eligibleAt!
    occupancy = 'unknown'
    expect((await service.reevaluateReclaim(id)).reclamation?.status).toBe('pending')
    expect(await readFile(join(ready.path, 'a.txt'), 'utf8')).toBe('preserve\n')
    occupancy = 'idle'
    now = '2026-01-05T00:00:00.000Z'
    expect(await service.reevaluateReclaim(id)).toMatchObject({ state: 'ready',
      reclamation: { status: 'reclaimed', branchKept: true } })
    await expect(stat(ready.path)).rejects.toMatchObject({ code: 'ENOENT' })
    expect(await readFile(join(repo, 'a.txt'), 'utf8')).toBe('preserve\n')
  }, 30_000)

  it('only reclaims a desktop worktree from a fresh idle pressure preview after the full retention period', async () => {
    let now = '2026-01-01T00:00:00.000Z'
    const { service, store } = await harness({ nowIso: () => now, pressureOnly: true }).make()
    const root = await mkdtemp(join(tmpdir(), 'kun-tws-pressure-'))
    roots.push(root)
    const repo = join(root, 'repo')
    await initRepo(repo, { 'a.txt': 'keep\n' })
    const { workspaceId: id } = service.create(input(repo))
    const { path } = await waitState(service, id, ['ready'])
    await service.registerAdeOwnership(id, { kind: 'worker', ownerId: 'unit-1' })
    let busy = false
    service.setReclaimOccupancyProbe(() => busy ? 'in-use' : 'idle')
    await service.recordReclaimClosureEvidence(id)
    const closed = await service.noteReclaimClosure(id)
    expect(service.pressureCandidates()).toEqual([])
    expect(await service.previewPressure(id)).toBeNull()
    now = closed.reclamation!.eligibleAt!
    service.recoverInterrupted()
    await service.reevaluateReclaim(id)
    expect(service.pressureCandidates()).toMatchObject([{ workspaceId: id, worker: true, kind: 'unchanged' }])
    const before = store.get(id)
    const preview = await service.previewPressure(id)
    expect(preview?.version).toMatch(/^[a-f0-9]{64}$/)
    expect(store.get(id)).toBe(before)
    await expect(service.reclaim(id, preview!.version)).rejects.toThrow(/preview expired/)
    busy = true
    expect(await service.previewPressure(id)).toBeNull()
    await expect(service.reclaimPressure(id, preview!.version)).rejects.toThrow()
    busy = false
    await writeFile(join(path, 'a.txt'), 'unsaved\n')
    expect(await service.previewPressure(id)).toBeNull()
    await expect(service.reclaimPressure(id, preview!.version)).rejects.toThrow()
    expect(await readFile(join(path, 'a.txt'), 'utf8')).toBe('unsaved\n')
    await writeFile(join(path, 'a.txt'), 'keep\n')
    await service.setReclaimKeep(id, true)
    expect(service.pressureCandidates()).toEqual([])
    await expect(service.reclaimPressure(id, preview!.version)).rejects.toThrow()
    await service.setReclaimKeep(id, false)
    now = '2026-01-06T00:00:00.000Z'
    const expired = await service.previewPressure(id)
    now = '2026-01-06T00:05:00.000Z'
    await expect(service.reclaimPressure(id, expired!.version)).rejects.toThrow(/preview expired/)
    const fresh = await service.previewPressure(id)
    await expect(service.reclaimPressure(id, fresh!.version)).resolves.toMatchObject({ reclamation: { status: 'reclaimed' } })
    await expect(stat(path)).rejects.toMatchObject({ code: 'ENOENT' })
    expect(await readFile(join(repo, 'a.txt'), 'utf8')).toBe('keep\n')
  }, 30_000)

  it('reconciles interrupted automatic journals on desktop without replaying a deletion', async () => {
    let now = '2026-01-01T00:00:00.000Z'
    const { service, store } = await harness({ nowIso: () => now, pressureOnly: true }).make()
    const root = await mkdtemp(join(tmpdir(), 'kun-tws-pressure-recovery-'))
    roots.push(root)
    const repo = join(root, 'repo')
    await initRepo(repo, { 'a.txt': 'keep\n' })
    const { workspaceId: id } = service.create(input(repo))
    const ready = await waitState(service, id, ['ready'])
    await service.registerAdeOwnership(id, { kind: 'worker', ownerId: 'unit-1' })
    service.setReclaimOccupancyProbe(() => 'idle')
    await service.recordReclaimClosureEvidence(id)
    const closed = await service.noteReclaimClosure(id)
    now = closed.reclamation!.eligibleAt!
    const journal = {
      ...closed.reclamation, status: 'reclaiming' as const, operation: 'automatic' as const,
      branchTip: ready.baseRevision, requestVersion: 'a'.repeat(64)
    }
    store.update(id, { reclamation: journal })
    await store.flush()
    expect(await service.reevaluateReclaim(id)).toMatchObject({ reclamation: { status: 'pending' } })
    expect(service.get(id)?.reclamation?.requestVersion).toBeUndefined()
    expect(await readFile(join(ready.path, 'a.txt'), 'utf8')).toBe('keep\n')
    expect(service.pressureCandidates()).toEqual([])

    // Simulate crashing after Git removed the checkout but before the final store flush.
    await git(repo, ['worktree', 'remove', ready.path])
    store.update(id, { reclamation: journal })
    await store.flush()
    expect(await service.reevaluateReclaim(id)).toMatchObject({ reclamation: { status: 'reclaimed', branchKept: true } })
    expect((await gitOutput(repo, ['rev-parse', '--verify', ready.branch!])).trim()).toBe(ready.baseRevision)
    expect(await readFile(join(repo, 'a.txt'), 'utf8')).toBe('keep\n')
  }, 30_000)

  it('keeps an otherwise auto-eligible parallel result until a fresh manual confirmation', async () => {
    let now = '2026-01-01T00:00:00.000Z'
    const { service, store } = await harness({ nowIso: () => now }).make()
    const root = await mkdtemp(join(tmpdir(), 'kun-tws-parallel-'))
    roots.push(root)
    const repo = join(root, 'repo')
    await initRepo(repo, { 'a.txt': 'preserve\n' })
    const { workspaceId: id } = service.create(input(repo))
    const ready = await waitState(service, id, ['ready'])
    await service.registerAdeOwnership(id, { kind: 'worker', ownerId: 'unit-1' })
    service.setReclaimOccupancyProbe(() => 'idle')
    await service.recordReclaimClosureEvidence(id)
    const closed = await service.noteReclaimClosure(id)
    // Keep the fixture marker out of writes through the pre-batch strict schema.
    Object.defineProperty(store.get(id)!, 'parallelGroupId', { value: 'batch-1' })
    now = closed.reclamation!.eligibleAt!
    expect((await service.reevaluateReclaim(id)).reclamation?.status).toBe('pending')
    const preview = await service.previewReclaim(id)
    expect(preview.classification).toBe('safe')
    now = new Date(Date.parse(now) + 5 * 60_000).toISOString()
    await expect(service.reclaim(id, preview.version)).rejects.toThrow(/preview expired/)
    expect(await readFile(join(ready.path, 'a.txt'), 'utf8')).toBe('preserve\n')
    const fresh = await service.previewReclaim(id)
    await expect(service.reclaim(id, fresh.version)).resolves.toMatchObject({ reclamation: { status: 'reclaimed' } })
  }, 30_000)

  it('binds research closure evidence to the verified external report bytes', async () => {
    const { service } = await harness().make()
    const root = await mkdtemp(join(tmpdir(), 'kun-tws-research-proof-'))
    roots.push(root)
    const repo = join(root, 'repo')
    await initRepo(repo, { 'a.txt': 'preserve\n' })
    const id = service.create(input(repo)).workspaceId
    const ready = await waitState(service, id, ['ready'])
    await service.registerAdeOwnership(id, { kind: 'worker', ownerId: 'unit-1' })
    service.setReclaimOccupancyProbe(() => 'idle')
    const path = '.kun/research/report.md'
    const contents = Buffer.from('# Verified report\r\n')
    await mkdir(join(repo, '.kun', 'research'), { recursive: true })
    await writeFile(join(repo, path), contents)
    await service.recordReclaimClosureEvidence(id, { path, oid: '0'.repeat(64) })
    expect(service.get(id)?.deliveryEvidence).toBeUndefined()
    const oid = createHash('sha256').update(`blob ${contents.length}\0`).update(contents).digest('hex')
    await service.recordReclaimClosureEvidence(id, { path, oid })
    expect(service.get(id)?.deliveryEvidence).toMatchObject({ kind: 'research', report: { oid } })
    const preview = await service.previewReclaim(id)
    expect(preview.classification, preview.reason).toBe('safe')
    await writeFile(join(repo, path), '# Later user edit\n')
    await expect(service.reclaim(id, preview.version)).rejects.toThrow(/preview expired/)
    expect(await readFile(join(ready.path, 'a.txt'), 'utf8')).toBe('preserve\n')
    expect(await readFile(join(repo, path), 'utf8')).toBe('# Later user edit\n')
  }, 30_000)

  it('never starts Git reclamation if writing the intent journal fails', async () => {
    const { service, store } = await harness().make()
    const root = await mkdtemp(join(tmpdir(), 'kun-tws-journal-'))
    roots.push(root)
    const repo = join(root, 'repo')
    await initRepo(repo, { 'a.txt': 'preserve\n' })
    const created = service.create(input(repo))
    const ready = await waitState(service, created.workspaceId, ['ready'])
    const id = ready.workspaceId
    await service.registerAdeOwnership(id, { kind: 'worker', ownerId: 'unit-1' })
    service.setReclaimOccupancyProbe(() => 'idle')
    await service.recordReclaimClosureEvidence(id)
    expect(service.get(id)?.deliveryEvidence?.kind).toBe('no-change')
    const preview = await service.previewReclaim(id)
    expect(preview.classification, preview.reason).toBe('safe')
    const flush = vi.spyOn(store, 'flush').mockRejectedValueOnce(new Error('journal is not durable'))
    try {
      await expect(service.reclaim(id, preview.version)).rejects.toThrow('journal is not durable')
    } finally {
      flush.mockRestore()
    }
    expect(service.get(id)?.reclamation?.status).toBe('pending')
    expect(await readFile(join(ready.path, 'a.txt'), 'utf8')).toBe('preserve\n')
    expect((await gitOutput(repo, ['rev-parse', '--verify', ready.branch!])).trim()).toBe(ready.baseRevision)
  }, 30_000)

  it('creates a worktree from origin/HEAD when a remote default exists', async () => {
    const { make } = harness()
    const remote = await mkdtemp(join(tmpdir(), 'kun-tws-remote-'))
    roots.push(remote)
    const remoteSha = await initRepo(remote, { 'remote.txt': 'from remote\n' })
    const { service } = await make()
    const localRoot = await mkdtemp(join(tmpdir(), 'kun-tws-local-'))
    roots.push(localRoot)
    const repoDir = join(localRoot, 'repo')
    await initRepo(repoDir, { 'local.txt': 'local base\n' })
    await git(repoDir, ['remote', 'add', 'origin', remote])
    await git(repoDir, ['fetch', 'origin'])
    await git(repoDir, ['remote', 'set-head', 'origin', '--auto'])
    const record = service.create(input(repoDir))
    const done = await waitState(service, record.workspaceId, ['ready', 'failed'])
    expect(done.state).toBe('ready')
    expect(done.baseRevision).toBe(remoteSha)
    expect(done.branch).toMatch(/^kun\/test-task-/)
    expect(await stat(join(done.path, 'remote.txt'))).toBeTruthy()
  })

  it('falls back to the local branch when no remote exists', async () => {
    const { service } = await harness().make()
    const root = await mkdtemp(join(tmpdir(), 'kun-tws-local-'))
    roots.push(root)
    const repo = join(root, 'repo')
    const head = await initRepo(repo, { 'a.txt': 'a\n' })
    const record = service.create(input(repo))
    const done = await waitState(service, record.workspaceId, ['ready', 'failed'])
    expect(done.state).toBe('ready')
    expect(done.baseRevision).toBe(head)
    expect(await stat(join(done.path, 'a.txt'))).toBeTruthy()
  })

  it('fails start_from_unresolved on detached HEAD without a remote', async () => {
    const { service } = await harness().make()
    const root = await mkdtemp(join(tmpdir(), 'kun-tws-detached-'))
    roots.push(root)
    const repo = join(root, 'repo')
    const head = await initRepo(repo, { 'a.txt': 'a\n' })
    await git(repo, ['checkout', '--detach', head])
    const record = service.create(input(repo))
    const done = await waitState(service, record.workspaceId, ['ready', 'failed'])
    expect(done.state).toBe('failed')
    expect(done.lastError).toContain('start_from_unresolved')
  })

  it('fails clearly for worktree isolation in a non-git directory', async () => {
    const { service } = await harness().make()
    const dir = await mkdtemp(join(tmpdir(), 'kun-tws-plain-'))
    roots.push(dir)
    const record = service.create(input(dir))
    const done = await waitState(service, record.workspaceId, ['ready', 'failed'])
    expect(done.state).toBe('failed')
    expect(done.lastError).toContain('not a git repository')
  })

  it('marks a non-git directory ready immediately with directory isolation', async () => {
    const { service } = await harness().make()
    const dir = await mkdtemp(join(tmpdir(), 'kun-tws-plain-'))
    roots.push(dir)
    const record = service.create(input(dir, { isolation: 'directory' }))
    const done = await waitState(service, record.workspaceId, ['ready', 'failed'])
    expect(done.state).toBe('ready')
    expect(done.path).toBe(dir)
  })

  it('rejects branch-name argument injection via check-ref-format', async () => {
    const { service } = await harness().make()
    const root = await mkdtemp(join(tmpdir(), 'kun-tws-inject-'))
    roots.push(root)
    const repo = join(root, 'repo')
    await initRepo(repo, { 'a.txt': 'a\n' })
    const record = service.create(
      input(repo, { startFrom: { kind: 'branch', name: '--upload-pack=x' } })
    )
    const done = await waitState(service, record.workspaceId, ['ready', 'failed'])
    expect(done.state).toBe('failed')
    expect(done.lastError).toContain('invalid branch name')
  })

  it('serializes two concurrent creates against the same repository', async () => {
    const { service } = await harness().make()
    const root = await mkdtemp(join(tmpdir(), 'kun-tws-par-'))
    roots.push(root)
    const repo = join(root, 'repo')
    await initRepo(repo, { 'a.txt': 'a\n' })
    const first = service.create(input(repo))
    const second = service.create(input(repo, { ownerThreadId: 'other-task' }))
    const [a, b] = await Promise.all([
      waitState(service, first.workspaceId, ['ready', 'failed']),
      waitState(service, second.workspaceId, ['ready', 'failed'])
    ])
    expect(a.state).toBe('ready')
    expect(b.state).toBe('ready')
    expect(a.path).not.toBe(b.path)
  })

  it('marks a pre-aborted create cancelled', async () => {
    const { service } = await harness().make()
    const root = await mkdtemp(join(tmpdir(), 'kun-tws-cancel-'))
    roots.push(root)
    const repo = join(root, 'repo')
    await initRepo(repo, { 'a.txt': 'a\n' })
    const record = service.create(input(repo), AbortSignal.abort())
    const done = await waitState(service, record.workspaceId, ['ready', 'failed'])
    expect(done.state).toBe('failed')
    expect(done.lastError).toBe('cancelled')
  })

  it('records setup cancellation without deleting ignored or untracked data', async () => {
    const setupStarted = vi.fn()
    const { service } = await harness({
      projectConfig: async () => ({
        worktree: {
          sharedDirectories: [], copyFiles: [],
          setup: [{ name: 'wait', command: 'sleep', args: ['60'], timeoutMs: 60_000 }],
          checks: [], branchPrefix: 'kun/'
        }
      }),
      approvedSetup: async () => [
        { name: 'wait', command: 'sleep', args: ['60'], timeoutMs: 60_000 }
      ],
      setupRunner: {
        run: async (_id, cwd, _steps, signal) => {
          await writeFile(join(cwd, 'setup.local'), 'ignored setup output\n')
          await writeFile(join(cwd, 'scratch.txt'), 'untracked setup output\n')
          signal.throwIfAborted()
          return new Promise((_resolve, reject) => {
            signal.addEventListener('abort', () => reject(new Error('aborted')), { once: true })
            setupStarted()
          })
        }
      }
    }).make()
    const root = await mkdtemp(join(tmpdir(), 'kun-tws-cancel2-'))
    roots.push(root)
    const repo = join(root, 'repo')
    await initRepo(repo, { 'a.txt': 'a\n', '.gitignore': 'setup.local\n' })
    const record = service.create(input(repo))
    await vi.waitFor(() => expect(setupStarted).toHaveBeenCalled(), { timeout: 15_000, interval: 10 })
    service.cancel(record.workspaceId)
    const done = await waitState(service, record.workspaceId, ['failed'])
    expect(done.lastError).toBe('cancelled')
    expect(done.path).not.toBe(repo)
    await expect(readFile(join(done.path, 'setup.local'), 'utf8')).resolves.toBe('ignored setup output\n')
    await expect(readFile(join(done.path, 'scratch.txt'), 'utf8')).resolves.toBe('untracked setup output\n')
    const status = await gitOutput(done.path, ['status', '--porcelain=v1', '--ignored'])
    expect(status).toContain('!! setup.local\n')
    expect(status).toContain('?? scratch.txt\n')
    await expect(gitOutput(repo, ['worktree', 'list', '--porcelain'])).resolves.toContain(`branch refs/heads/${done.branch}\n`)
    await expect(gitOutput(repo, ['status', '--porcelain=v1'])).resolves.toBe('')
  })

  it('marks in-flight records failed on restart and retries them', async () => {
    const { make } = harness()
    const first = await make()
    const root = await mkdtemp(join(tmpdir(), 'kun-tws-restart-'))
    roots.push(root)
    const repo = join(root, 'repo')
    await initRepo(repo, { 'a.txt': 'a\n' })
    // Simulate a record stranded mid-create by a crashed process.
    const stranded = first.store.insert({
      workspaceId: 'tws_stranded01',
      ownerThreadId: 'thread-1',
      isolation: 'worktree',
      sourceRoot: repo,
      path: repo,
      startFrom: { kind: 'current-head' },
      state: 'creating',
      setup: { status: 'pending' },
      changedFiles: [],
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString()
    })
    expect(first.service.recoverInterrupted()).toBe(1)
    expect(first.store.get(stranded.workspaceId)?.state).toBe('failed')
    first.service.retry(stranded.workspaceId)
    const done = await waitState(first.service, stranded.workspaceId, ['ready', 'failed'])
    expect(done.state).toBe('ready')
  })

  it('emits a task_workspace event per progress step', async () => {
    const { make, drafts } = harness()
    const { service } = await make()
    const root = await mkdtemp(join(tmpdir(), 'kun-tws-events-'))
    roots.push(root)
    const repo = join(root, 'repo')
    await initRepo(repo, { 'a.txt': 'a\n' })
    const record = service.create(input(repo))
    await waitState(service, record.workspaceId, ['ready', 'failed'])
    const events = drafts.filter((draft) => draft.kind === 'task_workspace')
    expect(events.length).toBeGreaterThanOrEqual(3)
    for (const event of events) {
      expect(event.threadId).toBe('thread-1')
      if (event.kind === 'task_workspace') {
        expect(event.taskWorkspace.workspaceId).toBe(record.workspaceId)
      }
    }
    const last = events.at(-1)
    expect(last?.kind === 'task_workspace' && last.taskWorkspace.state).toBe('ready')
  })

  it('marks unapproved declared setup as not-approved and still ready', async () => {
    const { service } = await harness({
      projectConfig: async () => ({
        worktree: {
          sharedDirectories: [], copyFiles: [],
          setup: [{ name: 'install', command: 'bun', args: ['install'], timeoutMs: 5_000 }],
          checks: [], branchPrefix: 'kun/'
        }
      }),
      // No approvedSetup grant: declared steps stay unapproved.
      approvedSetup: async () => []
    }).make()
    const root = await mkdtemp(join(tmpdir(), 'kun-tws-unapproved-'))
    roots.push(root)
    const repo = join(root, 'repo')
    await initRepo(repo, { 'a.txt': 'a\n' })
    const record = service.create(input(repo))
    const done = await waitState(service, record.workspaceId, ['ready', 'failed'])
    expect(done.state).toBe('ready')
    expect(done.setup.status).toBe('not-approved')
  })

  it('markReady rescues a failed setup record', async () => {
    const { service } = await harness({
      projectConfig: async () => ({
        worktree: {
          sharedDirectories: [], copyFiles: [],
          setup: [{ name: 'boom', command: 'false', args: [], timeoutMs: 5_000 }],
          checks: [], branchPrefix: 'kun/'
        }
      }),
      approvedSetup: async () => [{ name: 'boom', command: 'false', args: [], timeoutMs: 5_000 }],
      setupRunner: { run: async () => ({ status: 'failed' as const }) }
    }).make()
    const root = await mkdtemp(join(tmpdir(), 'kun-tws-markready-'))
    roots.push(root)
    const repo = join(root, 'repo')
    await initRepo(repo, { 'a.txt': 'a\n' })
    const record = service.create(input(repo))
    const failed = await waitState(service, record.workspaceId, ['failed'])
    expect(failed.setup.status).toBe('failed')
    const ready = service.markReady(record.workspaceId)
    expect(ready.state).toBe('ready')
  })
})
