import { randomUUID } from 'node:crypto'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import { callManagerStore } from './remote-data-store-request.js'
import { startServiceManager } from './service-manager-startup.js'
import { writePersistedManagerState } from './service-manager-state-persistence.js'
import { runWithTurnMutationFence } from './turn-mutation-context.js'

it('pauses new history writes during a storage outage and resumes the same fenced turn without duplicate execution', async () => {
  const root = await mkdtemp(join(tmpdir(), 'kun-history-recovery-'))
  let full = false
  const handle = await startServiceManager({
    controlDir: join(root, 'control'), dataDir: join(root, 'data'), settingsPath: join(root, 'settings.json'),
    managerToken: 'test-token', instanceId: 'manager', startedAt: new Date().toISOString(),
    stateWriteRetry: { attempts: 1, baseDelayMs: 10 },
    stateWriter: async (path, snapshot) => {
      if (full) throw Object.assign(new Error('disk full'), { code: 'ENOSPC' })
      await writePersistedManagerState(path, snapshot)
    }
  })
  const manager = { discovery: handle.discovery }
  const post = (path: string, body: unknown) => fetch(handle.discovery.baseUrl + path, {
    method: 'POST', headers: { authorization: 'Bearer test-token', 'content-type': 'application/json' },
    body: JSON.stringify(body)
  })
  try {
    handle.state.register({
      flavor: 'production', instanceId: 'runtime', pid: process.pid, startedAt: new Date().toISOString(),
      host: '127.0.0.1', port: 1, baseUrl: 'http://127.0.0.1:1', runtimeToken: 'fixture'
    })
    const lease = handle.state.acquireLease({
      threadId: 'thread', turnId: 'turn', ownerFlavor: 'production', ownerInstanceId: 'runtime'
    })
    const { threadId, turnId, ownerFlavor, ownerInstanceId, fencingToken } = lease
    const turnFence = { threadId, turnId, ownerFlavor, ownerInstanceId, fencingToken }
    const allocate = '/v1/data/session/allocateEventSeq'
    const envelope = {
      value: { threadId }, turnFence,
      replay: { requestId: randomUUID(), managerInstanceId: 'manager', expiresAt: Date.now() + 30_000 }
    }
    expect(await (await post(allocate, envelope)).json()).toEqual({ result: 1 })
    full = true
    handle.state.heartbeat('production', 'runtime')
    await vi.waitFor(() => expect(handle.statePersistence().stats?.recovering).toBe(true))

    // Reads and acknowledgements of completed mutations remain available.
    expect((await post('/v1/data/thread/get', { value: { threadId } })).status).toBe(200)
    expect((await post('/v1/data/session/highestSeq', { value: { threadId } })).status).toBe(200)
    expect(await (await post(allocate, envelope)).json()).toEqual({ result: 1 })
    expect((await post('/v1/data/thread/touch', { value: { threadId }, turnFence })).status).toBe(503)
    expect((await post(allocate, { value: { threadId }, turnFence })).status).toBe(503)
    expect((await post(allocate, {
      value: { threadId }, turnFence: { ...turnFence, fencingToken: fencingToken + 1 }
    })).status).toBe(409)

    const realFetch = globalThis.fetch
    const requests: unknown[] = []
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (url, init) => {
      const response = await realFetch(url, init)
      if (init?.method === 'POST') requests.push(init.body)
      if (response.status === 503) full = false
      return response
    })
    const seq = await runWithTurnMutationFence(lease, () =>
      callManagerStore(manager, 'session', 'allocateEventSeq', { threadId }))
    expect(seq).toBe(2)
    expect(requests.length).toBeGreaterThan(1)
    expect(new Set(requests).size).toBe(1)
    expect(handle.statePersistence().degraded).toBe(false)
  } finally {
    vi.restoreAllMocks()
    full = false
    await handle.close()
    await rm(root, { recursive: true, force: true })
  }
}, 15_000)
