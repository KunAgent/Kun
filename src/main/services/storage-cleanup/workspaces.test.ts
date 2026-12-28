import { link, mkdir, mkdtemp, readFile, realpath, rm, symlink, utimes, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  DEFAULT_WORKSPACE_RULES as rules, WORKSPACE_LOW_BYTES, type WorkspaceProtection
} from '../../../shared/workspace-cleanup'
import { storageCleanupLocations } from './paths'
import { StorageCleanupService } from './service'

const tempDirs: string[] = []
afterEach(async () => {
  await Promise.all(tempDirs.splice(0).map(dir => rm(dir, { recursive: true, force: true })))
})

const now = new Date('2026-03-01T00:00:00.000Z')
const version = 'a'.repeat(64)
const idle: WorkspaceProtection = { threadIds: [], workspaceIds: [], paths: [] }

async function setup(count = 1) {
  const dir = await realpath(await mkdtemp(join(tmpdir(), 'kun-workspace-pressure-')))
  tempDirs.push(dir)
  const paths = { kunHome: join(dir, 'home'), userData: join(dir, 'settings'), dataDir: join(dir, 'data') }
  const root = storageCleanupLocations.taskWorktrees(paths)
  const candidates = await Promise.all(Array.from({ length: count }, async (_, i) => {
    const workspaceId = `tws_worktree${i}`
    const path = join(root, 'repo-12345678', workspaceId)
    await mkdir(path, { recursive: true })
    await writeFile(join(path, 'file'), 'fixture')
    return {
      workspaceId, path, ownerThreadId: `owner-${i}`, title: `Task ${i}`, unitId: i ? `worker-${i}` : undefined,
      updatedAt: new Date(now.getTime() - (30 - i) * 86_400_000).toISOString(),
      worker: i > 0, hasCopies: false, kind: i === 0 ? 'merged' : 'unchanged'
    }
  }))
  const freeBytes = vi.fn(async (_path: string): Promise<number | undefined> => WORKSPACE_LOW_BYTES - 1)
  const protection = vi.fn(async (): Promise<WorkspaceProtection | null> => idle)
  const reclaim = vi.fn(async (workspaceId: string, _body: { version: string }) => ({ workspaceId, reclaimed: true }))
  const request = vi.fn(async (url: string, body?: { version: string }): Promise<unknown> => {
    if (url === '/v1/storage/workspaces' && !body) return { candidates }
    const entry = candidates.find(item => url.startsWith(`/v1/storage/workspaces/${item.workspaceId}/`))
    if (entry && url.endsWith('/preview') && !body) return { preview: { ...entry, version } }
    if (entry && url.endsWith('/reclaim') && body) return reclaim(entry.workspaceId, body)
    throw new Error(`Unexpected request: ${url}`)
  })
  const connect = vi.fn(async () => request)
  let clock = now
  const advance = (minutes: number) => { clock = new Date(clock.getTime() + minutes * 60_000) }
  const restart = () => new StorageCleanupService({
    paths: async () => paths, now: () => clock, runtime: { preview: vi.fn(), apply: vi.fn() },
    clearBrowserCaches: vi.fn(), notify: vi.fn(), workspaceHost: { freeBytes, protection, connect, outputTemp: dir }
  })
  return { advance, dir, paths, root, candidates, freeBytes, protection, connect, request, reclaim, restart, service: restart() }
}

describe('low disk space worktree cleanup', () => {
  it('retries an unavailable scheduled probe five minutes later, not next week', async () => {
    const { service, freeBytes, protection, advance, reclaim } = await setup()
    freeBytes.mockResolvedValue(2 * WORKSPACE_LOW_BYTES)
    await service.saveWorkspaceCleanup(rules, true)
    advance(7 * 24 * 60)
    protection.mockResolvedValueOnce(null)
    await service.onWorkspacePressure()
    expect(reclaim).not.toHaveBeenCalled()
    expect((await service.status()).config.workspaceCleanup?.lastScheduledAt).toBeUndefined()
    expect(await service.history()).toMatchObject([{ status: 'retry', issues: [{ reason: 'unavailable' }] }])
    advance(5)
    await service.onWorkspacePressure()
    expect(reclaim).toHaveBeenCalledTimes(1)
    expect((await service.status()).config.workspaceCleanup?.lastScheduledAt).toBe('2026-03-08T00:05:00.000Z')
    await service.onWorkspacePressure()
    expect(reclaim).toHaveBeenCalledTimes(1)
  })

  it('keeps the weekly check due when the runtime cannot verify occupancy, even with an idle desktop', async () => {
    const { service, candidates, request, reclaim, advance, freeBytes } = await setup()
    freeBytes.mockResolvedValue(2 * WORKSPACE_LOW_BYTES)
    await service.saveWorkspaceCleanup(rules, true)
    advance(7 * 24 * 60)
    const unavailable = () => request.mockResolvedValueOnce({ candidates }).mockResolvedValueOnce({ preview: null, unavailable: true })
    unavailable()
    expect(await service.previewWorkspaces(rules)).toMatchObject({ unavailable: true, items: [], skipped: 1 })
    unavailable()
    await service.onWorkspacePressure()
    expect(reclaim).not.toHaveBeenCalled()
    expect((await service.status()).config.workspaceCleanup?.lastScheduledAt).toBeUndefined()
    expect(await service.history()).toMatchObject([{ status: 'retry', issues: [{ reason: 'unavailable', workspaceId: candidates[0]!.workspaceId }] }])
    advance(5)
    await service.onWorkspacePressure()
    expect(reclaim).toHaveBeenCalledTimes(1)
    expect((await service.status()).config.workspaceCleanup?.lastScheduledAt).toBe('2026-03-08T00:05:00.000Z')
  })

  it('records a partial pass and fresh review instead of consuming a weekly check or replaying failed grants', async () => {
    const { service, freeBytes, advance, reclaim } = await setup(2)
    freeBytes.mockResolvedValue(2 * WORKSPACE_LOW_BYTES)
    await service.saveWorkspaceCleanup(rules, true)
    advance(8 * 24 * 60)
    reclaim.mockResolvedValueOnce({ workspaceId: 'tws_worktree0', reclaimed: true }).mockRejectedValueOnce(new Error('offline'))
    await service.onWorkspacePressure()
    expect((await service.status()).config.workspaceCleanup?.lastScheduledAt).toBeUndefined()
    expect(await service.history()).toMatchObject([{ status: 'partial', workspaces: 1, issues: [{ reason: 'failed' }] }])
    const plan = await service.previewWorkspaces(rules)
    const run = { previewId: plan.previewId!, confirmed: true as const, actionIds: [plan.details![0]!.actionId!] }
    reclaim.mockRejectedValueOnce(new Error('offline'))
    expect(await service.runWorkspaces(run)).toMatchObject({ status: 'failed', skipped: 1 })
    await expect(service.runWorkspaces(run)).rejects.toThrow('expired')
  })

  it('groups by source project and only sends a branch grant on a separately confirmed merged checkout', async () => {
    const { service, candidates, freeBytes, reclaim } = await setup(2)
    for (const item of candidates) Object.assign(item, { repositoryRoot: '/project', pinned: false, branch: 'feature', mergedBranch: !item.worker })
    const plan = await service.previewWorkspaces(rules)
    expect(plan.projects).toEqual([{ path: '/project', count: 2, bytes: plan.items.reduce((sum, row) => sum + row.bytes, 0) }])
    expect(plan.details?.[0]).toMatchObject({ pinned: false, mergedBranch: true })
    freeBytes.mockResolvedValueOnce(100).mockResolvedValueOnce(142)
    reclaim.mockImplementation(async workspaceId => ({ workspaceId, reclaimed: true, branchKept: false }))
    expect(await service.runWorkspaces({ previewId: plan.previewId!, confirmed: true, deleteMergedBranches: true,
      actionIds: plan.details!.map(row => row.actionId!) })).toMatchObject({ status: 'completed', deletedBranches: 1, actualBytes: 42 })
    expect(reclaim.mock.calls).toEqual([[candidates[0]!.workspaceId, { version, deleteMergedBranch: true }], [candidates[1]!.workspaceId, { version }]])
    const next = await service.previewWorkspaces(rules)
    await service.runWorkspaces({ previewId: next.previewId!, confirmed: true, actionIds: [next.details![0]!.actionId!] })
    expect(reclaim).toHaveBeenLastCalledWith(candidates[0]!.workspaceId, { version })
  })

  it('only offers old private foreground spills, and never moves them without a current manual selection', async () => {
    const { dir, service, restart } = await setup()
    const valid = join(dir, 'kun-bash-123456789abcdef0.log')
    const hard = join(dir, 'kun-bash-aaaaaaaaaaaaaaaa.log')
    const old = new Date('2026-01-01')
    for (const path of [valid, hard, join(dir, 'build.log')]) {
      await writeFile(path, 'output', { mode: 0o600 })
      await utimes(path, old, old)
    }
    await link(hard, join(dir, 'shared'))
    await symlink(valid, join(dir, 'kun-bash-bbbbbbbbbbbbbbbb.log'))
    await writeFile(join(dir, 'kun-bash-cccccccccccccccc.log'), 'recent', { mode: 0o600 })
    await service.saveWorkspaceCleanup({ ...rules, caches: true }, true)
    await service.onWorkspacePressure()
    expect(await readFile(valid, 'utf8')).toBe('output')
    const preview = async () => {
      const plan = await service.previewWorkspaces(rules)
      const rows = plan.details!.filter(row => row.reason === 'agentOutput')
      expect(rows).toMatchObject([{ verdict: 'review', path: valid }])
      return { previewId: plan.previewId!, confirmed: true as const, actionIds: [rows[0]!.actionId!] }
    }
    const stale = await preview()
    await writeFile(valid, 'changed')
    await utimes(valid, old, old)
    expect(await service.runWorkspaces(stale)).toMatchObject({ status: 'retry', quarantined: 0 })
    expect(await service.runWorkspaces(await preview())).toMatchObject({ status: 'completed', quarantined: 1 })
    const reopened = restart()
    const { trash } = await reopened.status()
    expect(trash.runs).toMatchObject([{ original: valid, protected: false }])
    expect(await reopened.restoreTrashRun(trash.runs[0]!.runId)).toMatchObject({ restored: 1 })
    expect(await readFile(valid, 'utf8')).toBe('changed')
  })

  it('persists validated creation limits on the workspace volume independently of cleanup consent', async () => {
    const { service, restart } = await setup()
    const worktreeLimits = { maxWorktrees: 5, minFreeGiB: 10 }
    await service.updateConfig({ worktreeLimits })
    await expect(service.updateConfig({ worktreeLimits: { ...worktreeLimits, maxWorktrees: 0 } })).rejects.toThrow()
    expect(await restart().status()).toMatchObject({ state: 'off', worktreeLimits })
  })

  it('does not inherit weekly consent and rejects a changed grant on restart', async () => {
    const { paths, service, restart, connect, freeBytes } = await setup()
    await service.enable(30)
    await service.onWorkspacePressure()
    expect(freeBytes).not.toHaveBeenCalled()
    await service.saveWorkspaceCleanup(rules, true)
    const config = storageCleanupLocations.config(paths)
    const saved = JSON.parse(await readFile(config, 'utf8'))
    saved.workspaceCleanup.rules.selected.push('archived')
    await writeFile(config, JSON.stringify(saved))
    const next = restart()
    expect((await next.status()).config.workspaceCleanup?.consent).toBeUndefined()
    await next.onWorkspacePressure()
    expect(connect).not.toHaveBeenCalled()
    await expect(next.saveWorkspaceCleanup({ selected: [], idleDays: 30 }, true)).rejects.toThrow()
    await expect(next.saveWorkspaceCleanup({ selected: ['merged', 'merged'], idleDays: 1 }, true)).rejects.toThrow()
  })

  it('previews only, matches any rule at the exact idle boundary and counts each worktree once', async () => {
    const { service, candidates, freeBytes, reclaim } = await setup(2)
    const [first, second] = candidates
    candidates.push(first!)
    freeBytes.mockResolvedValue(WORKSPACE_LOW_BYTES * 3)
    const plan = await service.previewWorkspaces({ selected: ['archived', 'inactive', 'merged'], idleDays: 30 })
    expect(plan.items).toEqual([{
      workspaceId: first!.workspaceId, path: first!.path, title: first!.title,
      bytes: expect.any(Number), matches: ['archived', 'inactive', 'merged']
    }])
    expect((await service.previewWorkspaces({ selected: ['unchanged'], idleDays: 30 })).items)
      .toMatchObject([{ workspaceId: second!.workspaceId, matches: ['unchanged'] }])
    expect(reclaim).not.toHaveBeenCalled()
    expect((await service.status()).config.workspaceCleanup).toBeUndefined()
    expect(await service.history()).toEqual([])
  })

  it('runs on a separate grant, checks the checkout volume, stops at recovery and records successes', async () => {
    const { service, restart, candidates, root, connect, freeBytes, reclaim } = await setup(3)
    await service.saveWorkspaceCleanup(rules, true)
    const next = restart()
    expect((await next.status()).state).toBe('off')
    freeBytes.mockResolvedValueOnce(undefined).mockResolvedValueOnce(WORKSPACE_LOW_BYTES)
    await next.onWorkspacePressure()
    await next.onWorkspacePressure()
    expect(connect).not.toHaveBeenCalled()
    freeBytes.mockClear()
    freeBytes.mockImplementation(async () => reclaim.mock.calls.length ? WORKSPACE_LOW_BYTES : 0)
    await next.onWorkspacePressure()
    expect(freeBytes.mock.calls.map(([path]) => path)).toEqual([root, candidates[0]!.path, root])
    expect(reclaim.mock.calls).toEqual([[candidates[0]!.workspaceId, { version }]])
    expect(await next.history()).toMatchObject([{ reason: 'workspacePressure', workspaces: 1 }])
    await next.saveWorkspaceCleanup(rules, false)
    await restart().onWorkspacePressure()
    expect(connect).toHaveBeenCalledTimes(1)
  })

  it('skips copied data, paths outside the managed root, live owners, editors and aliases to unsaved files', async () => {
    const { service, candidates, dir, protection, request } = await setup(6)
    candidates[0]!.hasCopies = true
    candidates[1]!.path = join(dir, 'elsewhere', candidates[1]!.workspaceId)
    await mkdir(candidates[1]!.path, { recursive: true })
    const alias = join(dir, 'editor-link')
    await symlink(candidates[5]!.path, alias, 'junction')
    protection.mockResolvedValue({
      workspaceIds: [candidates[2]!.workspaceId], threadIds: [candidates[3]!.unitId!],
      paths: [join(candidates[4]!.path, 'file'), join(alias, 'new-file')]
    })
    expect(await service.previewWorkspaces(rules)).toMatchObject({ items: [], skipped: 6 })
    expect(request).toHaveBeenCalledTimes(1)
  })

  it('fails closed if a desktop check fails or changes, or if space recovers during inspection', async () => {
    const { service, protection, freeBytes, reclaim } = await setup()
    await service.saveWorkspaceCleanup(rules, true)
    protection.mockResolvedValueOnce(null).mockResolvedValueOnce(idle).mockResolvedValueOnce({ ...idle, threadIds: ['owner-0'] })
    await service.onWorkspacePressure()
    await service.onWorkspacePressure()
    freeBytes.mockResolvedValueOnce(10).mockResolvedValueOnce(WORKSPACE_LOW_BYTES)
    await service.onWorkspacePressure()
    expect(reclaim).not.toHaveBeenCalled()
    expect(await service.history()).toEqual([])
  })

  it('cancels a pass when consent is revoked between preview and removal', async () => {
    const { service, protection, reclaim } = await setup(2)
    await service.saveWorkspaceCleanup(rules, true)
    protection.mockResolvedValueOnce(idle).mockImplementationOnce(async () => {
      await service.saveWorkspaceCleanup(rules, false)
      return idle
    })
    await service.onWorkspacePressure()
    expect(protection).toHaveBeenCalledTimes(2)
    expect(reclaim).not.toHaveBeenCalled()
  })

  it('limits each pass and counts only acknowledgements from the same worktree', async () => {
    const { service, reclaim } = await setup(8)
    await service.saveWorkspaceCleanup(rules, true)
    reclaim.mockResolvedValueOnce({ workspaceId: 'other', reclaimed: true })
    await service.onWorkspacePressure()
    expect(reclaim).toHaveBeenCalledTimes(6)
    expect(await service.history()).toMatchObject([{ reason: 'workspacePressure', workspaces: 5 }])
  })
})
