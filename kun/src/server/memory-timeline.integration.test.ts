import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { MemoryCapabilityConfig } from '../contracts/capabilities.js'
import type { MemoryTimelineResult } from '../contracts/memory-timeline.js'
import type { ServiceManagerConnection } from '../manager/manager-client.js'
import { ManagerRemoteMemoryStore } from '../manager/remote-memory-store.js'
import { addManagerMemoryRoute } from '../manager/service-manager-router-memory.js'
import { ManagerSharedDataStore } from '../manager/shared-data-store.js'
import { MemoryNotFoundError } from '../memory/memory-not-found-error.js'
import { MemoryRevisionConflictError } from '../memory/memory-revisions.js'
import type { MemoryStore } from '../memory/memory-store.js'
import { dispatchRequest } from './http-server.js'
import { startNodeHttpServer } from './node-http-server.js'
import { Router } from './router.js'
import { registerResourceRoutes } from './routes/register-resource-routes.js'
import type { ServerRuntime } from './routes/server-runtime.js'

const id = 'mem_one'
const instant = '2026-01-01T00:00:00Z'
const query = { action: 'query', effectiveAt: instant, knownAt: instant } as const
const commit = { action: 'commit', expectedRevision: 1, operationId: 'change_1', reason: 'updated',
  change: { kind: 'set', content: 'Synthetic change' } } as const
const result: MemoryTimelineResult = { memoryId: id, managed: true, revision: 1, outcome: 'query',
  effectiveAt: instant, knownAt: instant, status: 'unknown', entries: [], proposals: [] }
const config = MemoryCapabilityConfig.parse({ enabled: true, scopes: ['workspace'] })
const cleanup: Array<() => Promise<unknown>> = []
afterEach(async () => {
  vi.restoreAllMocks()
  for (const close of cleanup.splice(0).reverse()) await close()
})

function runtime(memoryStore?: Partial<MemoryStore>) {
  const router = new Router()
  registerResourceRoutes(router, { runtimeToken: 'synthetic-host', insecure: true, memoryStore } as ServerRuntime)
  return (body: unknown, search = '', token = 'synthetic-host') => dispatchRequest(router,
    new Request(`http://localhost/v1/memory/${id}/timeline${search}`, {
      method: 'POST', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
      body: JSON.stringify(body)
    }))
}

async function managed() {
  const root = await mkdtemp(join(tmpdir(), 'kun-timeline-http-'))
  cleanup.push(() => rm(root, { recursive: true, force: true }))
  const shared = await ManagerSharedDataStore.create(root)
  cleanup.push(() => shared.close())
  // Replace only the repository boundary; keep the real queue, RPC codecs and HTTP error mapping.
  const timeline = vi.fn<NonNullable<MemoryStore['timeline']>>().mockResolvedValue(result)
  const repository = vi.spyOn(shared as unknown as { memoryStore(): Partial<MemoryStore> }, 'memoryStore')
    .mockReturnValue({ timeline })
  const router = new Router()
  const managerToken = 'synthetic-manager'
  addManagerMemoryRoute(router, managerToken, shared)
  const server = await startNodeHttpServer({ router, host: '127.0.0.1', port: 0 })
  cleanup.push(() => server.close())
  const baseUrl = `http://127.0.0.1:${server.port}`
  const remote = new ManagerRemoteMemoryStore({ discovery: { baseUrl, managerToken } } as ServiceManagerConnection, config)
  const rpc = (value: unknown) => fetch(`${baseUrl}/v1/data/memory/timeline`, {
    method: 'POST', headers: { authorization: `Bearer ${managerToken}`, 'content-type': 'application/json' },
    body: JSON.stringify({ config, value })
  })
  return { timeline, repository, remote, rpc, post: runtime(remote) }
}

describe('host memory timeline', () => {
  it('requires the host token, a strict request and unambiguous scope paths before calling the store', async () => {
    const timeline = vi.fn()
    const post = runtime({ timeline })
    expect((await post(query, '', 'wrong')).status).toBe(401)
    expect((await runtime({})(query)).status).toBe(503)
    for (const body of [{}, { ...query, access: {} }, { ...query, knownAt: 'today' },
      { ...commit, config }, { ...commit, expectedRevision: 0 }, { ...commit, change: { ...commit.change, agent: {} } }]) {
      expect((await post(body)).status).toBe(400)
    }
    for (const scope of ['?agent=x', '?projectIdentity=x', '?workspace=a&workspace=b', '?project=']) {
      expect((await post(query, scope)).status).toBe(400)
    }
    expect(timeline).not.toHaveBeenCalled()
  })

  it('returns the direct result, forwards paths and current policy, and preserves typed Manager errors', async () => {
    const { post, timeline, repository, remote } = await managed()
    const response = await post(query, '?workspace=%2Fwork+a&project=%2Frepo')
    expect(response.status).toBe(200)
    expect(await response.json()).toEqual(result)
    expect(timeline).toHaveBeenCalledWith(id, query, { workspace: '/work a', project: '/repo' }, config)
    const policy = MemoryCapabilityConfig.parse({ enabled: true, scopes: ['user'] })
    await remote.timeline(id, query, {}, policy)
    // A workspace-only runtime must not adopt a caller's disjoint user scope.
    expect(timeline).toHaveBeenLastCalledWith(id, query, {}, { ...policy, enabled: false, scopes: [] })
    await remote.timeline(id, query, {}, { ...policy, scopes: ['workspace', 'user'] })
    expect(timeline).toHaveBeenLastCalledWith(id, query, {}, config)
    timeline.mockRejectedValueOnce(new MemoryRevisionConflictError())
    expect((await post(commit)).status).toBe(409)
    expect(timeline).toHaveBeenLastCalledWith(id, commit, {}, config)
    timeline.mockRejectedValueOnce(new MemoryNotFoundError())
    expect((await post(query)).status).toBe(404)
    timeline.mockResolvedValueOnce({ ...result, revision: 0 })
    await expect(remote.timeline(id, query, {})).rejects.toThrow()
    repository.mockReturnValueOnce({})
    expect((await post(query)).status).toBe(503)
  })

  it('rejects forged access, misplaced policy and malformed commands even at the Manager boundary', async () => {
    const { rpc, timeline } = await managed()
    const input = { id, request: query, access: {} }
    for (const value of [{ id, request: query }, { ...input, policy: config }, { ...input, access: { agent: {} } },
      { ...input, access: { mutationOrigin: 'inference' } }, { ...input, request: { ...commit, operationId: '' } }]) {
      const response = await rpc(value)
      expect(response.status).toBe(400)
      await response.body?.cancel()
    }
    expect(timeline).not.toHaveBeenCalled()
  })
})
