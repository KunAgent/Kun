import { execFile } from 'node:child_process'
import { link, mkdir, mkdtemp, readFile, realpath, rm, stat, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { Router } from '../router.js'
import { createManagerRuntime } from '../runtime-composition-manager.js'
import { registerTeamsRoutes } from './register-teams-routes.js'
import { loadKunProjectConfig } from '../../config/project-config.js'
import { AgentDispatchIntentSchema } from '../../contracts/agent-dispatch-intents.js'
import { kunToolPermissionModeSettings } from '../../contracts/policy.js'
import { AgentDispatchService, stableAgentDispatchIntentId } from '../../delegation/agent-dispatch-service.js'
import { FileAgentDispatchIntentStore } from '../../delegation/agent-dispatch-intent-store.js'
import { managerCtx, seedDispatch, seedWorker, setupAdeStores } from '../../ade/manager-controls-test-support.js'
import { workerDispatchIds } from '../../ade/worker-dispatch-ids.js'
import { captureReviewRevision } from '../../workspace-tasks/review-revision.js'
import type { JsonResponse } from '../response.js'
import type { ServerRuntime } from './server-runtime.js'
import { TaskWorkspaceStore } from '../../workspace-tasks/task-workspace-store.js'
import { TaskWorkspaceService } from '../../workspace-tasks/task-workspace-service.js'
import { createWorktreeLifecycle } from '../../workspace-tasks/worktree-lifecycle.js'
import {
  assertWorkspaceWriteFence,
  workspaceCommitGit,
  workspaceGit,
  withWorkspaceWriteCommit
} from '../../workspace-tasks/workspace-git.js'
import { registerTaskWorkspaceRoutes } from './register-task-workspace-routes.js'
import { AttributionLedger, lineHashesFor } from '../../ade/attribution-ledger.js'

const execFileAsync = promisify(execFile)
const tempDirs: string[] = []
const stores: TaskWorkspaceStore[] = []

afterEach(async () => {
  await Promise.all(stores.splice(0).map((store) => store.flush()))
  while (tempDirs.length) await rm(tempDirs.pop()!, { recursive: true, force: true })
})

async function tempDir(prefix: string): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

async function git(cwd: string, args: string[]): Promise<void> {
  await execFileAsync('git', ['-C', cwd, ...args], { encoding: 'utf8' })
}

async function harness(nowIso?: () => string) {
  const dataDir = await tempDir('kun-tws-route-data-')
  const worktreeRoot = join(await realpath(await tempDir('kun-tws-route-wt-')), 'worktrees', 'tasks')
  const repo = join(await tempDir('kun-tws-route-repo-'), 'repo')
  await mkdir(repo, { recursive: true })
  await git(repo, ['init'])
  await git(repo, ['config', 'user.email', 'tw-route@example.test'])
  await git(repo, ['config', 'user.name', 'TW Route'])
  await writeFile(join(repo, 'a.txt'), 'a\n')
  await git(repo, ['add', '.'])
  await git(repo, ['commit', '-m', 'base'])
  const store = new TaskWorkspaceStore({ dataDir, flushDelayMs: 1 })
  await store.load()
  stores.push(store)
  const artifactContents = new Map<string, string>()
  let artifactSeq = 0
  const artifacts = {
    put: async (input: { content: string }) => {
      artifactSeq += 1
      const id = `art-${artifactSeq}`
      artifactContents.set(id, input.content)
      return { meta: { id } }
    },
    get: async (id: string) => artifactContents.get(id) ?? null
  }
  const service = new TaskWorkspaceService({
    store,
    ...(nowIso ? { nowIso, pressureOnly: true } : {}),
    lifecycle: createWorktreeLifecycle({
      git: workspaceGit,
      commitGit: workspaceCommitGit,
      fence: assertWorkspaceWriteFence,
      withCommit: withWorkspaceWriteCommit
    }),
    worktreeRoot,
    artifacts
  })
  const attribution = new AttributionLedger(dataDir, () => '2026-01-01T00:00:00Z')
  const changeRequests = {
    statusCalls: [] as string[],
    createCalls: [] as Array<{ id: string; body: unknown }>,
    statusResult: {
      available: false as const,
      forge: 'github' as const,
      reason: 'gh-not-authed' as const,
      request: null
    },
    createResult: {
      ok: true as const,
      request: {
        provider: 'github' as const,
        number: 34,
        url: 'https://github.com/org/repo/pull/34',
        title: 'My PR',
        state: 'open' as const,
        checks: [],
        checkedAt: 't'
      }
    },
    status: async (id: string) => {
      changeRequests.statusCalls.push(id)
      return changeRequests.statusResult
    },
    create: async (id: string, body: unknown) => {
      changeRequests.createCalls.push({ id, body })
      return changeRequests.createResult
    }
  }
  const router = new Router()
  registerTaskWorkspaceRoutes(router, {
    runtimeToken: 'test-token',
    insecure: false,
    taskWorkspaces: service,
    attribution,
    changeRequests,
    ade: {
      stores: {
        teams: {
          list: async () => [{
            teamId: 'team_1',
            workers: [{ workerId: 'thr_w1', label: 'Worker A' }]
          }]
        }
      }
    },
    graph: { artifacts }
  } as unknown as ServerRuntime)
  const request = async (
    method: string,
    path: string,
    body?: unknown,
    authorized = true
  ): Promise<JsonResponse> => {
    const route = router.match(method, new URL(path, 'http://local.test').pathname)!
    expect(route, `${method} ${path} should route`).toBeTruthy()
    return route.handler(
      new Request(`http://local.test${path}`, {
        method,
        headers: {
          ...(authorized ? { authorization: 'Bearer test-token' } : {}),
          'content-type': 'application/json'
        },
        ...(body !== undefined ? { body: JSON.stringify(body) } : {})
      }),
      { params: route.params }
    ) as Promise<JsonResponse>
  }
  return { service, request, repo, attribution, changeRequests, router }
}

async function waitTerminal(
  service: TaskWorkspaceService,
  id: string
): Promise<void> {
  await vi.waitFor(() => {
    const record = service.get(id)
    if (!record || record.state === 'creating' || record.state === 'setting-up') {
      throw new Error(`waiting; state=${record?.state}`)
    }
  }, { timeout: 15_000, interval: 10 })
}

async function parallelHarness(ultra = true) {
  const { service, request, repo, router, attribution } = await harness()
  const ade = await setupAdeStores()
  tempDirs.push(ade.dataDir)
  const teamId = 'thr_mgr'
  const source = { threadId: teamId, turnId: 'turn_mgr_1', toolCallId: ultra ? 'call_kun_ultra_workers_42' : 'call_batch' }
  const intentId = stableAgentDispatchIntentId({ kind: 'worker', source })
  const startRequestId = `${intentId}:start`
  const { workerId, dispatchId } = workerDispatchIds({ startRequestId, replacementCount: 0 }, 0)
  const store = new FileAgentDispatchIntentStore(ade.dataDir)
  const agentDispatchService = new AgentDispatchService({ store, applicationSessionId: 'review' })
  const nowIso = () => new Date().toISOString()
  await mkdir(join(repo, '.kun'))
  const config = join(repo, '.kun/project.json')
  await writeFile(config, JSON.stringify({ version: 1, worktree: { checks: [{
    name: 'unit', command: process.execPath, args: ['-e', "require('node:assert').equal(require('node:fs').readFileSync('a.txt','utf8').trim(),'updated')"]
  }] } }))
  await git(repo, ['add', '.kun/project.json'])
  await git(repo, ['commit', '-m', 'declare checks'])
  const signal = new AbortController().signal
  const pin = await service.resolveParallelStart(repo, { kind: 'current-head' }, signal)
  const { workspaceId } = service.create({ ownerThreadId: teamId, unitId: workerId, sourceRoot: repo,
    isolation: 'worktree', startFrom: { kind: 'commit', sha: pin.sha }
  }, signal, { parallelGroupId: intentId, targetBranch: pin.targetBranch })
  await service.registerAdeOwnership(workspaceId, { kind: 'worker', ownerId: workerId })
  await waitTerminal(service, workspaceId)
  const record = service.get(workspaceId)!
  expect(record).toMatchObject({ state: 'ready', parallelGroupId: intentId, unitId: workerId })
  const approved = await loadKunProjectConfig(record.sourceRoot)
  if (approved.status !== 'valid') throw new Error('expected a valid worktree config')
  const approvals = [{ repoRoot: record.sourceRoot, digest: approved.digest, worktree: approved.worktree }]
  const manager = createManagerRuntime({
    services: { adeStores: ade, attribution, agentDispatchService, harnesses: { catalog: {}, detector: {} }, workerCallbacks: {} },
    core: { taskWorkspaces: service, events: { addObserver: vi.fn() }, activeOptions: { ade: { approvedWorktreeConfigs: approvals } } },
    threads: ade.threads, notices: ade.notices, nowIso, agentRoster: {}, listQuota: vi.fn(), harnessRuntimeMap: {}
  } as never)
  registerTeamsRoutes(router, { runtimeToken: 'test-token', insecure: false, ade: { manager } } as unknown as ServerRuntime)
  await seedWorker(ade, { workerId, taskWorkspaceId: workspaceId, dispatchIntentId: intentId })
  const intent = AgentDispatchIntentSchema.parse({
    intentId, startRequestId, kind: 'worker', source: { ...source, applicationSessionId: 'review' },
    state: 'awaiting_parent', revision: 2, policySnapshot: kunToolPermissionModeSettings('full-access'),
    recommendation: { title: 'Update', task: 'Update a.txt', agentId: 'kun', agentSelection: 'auto', permissionMode: 'full-access' },
    payload: { baselines: [pin], ...(ultra ? { ultra: { omitted: [] } } : {}) },
    target: { workerIds: [workerId], dispatchIds: [dispatchId] }, createdAt: nowIso(), updatedAt: nowIso()
  })
  await store.transaction(file => { file.intents.push(intent) })
  await writeFile(join(record.path, 'a.txt'), 'updated\n')
  await service.captureForDispatch(workspaceId)
  const revision = await captureReviewRevision(workspaceId, record.path)
  const finish = () => seedDispatch(ade, { workerId, dispatchId, dispatchIntentId: intentId, state: 'completed',
    outcome: 'completed', revision, finishedAt: nowIso() })
  const base = `/v1/task-workspaces/${workspaceId}`
  const preview = async () => {
    const response = await request('GET', `${base}/integrate-preview`)
    expect(response.status).toBe(200)
    const { previewToken } = JSON.parse(response.body).preview
    expect(previewToken).toMatch(/^[a-f0-9]{64}$/)
    return previewToken as string
  }
  return { manager, record, repo, preview, finish, store, approvals, ade, teamId, dispatchId,
    integrate: (mode: string, previewToken?: string, auth = true) => request('POST', `${base}/integrate`, { mode, previewToken }, auth),
    checks: () => request('POST', `/v1/teams/workers/${workerId}/run-checks`, {}),
    verdict: (status: string) => request('POST', `/v1/teams/dispatches/${dispatchId}/verdict`, { status }) }
}

describe('task workspace routes', () => {
  it.each(['apply-patch', 'merge-branch'])('requires current Ultra evidence and manual authorization before %s', async mode => {
    const f = await parallelHarness()
    const { path, workspaceId } = f.record
    const token = await f.preview()
    const head = await workspaceGit(path, ['rev-parse', 'HEAD'])
    const index = await workspaceGit(path, ['diff', '--cached'])
    expect((await f.integrate(mode, token, false)).status).toBe(401)
    expect((await f.integrate(mode)).status).toBe(409)
    expect((await f.integrate(mode, token)).status).toBe(409) // no dispatch history
    await f.finish()
    expect((await f.integrate(mode, token)).status).toBe(409) // missing checks
    const checks = await f.checks()
    expect(JSON.parse(checks.body), checks.body).toMatchObject({ ok: true, checks: [{ source: 'host', status: 'passed' }] })
    expect((await f.integrate(mode, token)).status).toBe(409) // checks alone are not acceptance
    const passed = await f.verdict('passed')
    expect(JSON.parse(passed.body), passed.body).toMatchObject({ ok: true })
    expect(await f.manager.workspaces.integrate(managerCtx({ authority: { interactive: true, kunPermissionMode: 'full-access' } }),
      { workspaceId, mode })).toMatchObject({ ok: false, refusal: 'pending_user' })
    // A persisted pass is not sufficient if its host evidence is missing or stale,
    // even when the preview and the verdict itself still match both checkouts.
    const verdict = (await f.ade.dispatches.get(f.teamId, f.dispatchId))!.verdict!
    const host = verdict.checks!.find(check => check.source === 'host')!
    const stale = { ...host, revision: { ...host.revision!, contentHash: '0'.repeat(64) } }
    for (const checks of [[], [stale]]) {
      await f.ade.dispatches.update(f.teamId, f.dispatchId, { verdict: { ...verdict, checks } })
      expect((await f.integrate(mode, token)).status).toBe(409)
    }
    await f.ade.dispatches.update(f.teamId, f.dispatchId, { verdict })
    const approval = f.approvals.pop()!
    expect((await f.integrate(mode, token)).status).toBe(409)
    f.approvals.push(approval)
    await writeFile(join(path, 'a.txt'), 'unreviewed\n')
    expect((await f.integrate(mode, token)).status).toBe(409)
    expect((await f.integrate(mode, await f.preview())).status).toBe(409) // fresh token, stale evidence
    await writeFile(join(path, 'a.txt'), 'updated\n')
    expect((await f.verdict('rejected')).status).toBe(200)
    expect((await f.integrate(mode, token)).status).toBe(409)
    expect(await readFile(join(f.repo, 'a.txt'), 'utf8')).toBe('a\n')
    expect(await workspaceGit(path, ['rev-parse', 'HEAD'])).toBe(head)
    expect(await workspaceGit(path, ['diff', '--cached'])).toBe(index)
    expect((await f.verdict('passed')).status).toBe(200)
    const result = await f.integrate(mode, token)
    expect(result.status, result.body).toBe(200)
    expect(JSON.parse(result.body)).toMatchObject({ outcome: mode === 'apply-patch' ? 'applied' : 'merged', previewTokenValidated: true })
    expect(await readFile(join(f.repo, 'a.txt'), 'utf8')).toBe('updated\n')
  }, 30_000)

  it('refuses missing intent provenance without imposing Ultra checks on a verified ordinary batch', async () => {
    const f = await parallelHarness(false)
    await f.finish()
    const token = await f.preview()
    const intent = await f.store.transaction(file => file.intents.pop()!)
    expect((await f.integrate('apply-patch', token)).status).toBe(409)
    await f.store.transaction(file => { file.intents.push(intent) })
    expect((await f.integrate('apply-patch', token)).status).toBe(200)
  }, 15_000)

  it('authenticates all reclaim endpoints and validates their payloads', async () => {
    const { service, request, repo } = await harness()
    const workspace = service.create({ ownerThreadId: 'thread-a', sourceRoot: repo, isolation: 'directory',
      startFrom: { kind: 'current-head' } })
    await waitTerminal(service, workspace.workspaceId)
    const route = `/v1/task-workspaces/${workspace.workspaceId}`
    const pressure = `/v1/storage/workspaces/${workspace.workspaceId}`
    expect((await request('GET', '/v1/storage/workspaces', undefined, false)).status).toBe(401)
    expect((await request('GET', `${pressure}/preview`, undefined, false)).status).toBe(401)
    expect((await request('POST', `${pressure}/reclaim`, { version: '0'.repeat(64) }, false)).status).toBe(401)
    expect((await request('POST', `${pressure}/reclaim`, {})).status).toBe(400)
    expect((await request('POST', `${pressure}/quarantine`, { version: '0'.repeat(64) }, false)).status).toBe(401)
    expect((await request('POST', `${pressure}/quarantine`, { path: repo })).status).toBe(400)
    expect(JSON.parse((await request('GET', `${pressure}/preview`)).body)).toEqual({ preview: null })
    expect((await request('GET', `${route}/reclaim-preview`, undefined, false)).status).toBe(401)
    expect((await request('POST', `${route}/reclaim`, { version: '0'.repeat(64) }, false)).status).toBe(401)
    expect((await request('POST', `${route}/reclaim-keep`, { keep: true }, false)).status).toBe(401)
    const preview = await request('GET', `${route}/reclaim-preview`)
    expect(preview.status).toBe(200)
    expect(JSON.parse(preview.body)).toMatchObject({ preview: { workspaceId: workspace.workspaceId, classification: 'attention' } })
    expect((await request('POST', `${route}/reclaim`, {})).status).toBe(400)
    expect((await request('POST', `${route}/reclaim-keep`, { keep: 'true' })).status).toBe(400)
    expect((await request('POST', `${route}/reclaim-keep`, { keep: true })).status).toBe(409)
    expect(service.get(workspace.workspaceId)?.reclamation).toBeUndefined()
  })
  it('creates a workspace record and lists it by owner thread', async () => {
    const { service, request, repo } = await harness()
    const created = await request('POST', '/v1/task-workspaces', {
      ownerThreadId: 'thread-a',
      sourceRoot: repo,
      isolation: 'directory',
      startFrom: { kind: 'current-head' }
    })
    expect(created.status).toBe(201)
    const record = (JSON.parse(created.body)).record
    expect(record.workspaceId).toMatch(/^tws_/)
    await waitTerminal(service, record.workspaceId)
    const listed = await request('GET', '/v1/task-workspaces?ownerThreadId=thread-a')
    expect(listed.status).toBe(200)
    const body = JSON.parse(listed.body)
    expect(body.records).toHaveLength(1)
    expect(body.records[0].state).toBe('ready')
    const bound = await request('GET', '/v1/task-workspaces?boundThreadId=thread-a')
    expect(JSON.parse(bound.body).records).toHaveLength(1)
    const unbound = await request('GET', '/v1/task-workspaces?boundThreadId=other')
    expect(JSON.parse(unbound.body).records).toHaveLength(0)
    const single = await request('GET', `/v1/task-workspaces/${record.workspaceId}`)
    expect((JSON.parse(single.body)).record.workspaceId).toBe(record.workspaceId)
  })

  it('rejects an invalid create body and missing auth', async () => {
    const { request } = await harness()
    const invalid = await request('POST', '/v1/task-workspaces', { sourceRoot: '/x' })
    expect(invalid.status).toBe(400)
    const unauthorized = await request('GET', '/v1/task-workspaces', undefined, false)
    expect(unauthorized.status).toBe(401)
  })

  it('returns 404 for an unknown id and 409 for retry on a non-failed record', async () => {
    const { service, request, repo } = await harness()
    expect((await request('GET', '/v1/task-workspaces/tws_missing00')).status).toBe(404)
    const created = await request('POST', '/v1/task-workspaces', {
      ownerThreadId: 'thread-a',
      sourceRoot: repo,
      isolation: 'directory'
    })
    const record = (JSON.parse(created.body)).record
    await waitTerminal(service, record.workspaceId)
    const retry = await request('POST', `/v1/task-workspaces/${record.workspaceId}/retry`)
    expect(retry.status).toBe(409)
    const cancel = await request('POST', `/v1/task-workspaces/${record.workspaceId}/cancel`)
    expect(cancel.status).toBe(409)
  })

  it('retries a failed record back to ready', async () => {
    const { service, request } = await harness()
    const plain = await tempDir('kun-tws-route-plain-')
    const created = await request('POST', '/v1/task-workspaces', {
      ownerThreadId: 'thread-a',
      sourceRoot: plain,
      isolation: 'worktree'
    })
    const record = (JSON.parse(created.body)).record
    await waitTerminal(service, record.workspaceId)
    expect(service.get(record.workspaceId)?.state).toBe('failed')
    const retried = await request(
      'POST', `/v1/task-workspaces/${record.workspaceId}/retry`
    )
    expect(retried.status).toBe(200)
    await waitTerminal(service, record.workspaceId)
    expect(service.get(record.workspaceId)?.state).toBe('failed')
    const ready = await request(
      'POST', `/v1/task-workspaces/${record.workspaceId}/mark-ready`
    )
    expect(ready.status).toBe(200)
    expect((JSON.parse(ready.body)).record.state).toBe('ready')
  })

  it('captures, integrates and cleans up a workspace over HTTP', async () => {
    const { service, request, repo } = await harness()
    const created = await request('POST', '/v1/task-workspaces', {
      ownerThreadId: 'thread-a',
      sourceRoot: repo,
      isolation: 'worktree',
      startFrom: { kind: 'current-head' }
    })
    expect(created.status, created.body).toBe(201)
    const record = (JSON.parse(created.body)).record
    await waitTerminal(service, record.workspaceId)
    expect(service.get(record.workspaceId)).toMatchObject({ state: 'ready', reclaimGitEnvironment: {},
      reclaimGitIdentity: { workspaceId: record.workspaceId } })
    const worktree = service.get(record.workspaceId)!.path
    await writeFile(join(worktree, 'a.txt'), 'via worktree\n')
    const captured = await request(
      'POST', `/v1/task-workspaces/${record.workspaceId}/capture`
    )
    expect(captured.status).toBe(200)
    expect((JSON.parse(captured.body)).record.state).toBe('captured')
    const integrated = await request(
      'POST', `/v1/task-workspaces/${record.workspaceId}/integrate`, {}
    )
    expect(integrated.status, integrated.body).toBe(200)
    expect(JSON.parse(integrated.body)).toMatchObject({ outcome: 'applied',
      record: { deliveryEvidence: { kind: 'apply-patch' } } })
    expect((JSON.parse(integrated.body)).previewTokenValidated).toBeUndefined()
    const route = `/v1/task-workspaces/${record.workspaceId}`
    expect((await request('POST', `${route}/cleanup`)).status).toBe(400)
    const unknown = await request('GET', `${route}/reclaim-preview`)
    const unknownPreview = JSON.parse(unknown.body).preview
    expect(unknownPreview).toMatchObject({ classification: 'attention', reason: expect.stringMatching(/occupancy/) })
    expect((await request('POST', `${route}/cleanup`, { version: unknownPreview.version })).status).toBe(409)
    expect(await readFile(join(worktree, 'a.txt'), 'utf8')).toBe('via worktree\n')
    expect(await readFile(join(repo, 'a.txt'), 'utf8')).toBe('via worktree\n')
    service.setReclaimOccupancyProbe(() => 'idle')
    expect((await request('POST', `${route}/cleanup`, { version: unknownPreview.version })).status).toBe(409)
    const preview = JSON.parse((await request('GET', `${route}/reclaim-preview`)).body).preview
    expect(preview.classification, preview.reason).toBe('safe')
    const cleaned = await request('POST', `${route}/cleanup`, { version: preview.version })
    expect(cleaned.status, cleaned.body).toBe(200)
    expect(JSON.parse(cleaned.body).record).toMatchObject({ state: 'integrated', reclamation: { status: 'reclaimed', branchKept: true } })
    expect(await readFile(join(repo, 'a.txt'), 'utf8')).toBe('via worktree\n')
    await expect(stat(worktree)).rejects.toMatchObject({ code: 'ENOENT' })
    const historical = await request('GET', `${route}/diff/file?path=a.txt`)
    expect(historical.status, historical.body).toBe(200)
    expect(JSON.parse(historical.body)).toMatchObject({ oldText: 'a\n', newText: 'via worktree\n' })
  }, 30_000)

  it.each(['cache', 'registration', 'dependencies', 'buildLog'])('quarantines only a proven %s, not the checkout, project or branch', async mode => {
    let now = new Date().toISOString()
    const { service, request, repo } = await harness(() => now)
    await writeFile(join(repo, '.gitignore'), '__pycache__/\nnode_modules/\n*.log\n')
    await writeFile(join(repo, 'package.json'), '{}')
    await writeFile(join(repo, 'package-lock.json'), '{}')
    await writeFile(join(repo, 'a.py'), 'pass')
    await git(repo, ['add', '.'])
    await git(repo, ['commit', '-m', 'python'])
    const { workspaceId: id } = service.create({ ownerThreadId: 'thread-a', unitId: 'unit-1', sourceRoot: repo,
      isolation: 'worktree', startFrom: { kind: 'current-head' } })
    await waitTerminal(service, id)
    const { path, branch } = service.get(id)!
    await service.registerAdeOwnership(id, { kind: 'worker', ownerId: 'unit-1' })
    service.setReclaimOccupancyProbe(() => 'idle')
    const cache = join(path, '__pycache__')
    const modules = join(path, 'node_modules')
    if (mode === 'dependencies') {
      await mkdir(join(modules, '.bin'), { recursive: true })
      await mkdir(join(modules, 'tool'))
      await writeFile(join(modules, '.package-lock.json'), '{"lockfileVersion":3}')
      await writeFile(join(modules, 'tool', 'main.js'), 'test')
      await symlink('../tool/main.js', join(modules, '.bin', 'tool'))
    }
    if (mode === 'buildLog') await writeFile(join(path, 'build-2026-03-01.log'), '> fixture@1.0 build\n> vite build\n')
    if (mode === 'cache') {
      await mkdir(cache)
      await writeFile(join(cache, 'a.cpython-311.pyc'), Buffer.from([167, 13, 13, 10, ...Array(12).fill(0), 227, ...Array(25).fill(0)]))
    }
    await service.recordReclaimClosureEvidence(id)
    await service.noteReclaimClosure(id)
    if (mode === 'registration') await rm(path, { recursive: true })
    now = new Date(Date.now() + 10 * 86_400_000).toISOString()
    const route = `/v1/storage/workspaces/${id}`
    const check = async () => JSON.parse((await request('GET', `${route}/preview`)).body)
    if (mode === 'cache') {
      service.setReclaimOccupancyProbe(() => 'unknown')
      expect(await check()).toEqual({ preview: null, unavailable: true })
      service.setReclaimOccupancyProbe(() => 'idle')
    }
    const plan = await check()
    expect(plan).toMatchObject({ preview: null, residue: [{ kind: mode }] })
    const post = (version: string) => request('POST', `${route}/quarantine`, { version })
    const token = plan.residue[0].version
    expect(token).toMatch(/^[a-f0-9]{64}$/)
    if (mode === 'dependencies') {
      for (const create of [link, symlink]) {
        const bad = join(modules, 'shared')
        await create(join(repo, 'a.py'), bad)
        const shared = (await check()).residue[0]
        expect(shared.shared).toBe(true)
        expect(shared.version).toBeUndefined()
        expect(JSON.parse((await post(token)).body).quarantined).toBe(false)
        await rm(bad)
      }
    }
    if (mode === 'cache') {
      await writeFile(join(cache, 'notes.md'), 'keep me')
      await post(token)
      expect(await readFile(join(cache, 'notes.md'), 'utf8')).toBe('keep me')
      await rm(join(cache, 'notes.md'))
    }
    const { residue } = await check()
    expect(JSON.parse((await post(residue[0].version)).body)).toEqual({ workspaceId: id, quarantined: true })
    if (mode === 'registration') expect(await check()).toEqual({ preview: null })
    else {
      expect(service.get(id)?.deliveryEvidence?.kind).toBe('no-change')
      expect((await check()).preview).toMatchObject({ workspaceId: id, kind: 'unchanged' })
    }
    expect(JSON.parse((await post(residue[0].version)).body)).toEqual({ workspaceId: id, quarantined: false })
    if (mode === 'cache') expect(await readFile(join(path, 'a.py'), 'utf8')).toBe('pass')
    await git(repo, ['rev-parse', '--verify', `refs/heads/${branch}`])
    expect(await readFile(join(repo, 'a.py'), 'utf8')).toBe('pass')
  }, 30_000)

  it('previews and rechecks a closed desktop worktree over the storage routes', async () => {
    let now = '2026-01-01T00:00:00.000Z'
    const { service, request, repo } = await harness(() => now)
    const { workspaceId } = service.create({ ownerThreadId: 'thread-a', unitId: 'unit-1', sourceRoot: repo,
      isolation: 'worktree', startFrom: { kind: 'current-head' } })
    await waitTerminal(service, workspaceId)
    const path = service.get(workspaceId)!.path
    await service.registerAdeOwnership(workspaceId, { kind: 'worker', ownerId: 'unit-1' })
    service.setReclaimOccupancyProbe(() => 'idle')
    await service.recordReclaimClosureEvidence(workspaceId)
    await service.noteReclaimClosure(workspaceId)
    const list = '/v1/storage/workspaces'
    const route = `${list}/${workspaceId}`
    expect(JSON.parse((await request('GET', list)).body)).toMatchObject({ candidates: [], blocked: [{ workspaceId, reason: 'retained' }] })
    now = '2026-01-03T00:00:00.000Z'
    expect(JSON.parse((await request('GET', list)).body)).toMatchObject({
      candidates: [{ workspaceId, path, worker: true, kind: 'unchanged', hasCopies: false }]
    })
    let probes = 0
    service.setReclaimOccupancyProbe(() => ++probes === 1 ? 'unknown' : 'idle')
    expect(JSON.parse((await request('GET', `${route}/preview`)).body)).toEqual({ preview: null, unavailable: true })
    expect(probes).toBe(1)
    const { preview } = JSON.parse((await request('GET', `${route}/preview`)).body)
    expect(preview).toMatchObject({ workspaceId, path, version: expect.stringMatching(/^[0-9a-f]{64}$/) })
    expect(await readFile(join(path, 'a.txt'), 'utf8')).toBe('a\n')
    expect((await request('POST', `${route}/reclaim`, { version: '0'.repeat(64) })).status).toBe(409)
    const result = await request('POST', `${route}/reclaim`, { version: preview.version })
    expect(JSON.parse(result.body)).toEqual({ workspaceId, reclaimed: true })
    expect(JSON.parse((await request('GET', list)).body)).toEqual({ candidates: [] })
    await expect(stat(path)).rejects.toMatchObject({ code: 'ENOENT' })
    expect(await readFile(join(repo, 'a.txt'), 'utf8')).toBe('a\n')
  }, 30_000)

  it('serves a read-only integrate preview with block reasons', async () => {
    const { service, request, repo } = await harness()
    const created = await request('POST', '/v1/task-workspaces', {
      ownerThreadId: 'thread-a',
      sourceRoot: repo,
      isolation: 'worktree',
      startFrom: { kind: 'current-head' }
    })
    const record = (JSON.parse(created.body)).record
    await waitTerminal(service, record.workspaceId)
    const missing = await request(
      'GET', '/v1/task-workspaces/tws_missing0/integrate-preview'
    )
    expect(missing.status).toBe(404)
    const clean = await request(
      'GET', `/v1/task-workspaces/${record.workspaceId}/integrate-preview`
    )
    expect(clean.status).toBe(200)
    const cleanPreview = (JSON.parse(clean.body)).preview
    expect(cleanPreview.canMergeBranch).toBe(true)
    expect(cleanPreview.previewToken).toMatch(/^[a-f0-9]{64}$/)
    expect(cleanPreview.sourceRevision?.completeness).toBe('complete')
    expect(cleanPreview.targetRevision?.completeness).toBe('complete')
    expect(cleanPreview.hasUncommitted).toBe(false)
    // A clean worktree has nothing to apply.
    expect(cleanPreview.canApplyPatch).toBe(false)
    expect(cleanPreview.applyBlockReason).toMatch(/nothing to integrate/)
    const worktree = service.get(record.workspaceId)!.path
    await writeFile(join(worktree, 'a.txt'), 'changed\n')
    // Move the source HEAD: apply-patch must block, merge stays open.
    await writeFile(join(repo, 'a.txt'), 'moved\n')
    await git(repo, ['add', '.'])
    await git(repo, ['commit', '-m', 'moved'])
    const moved = await request(
      'GET', `/v1/task-workspaces/${record.workspaceId}/integrate-preview`
    )
    const movedPreview = (JSON.parse(moved.body)).preview
    expect(movedPreview.canApplyPatch).toBe(false)
    expect(movedPreview.applyBlockReason).toMatch(/HEAD changed/)
    expect(movedPreview.canMergeBranch).toBe(true)
    expect(movedPreview.hasUncommitted).toBe(true)
    const stale = await request('POST', `/v1/task-workspaces/${record.workspaceId}/integrate`, {
      mode: 'merge-branch', previewToken: cleanPreview.previewToken
    })
    expect(stale.status).toBe(409)
  })

  it('rejects confirmed discard without a preview version', async () => {
    const { service, request, repo } = await harness()
    service.setReclaimOccupancyProbe(() => 'idle')
    const created = await request('POST', '/v1/task-workspaces', {
      ownerThreadId: 'thread-a',
      sourceRoot: repo,
      isolation: 'worktree',
      startFrom: { kind: 'current-head' }
    })
    const record = (JSON.parse(created.body)).record
    await waitTerminal(service, record.workspaceId)
    const worktree = service.get(record.workspaceId)!.path
    await writeFile(join(worktree, 'unreviewed.txt'), 'keep this data\n')
    const preview = await request(
      'POST', `/v1/task-workspaces/${record.workspaceId}/discard`, {}
    )
    expect(preview.status).toBe(409)
    expect(JSON.parse(preview.body).preview.reason).toEqual(expect.any(String))
    const confirmed = await request(
      'POST', `/v1/task-workspaces/${record.workspaceId}/discard`, { confirm: true }
    )
    expect(confirmed.status).toBe(409)
    expect(service.get(record.workspaceId)?.state).toBe('ready')
    await expect(workspaceGit(worktree, ['status', '--porcelain=v1'])).resolves.toContain('?? unreviewed.txt\n')
  })

  it('serves the captured diff file list and per-file texts', async () => {
    const { service, request, repo } = await harness()
    const created = await request('POST', '/v1/task-workspaces', {
      ownerThreadId: 'thread-a',
      sourceRoot: repo,
      isolation: 'worktree',
      startFrom: { kind: 'current-head' }
    })
    const record = (JSON.parse(created.body)).record
    await waitTerminal(service, record.workspaceId)
    const worktree = service.get(record.workspaceId)!.path
    await writeFile(join(worktree, 'a.txt'), 'changed\nextra\n')
    await writeFile(join(worktree, 'b.ts'), 'export const b = 1\n')
    const diff = await request('GET', `/v1/task-workspaces/${record.workspaceId}/diff`)
    expect(diff.status).toBe(200)
    const body = JSON.parse(diff.body)
    expect(body.revision).toMatchObject({
      completeness: 'complete', target: { kind: 'task-workspace', workspaceId: record.workspaceId }
    })
    expect(body.headRevision).toMatch(/^[a-f0-9]{40}$/)
    expect(body.files).toHaveLength(2)
    const a = body.files.find((f: { path: string }) => f.path === 'a.txt')
    const b = body.files.find((f: { path: string }) => f.path === 'b.ts')
    expect(a).toMatchObject({ status: 'modified', insertions: 2, deletions: 1, binary: false })
    expect(b).toMatchObject({ status: 'added', insertions: 1, deletions: 0 })
    const file = await request(
      'GET',
      `/v1/task-workspaces/${record.workspaceId}/diff/file?path=${encodeURIComponent('a.txt')}`
    )
    expect(file.status).toBe(200)
    const detail = JSON.parse(file.body)
    expect(detail.patch).toContain('diff --git a/a.txt b/a.txt')
    expect(detail.oldText).toBe('a\n')
    expect(detail.newText).toBe('changed\nextra\n')
    const added = await request(
      'GET',
      `/v1/task-workspaces/${record.workspaceId}/diff/file?path=b.ts`
    )
    const addedBody = JSON.parse(added.body)
    expect(addedBody.newText).toBe('export const b = 1\n')
    expect(addedBody.oldText).toBeUndefined()
  })

  it('does not stage checkout changes during reclaim preview or historical diff GETs', async () => {
    const { service, request, repo } = await harness()
    service.setReclaimOccupancyProbe(() => 'idle')
    const created = await request('POST', '/v1/task-workspaces', {
      ownerThreadId: 'thread-a', sourceRoot: repo, isolation: 'worktree', startFrom: { kind: 'current-head' }
    })
    const { workspaceId } = JSON.parse(created.body).record
    await waitTerminal(service, workspaceId)
    const worktree = service.get(workspaceId)!.path
    const route = `/v1/task-workspaces/${workspaceId}`
    await writeFile(join(worktree, 'a.txt'), 'delivered content\n')
    const integrated = await request('POST', `${route}/integrate`, { mode: 'merge-branch' })
    expect(integrated.status).toBe(200)
    expect(JSON.parse(integrated.body).outcome).toBe('merged')

    await writeFile(join(worktree, 'a.txt'), 'later local edit\n')
    await writeFile(join(worktree, 'untracked.txt'), 'leave this unstaged\n')
    expect((await request('GET', `${route}/reclaim-preview`)).status).toBe(200)
    const diff = await request('GET', `${route}/diff`)
    expect(diff.status).toBe(200)
    expect(JSON.parse(diff.body).files.map((file: { path: string }) => file.path)).toEqual(['a.txt'])
    const detail = await request('GET', `${route}/diff/file?path=a.txt`)
    expect(detail.status).toBe(200)
    expect(JSON.parse(detail.body).newText).toBe('delivered content\n')
    await expect(workspaceGit(worktree, ['diff', '--cached', '--name-only'])).resolves.toBe('')
    await expect(workspaceGit(worktree, ['status', '--porcelain=v1'])).resolves.toBe(' M a.txt\n?? untracked.txt\n')
  })

  it('diff/file validates the path and 404s for unknown files', async () => {
    const { service, request, repo } = await harness()
    const created = await request('POST', '/v1/task-workspaces', {
      ownerThreadId: 'thread-a',
      sourceRoot: repo,
      isolation: 'worktree',
      startFrom: { kind: 'current-head' }
    })
    const record = (JSON.parse(created.body)).record
    await waitTerminal(service, record.workspaceId)
    const worktree = service.get(record.workspaceId)!.path
    await writeFile(join(worktree, 'a.txt'), 'changed\n')
    const missing = await request(
      'GET', `/v1/task-workspaces/${record.workspaceId}/diff/file`
    )
    expect(missing.status).toBe(400)
    const unknown = await request(
      'GET', `/v1/task-workspaces/${record.workspaceId}/diff/file?path=nope.ts`
    )
    expect(unknown.status).toBe(404)
  })

  it('serves per-line attribution for workspace files', async () => {
    const { service, request, repo, attribution } = await harness()
    const created = await request('POST', '/v1/task-workspaces', {
      ownerThreadId: 'thread-a',
      sourceRoot: repo,
      isolation: 'worktree',
      startFrom: { kind: 'current-head' }
    })
    const record = (JSON.parse(created.body)).record
    await waitTerminal(service, record.workspaceId)
    const worktree = service.get(record.workspaceId)!.path
    await writeFile(join(worktree, 'a.txt'), 'changed\nextra\nhuman\n')
    await attribution.record(record.workspaceId, {
      path: 'a.txt',
      lineHashes: lineHashesFor('changed\nextra'),
      unitId: 'thr_w1',
      harnessId: 'codex',
      dispatchId: 'dsp_1',
      at: '2026-01-01T00:00:00Z'
    })
    const res = await request(
      'GET',
      `/v1/task-workspaces/${record.workspaceId}/attribution?path=a.txt`
    )
    expect(res.status).toBe(200)
    const body = JSON.parse(res.body)
    expect(body.path).toBe('a.txt')
    expect(body.lines).toEqual([
      { line: 1, unitId: 'thr_w1', harnessId: 'codex', dispatchId: 'dsp_1', label: 'Worker A' },
      { line: 2, unitId: 'thr_w1', harnessId: 'codex', dispatchId: 'dsp_1', label: 'Worker A' }
    ])
    const missing = await request(
      'GET', `/v1/task-workspaces/${record.workspaceId}/attribution`
    )
    expect(missing.status).toBe(400)
    const escaping = await request(
      'GET',
      `/v1/task-workspaces/${record.workspaceId}/attribution?path=${encodeURIComponent('../a.txt')}`
    )
    expect(escaping.status).toBe(400)
    const unknown = await request(
      'GET', `/v1/task-workspaces/${record.workspaceId}/attribution?path=nope.txt`
    )
    expect(unknown.status).toBe(404)
  })

  it('serves change-request status and creates PRs through the service', async () => {
    const { service, request, repo, changeRequests } = await harness()
    const created = await request('POST', '/v1/task-workspaces', {
      ownerThreadId: 'thread-a',
      sourceRoot: repo,
      isolation: 'worktree',
      startFrom: { kind: 'current-head' }
    })
    const record = (JSON.parse(created.body)).record
    await waitTerminal(service, record.workspaceId)

    const status = await request(
      'GET', `/v1/task-workspaces/${record.workspaceId}/change-request`
    )
    expect(status.status).toBe(200)
    expect(JSON.parse(status.body)).toMatchObject({
      available: false, forge: 'github', reason: 'gh-not-authed'
    })
    expect(changeRequests.statusCalls).toEqual([record.workspaceId])

    const missing = await request('GET', '/v1/task-workspaces/nope/change-request')
    expect(missing.status).toBe(404)

    const bad = await request(
      'POST', `/v1/task-workspaces/${record.workspaceId}/change-request`,
      { title: 5 }
    )
    expect(bad.status).toBe(400)

    const create = await request(
      'POST', `/v1/task-workspaces/${record.workspaceId}/change-request`,
      { title: 'My PR' }
    )
    expect(create.status).toBe(201)
    expect(JSON.parse(create.body).request).toMatchObject({ number: 34, url: 'https://github.com/org/repo/pull/34' })
    expect(changeRequests.createCalls).toEqual([{ id: record.workspaceId, body: { title: 'My PR' } }])

    changeRequests.createResult = {
      ok: false, reason: 'gh-not-authed', userReport: 'run gh auth login'
    } as never
    const refused = await request(
      'POST', `/v1/task-workspaces/${record.workspaceId}/change-request`, {}
    )
    expect(refused.status).toBe(409)
    expect(JSON.parse(refused.body)).toMatchObject({ reason: 'gh-not-authed' })
  })

  it('preserved-branches is not swallowed by the :workspaceId route', async () => {
    const { request, repo } = await harness()
    const listed = await request(
      'GET', `/v1/task-workspaces/preserved-branches?repo=${encodeURIComponent(repo)}`
    )
    expect(listed.status).toBe(200)
    expect((JSON.parse(listed.body)).branches).toEqual([])
    const missing = await request('GET', '/v1/task-workspaces/preserved-branches')
    expect(missing.status).toBe(400)
  })
})
