import { mkdir, mkdtemp, realpath, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { TaskWorkspaceRecord } from '../contracts/task-workspace.js'
import { TaskWorkspaceReclamationService } from '../workspace-tasks/task-workspace-reclamation.js'
import { TaskWorkspaceStore } from '../workspace-tasks/task-workspace-store.js'
import { adeDispatchesFile } from './ade-paths.js'
import { FileRaceStore } from './race.js'
import { NOW, childRun, setupAdeStores, teardownAdeStores, turnRecord, workerRecord, workerThread, type AdeStores } from './manager-controls-test-support.js'
import { createAdeReclaimOccupancyProbe, withAdeWorkspacePathUse } from './workspace-reclaim.js'

let stores: AdeStores
let record: TaskWorkspaceRecord

beforeEach(async () => {
  stores = await setupAdeStores()
  const sourceRoot = await realpath(stores.dataDir)
  const path = join(sourceRoot, 'checkout')
  await mkdir(path)
  record = {
    workspaceId: 'tws_1', ownerThreadId: 'thr_mgr', unitId: 'wrk_1', label: 'fixture',
    isolation: 'worktree', path, sourceRoot, repositoryRoot: sourceRoot,
    state: 'integrated', startFrom: { kind: 'default-branch' }, setup: { status: 'skipped' },
    changedFiles: [], createdAt: NOW, updatedAt: NOW, adeOwnership: { kind: 'worker', ownerId: 'wrk_1', closedAt: NOW }
  }
  await stores.teams.upsertWorker('thr_mgr', workerRecord({ state: 'released', releasedAt: NOW }))
})

afterEach(async () => { await teardownAdeStores(stores) })

function fixture() {
  const races = new FileRaceStore(stores.dataDir, () => NOW)
  const listPage = vi.fn(async () => ({ threads: await stores.threads.list(), hasMore: false }))
  const jobs = vi.fn<Parameters<typeof createAdeReclaimOccupancyProbe>[0]['jobs']>(async () => 'idle')
  const probe = createAdeReclaimOccupancyProbe({
    teams: stores.teams, dispatches: stores.dispatches, races,
    threads: { get: (id) => stores.threads.get(id), listPage }, childRuns: stores.childRuns,
    intents: { get: async () => null }, terminals: { list: async () => [] }, jobs
  })
  return { probe, races, jobs, listPage }
}

describe('ADE reclaim occupancy', () => {
  it('requires an archived, unpinned, matching owner for automatic top-level cleanup only', async () => {
    const { probe } = fixture()
    const task = { ...record, adeOwnership: undefined, unitId: undefined, ownerThreadId: 'task' }
    expect(await probe(task, true)).toBe('unknown')
    const owner = workerThread({ id: 'task', workspace: task.path, taskWorkspaceId: task.workspaceId })
    await stores.threads.upsert(owner)
    expect(await probe(task, true)).toBe('in-use')
    expect(await probe(task, false)).toBe('idle')
    await stores.threads.upsert({ ...owner, status: 'archived', pinned: true })
    expect(await probe(task, true)).toBe('in-use')
    await stores.threads.upsert({ ...owner, status: 'archived' })
    expect(await probe(task, true)).toBe('idle')
    expect(await probe({ ...task, workspaceId: 'another' }, true)).toBe('unknown')
  })

  it('distinguishes positively idle from failed and incomplete inventories', async () => {
    const { probe, jobs, listPage } = fixture()
    expect(await probe(record)).toBe('idle')
    jobs.mockResolvedValueOnce('unknown')
    expect(await probe(record)).toBe('unknown')
    listPage.mockRejectedValueOnce(new Error('index I/O failure'))
    expect(await probe(record)).toBe('unknown')
    listPage.mockResolvedValueOnce({ threads: [], hasMore: true })
    expect(await probe(record)).toBe('unknown')
    expect(await probe({ ...record, adeOwnership: { kind: 'worker', ownerId: 'missing' } })).toBe('unknown')
  })

  it('does not interpret a corrupt persisted dispatch inventory as idle', async () => {
    const { probe } = fixture()
    await writeFile(adeDispatchesFile(stores.dataDir, 'thr_mgr'), '{truncated', 'utf8')
    expect(await probe(record)).toBe('unknown')
  })

  it('never calls the Git adapter when occupancy becomes unknown after the safe preview', async () => {
    const { probe, jobs } = fixture()
    const store = new TaskWorkspaceStore({ dataDir: stores.dataDir })
    const { adeOwnership: _legacyOwner, ...legacy } = record
    const managed = store.insert({ ...legacy, workspaceId: 'tws_fixture01', baseRevision: '1'.repeat(40) })
    await store.flush()
    const evaluate = vi.fn(async () => ({ classification: 'safe' as const, reason: 'fixture', fingerprint: 'fixture' }))
    const execute = vi.fn(async () => ({ branchKept: false }))
    const service = new TaskWorkspaceReclamationService({
      worktreeRoot: stores.dataDir,
      store, git: { evaluate, execute }, nowIso: () => NOW, emit: () => undefined,
      withGitWrite: async (_repo, operation) => operation()
    })
    service.setProbe(probe)
    const preview = await service.preview(managed.workspaceId)
    expect(preview.classification).toBe('safe')
    jobs.mockResolvedValueOnce('unknown')
    await expect(service.reclaim(managed.workspaceId, preview.version)).rejects.toThrow()
    expect(evaluate).toHaveBeenCalledTimes(1)
    expect(execute).not.toHaveBeenCalled()
    expect(store.get(managed.workspaceId)).toMatchObject({ state: 'integrated' })
  })

  it('holds an unfinished race, a queued dispatch and a user takeover', async () => {
    const { probe, races } = fixture()
    await races.create({
      raceId: 'race_1', teamId: 'thr_mgr', label: 'race', task: 'compare', state: 'ready',
      contenders: [{ workerId: 'wrk_1', harnessId: 'kun', label: 'a' }, { workerId: 'wrk_2', harnessId: 'kun', label: 'b' }],
      createdAt: NOW, updatedAt: NOW, deadlineAt: NOW
    })
    expect(await probe(record)).toBe('in-use')
    await stores.dispatches.create({
      dispatchId: 'dsp_1', teamId: 'thr_mgr', workerId: 'wrk_1', parentTurnId: 'turn_parent',
      title: 'pending', task: 'follow up', mode: 'queue', state: 'pending', createdAt: NOW, updatedAt: NOW
    })
    const withoutRace = createAdeReclaimOccupancyProbe({
      teams: stores.teams, dispatches: stores.dispatches, races: { list: async () => [] },
      threads: { get: (id) => stores.threads.get(id), listPage: async () => ({ threads: [], hasMore: false }) },
      childRuns: stores.childRuns, intents: { get: async () => null }, terminals: { list: async () => [] }, jobs: async () => 'idle'
    })
    expect(await withoutRace(record)).toBe('in-use')
    await stores.dispatches.update('thr_mgr', 'dsp_1', { state: 'cancelled' })
    await stores.teams.updateWorker('thr_mgr', 'wrk_1', { control: 'user' })
    expect(await withoutRace(record)).toBe('in-use')
  })

  it('finds running children and queued turns using a nested or aliased workspace', async () => {
    const { probe } = fixture()
    const nested = join(record.path, 'nested')
    await mkdir(nested)
    const alias = join(record.sourceRoot, 'alias')
    await symlink(nested, alias, 'junction')
    await stores.threads.upsert({ ...workerThread({ id: 'side', workspace: record.sourceRoot,
      additionalWorkspaces: [alias] }), turns: [turnRecord({ threadId: 'side', status: 'queued' })] })
    expect(await probe(record)).toBe('in-use')
    await stores.threads.delete('side')
    await stores.childRuns.upsert(childRun({ id: 'other', workspace: nested }))
    expect(await probe(record)).toBe('in-use')
  })

  it('routes path aliases and extra roots through shared admission, refusing the operation if occupied by reclaim', async () => {
    const other = await mkdtemp(join(tmpdir(), 'kun-ade-reclaim-alias-'))
    try {
      const alias = join(other, 'alias')
      await symlink(record.path, alias, 'junction')
      const workspaces = {
        list: () => [record],
        withReclaimUse: vi.fn(async (_id: string, _operation: () => unknown) => { throw new Error('reclaiming') })
      }
      const operation = vi.fn(async () => undefined)
      await expect(withAdeWorkspacePathUse(workspaces, record.sourceRoot, operation, undefined, [alias])).rejects.toThrow('reclaiming')
      expect(workspaces.withReclaimUse).toHaveBeenCalledWith(record.workspaceId, expect.any(Function))
      expect(operation).not.toHaveBeenCalled()
    } finally {
      await rm(other, { recursive: true, force: true })
    }
  })
})