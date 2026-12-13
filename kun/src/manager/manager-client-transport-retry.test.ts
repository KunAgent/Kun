import { afterEach, describe, expect, it, vi } from 'vitest'
import { requestManagerJson, requestManagerResponse } from './manager-client-support.js'
import type { ServiceManagerConnection } from './manager-client.js'
import { callManagerStore, isManagerStoreRead } from './remote-data-store-request.js'
import { ServiceManagerHttpError, ServiceManagerTransportError } from './usage-errors.js'

const manager = { discovery: { baseUrl: 'http://127.0.0.1:19001', managerToken: 'test-token' } } as ServiceManagerConnection
const broken = (code = 'UND_ERR_SOCKET') => new TypeError('fetch failed', { cause: Object.assign(new Error('socket closed'), { code }) })
afterEach(() => vi.unstubAllGlobals())

describe('Manager transport recovery', () => {
  it('retries a dropped read on the same authenticated endpoint', async () => {
    const fetchImpl = vi.fn<typeof fetch>().mockRejectedValueOnce(broken()).mockResolvedValueOnce(Response.json({ ok: true }))
    expect(await requestManagerJson(manager, '/v1/documents/settings', { fetch: fetchImpl })).toEqual({ ok: true })
    expect(fetchImpl).toHaveBeenCalledTimes(2)
    expect(fetchImpl.mock.calls.map(([url]) => url)).toEqual(Array(2).fill('http://127.0.0.1:19001/v1/documents/settings'))
    expect(fetchImpl.mock.calls[1]?.[1]?.signal).toBe(fetchImpl.mock.calls[0]?.[1]?.signal)
    expect(fetchImpl.mock.calls[1]?.[1]?.headers).toMatchObject({ authorization: 'Bearer test-token' })
  })

  it('retries a read whose response body was interrupted', async () => {
    const body = new ReadableStream({ start(controller) { controller.error(broken()) } })
    const fetchImpl = vi.fn<typeof fetch>().mockResolvedValueOnce(new Response(body)).mockResolvedValueOnce(Response.json({ found: true }))
    expect(await requestManagerJson(manager, '/read', { fetch: fetchImpl })).toEqual({ found: true })
    expect(fetchImpl).toHaveBeenCalledTimes(2)
  })

  it('recovers POST-based timeline reads but never replays ambiguous event writes', async () => {
    const fetchImpl = vi.fn<typeof fetch>().mockRejectedValueOnce(broken()).mockResolvedValueOnce(Response.json({ result: [] }))
    vi.stubGlobal('fetch', fetchImpl)
    expect(await callManagerStore(manager, 'session', 'loadItems', { threadId: 'child' })).toEqual([])
    expect(fetchImpl).toHaveBeenCalledTimes(2)
    fetchImpl.mockReset().mockRejectedValue(broken())
    await expect(callManagerStore(manager, 'session', 'appendEvent', { event: {} })).rejects.toBeInstanceOf(ServiceManagerTransportError)
    expect(fetchImpl).toHaveBeenCalledTimes(1)
    expect(isManagerStoreRead('session', 'allocateEventSeq')).toBe(false)
    expect(isManagerStoreRead('session', 'trimEventsFromSeq')).toBe(false)
    expect(isManagerStoreRead('thread', 'deleteByWorkspace')).toBe(false)
    expect(isManagerStoreRead('thread', 'futureOperation')).toBe(false)
  })

  it('retries refused connections before a mutation could have reached the server', async () => {
    const fetchImpl = vi.fn<typeof fetch>().mockRejectedValueOnce(broken('ECONNREFUSED')).mockResolvedValueOnce(Response.json({ ok: true }))
    await requestManagerResponse(manager, '/write', { method: 'POST', body: { value: 1 }, fetch: fetchImpl })
    expect(fetchImpl).toHaveBeenCalledTimes(2)
    expect(fetchImpl.mock.calls.map(([, init]) => init?.body)).toEqual(['{"value":1}', '{"value":1}'])
  })

  it('stops after three attempts and reports the local service and socket cause', async () => {
    const fetchImpl = vi.fn<typeof fetch>().mockRejectedValue(broken('ECONNRESET'))
    await expect(requestManagerJson(manager, '/read', { fetch: fetchImpl })).rejects.toMatchObject({
      name: 'ServiceManagerTransportError', kind: 'socket_closed', message: expect.stringContaining('ECONNRESET')
    })
    expect(fetchImpl).toHaveBeenCalledTimes(3)
  })

  it('does not retry authorization errors or invalid JSON', async () => {
    const fetchImpl = vi.fn<typeof fetch>().mockResolvedValueOnce(new Response('no', { status: 401 }))
    await expect(requestManagerJson(manager, '/read', { fetch: fetchImpl })).rejects.toBeInstanceOf(ServiceManagerHttpError)
    expect(fetchImpl).toHaveBeenCalledTimes(1)
    fetchImpl.mockReset().mockResolvedValue(new Response('invalid JSON'))
    await expect(requestManagerJson(manager, '/read', { fetch: fetchImpl })).rejects.toBeInstanceOf(SyntaxError)
    expect(fetchImpl).toHaveBeenCalledTimes(1)
  })

  it('cancels during retry backoff without sending another request', async () => {
    const controller = new AbortController()
    const fetchImpl = vi.fn<typeof fetch>().mockImplementation(async () => {
      queueMicrotask(() => controller.abort())
      throw broken()
    })
    await expect(requestManagerJson(manager, '/read', { fetch: fetchImpl, signal: controller.signal })).rejects.toBeDefined()
    expect(fetchImpl).toHaveBeenCalledTimes(1)
  })

  it('keeps the original timeout budget across retries', async () => {
    const fetchImpl = vi.fn<typeof fetch>().mockRejectedValue(broken())
    await expect(requestManagerJson(manager, '/read', { fetch: fetchImpl, timeoutMs: 10 })).rejects.toBeDefined()
    expect(fetchImpl).toHaveBeenCalledTimes(1)
  })

  it('reports an expired Manager deadline as a typed transport timeout', async () => {
    vi.useFakeTimers()
    try {
      const fetchImpl = vi.fn((_url: unknown, init?: RequestInit) => new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => reject(init.signal?.reason), { once: true })
      }))
      const pending = requestManagerJson(manager, '/v1/documents/private-key?cursor=private-query', {
        fetch: fetchImpl as typeof globalThis.fetch,
        timeoutMs: 25
      })
      const rejected = expect(pending).rejects.toMatchObject({
        name: 'ServiceManagerTransportError',
        kind: 'timeout',
        message: 'Kun Service Manager connection failed (timeout; 25ms). GET /v1/documents/:key elapsed=25ms attempt=1'
      })
      await vi.advanceTimersByTimeAsync(25)
      await rejected
      expect(fetchImpl).toHaveBeenCalledTimes(1)
    } finally {
      vi.useRealTimers()
    }
  })

  it('gives a timed-out read one fresh budget before failing the caller', async () => {
    vi.useFakeTimers()
    try {
      let calls = 0
      const fetchImpl = vi.fn((_url: unknown, init?: RequestInit) => {
        calls += 1
        if (calls === 1) {
          return new Promise<Response>((_resolve, reject) => {
            init?.signal?.addEventListener('abort', () => reject(init.signal?.reason), { once: true })
          })
        }
        return Promise.resolve(Response.json({ result: { id: 'thread-1' } }))
      })
      vi.stubGlobal('fetch', fetchImpl)
      const pending = callManagerStore(manager, 'thread', 'get', { threadId: 'thread-1' })
      await vi.advanceTimersByTimeAsync(30_000)
      await expect(pending).resolves.toEqual({ id: 'thread-1' })
      expect(fetchImpl).toHaveBeenCalledTimes(2)
    } finally {
      vi.useRealTimers()
      vi.unstubAllGlobals()
    }
  })

  it.each([
    [500, 'manager_persistence_degraded'],
    [503, 'mutation_result_unavailable'],
    [409, 'stale_turn_fence']
  ] as const)('never retries an ambiguous or stale write (%i %s)', async (status, code) => {
    const send = vi.fn(async () => Response.json({ code }, { status }))
    vi.stubGlobal('fetch', send)
    await expect(callManagerStore(manager, 'session', 'appendEvent', {})).rejects.toMatchObject({ status, code })
    expect(send).toHaveBeenCalledOnce()
  })

  it('cancels a parked history mutation before it can be sent again', async () => {
    vi.useFakeTimers()
    try {
      const send = vi.fn(async () => Response.json({ code: 'manager_persistence_degraded' }, { status: 503 }))
      vi.stubGlobal('fetch', send)
      const stop = new AbortController()
      const pending = callManagerStore(manager, 'session', 'appendEvent', {}, stop.signal)
      const rejected = expect(pending).rejects.toThrow('turn cancelled')
      await vi.advanceTimersByTimeAsync(100)
      stop.abort(new Error('turn cancelled'))
      await rejected
      await vi.advanceTimersByTimeAsync(30_000)
      expect(send).toHaveBeenCalledOnce()
    } finally {
      vi.useRealTimers()
    }
  })

  it('bounds repeated storage rejection by the original history request budget', async () => {
    vi.useFakeTimers()
    try {
      const code = 'manager_persistence_degraded'
      const send = vi.fn(async () => Response.json({ code }, { status: 503 }))
      vi.stubGlobal('fetch', send)
      const rejected = expect(callManagerStore(manager, 'session', 'appendEvent', {})).rejects
        .toMatchObject({ status: 503, code })
      await vi.advanceTimersByTimeAsync(30_000)
      await rejected
      expect(send.mock.calls.length).toBeGreaterThan(1)
      expect(send.mock.calls.length).toBeLessThan(25)
    } finally {
      vi.useRealTimers()
    }
  })

  it('parks a refused fenced write past its original expiry without changing payload or authority', async () => {
    vi.useFakeTimers()
    try {
      const current = { discovery: { ...manager.discovery, instanceId: 'owner' } }
      const start = Date.now()
      const writes: string[] = []
      const body = { value: 'original', turnFence: { threadId: 't', turnId: 'u', ownerFlavor: 'production', ownerInstanceId: 'r', fencingToken: 42 },
        replay: { requestId: 'same', managerInstanceId: 'owner', expiresAt: start + 30_000 } }
      const send = vi.fn<typeof fetch>(async (url, init) => {
        if (String(url).endsWith('/health')) return Response.json({
          instanceId: 'owner', persistence: { state: Date.now() - start < 40_000 ? 'degraded' : 'healthy' }
        })
        if (String(url).endsWith('/leases/threads/t')) return Response.json({ lease: body.turnFence })
        writes.push(String(init?.body))
        if (writes.length === 1) {
          current.discovery = { ...current.discovery, instanceId: 'replacement', baseUrl: 'http://127.0.0.1:9' }
          return Response.json({ code: 'manager_persistence_degraded' }, { status: 503 })
        }
        return Response.json({ ok: true })
      })
      const pending = requestManagerJson(current, '/write', {
        method: 'POST', body, fetch: send, timeoutMs: 30_000, retryRejectedMutation: 'fenced-turn'
      })
      body.value = 'changed by caller'
      await vi.advanceTimersByTimeAsync(43_000)
      expect(await pending).toEqual({ ok: true })
      expect(writes).toHaveLength(2)
      expect(send.mock.calls.every(([url]) => String(url).startsWith(manager.discovery.baseUrl))).toBe(true)
      const retried = JSON.parse(writes[1])
      expect(retried.replay.expiresAt).toBeGreaterThan(Date.now())
      retried.replay.expiresAt = start + 30_000
      expect(retried).toEqual(JSON.parse(writes[0]))
    } finally {
      vi.useRealTimers()
    }
  })

  it('abandons a parked write when the original lease disappears during an outage', async () => {
    vi.useFakeTimers()
    try {
      const current = { discovery: { ...manager.discovery, instanceId: 'm' } }
      let writes = 0
      const send = vi.fn<typeof fetch>(async (url) => {
        if (String(url).endsWith('/health')) {
          return Response.json({ instanceId: 'm', persistence: { state: 'degraded' } })
        }
        if (String(url).endsWith('/leases/threads/t')) return Response.json({ lease: null })
        writes++
        return Response.json({ code: 'manager_persistence_degraded' }, { status: 503 })
      })
      const pending = requestManagerJson(current, '/write', {
        method: 'POST', fetch: send, retryRejectedMutation: 'fenced-turn',
        body: { turnFence: { threadId: 't' }, replay: { managerInstanceId: 'm' } }
      })
      const rejected = expect(pending).rejects.toMatchObject({ code: 'stale_turn_fence' })
      await vi.advanceTimersByTimeAsync(10_000)
      await rejected
      expect(writes).toBe(1)
    } finally {
      vi.useRealTimers()
    }
  })

  it('never extends the replay window after an ambiguous transport failure', async () => {
    const send = vi.fn<typeof fetch>().mockRejectedValueOnce(broken()).mockImplementation(async () =>
      Response.json({ code: 'manager_persistence_degraded' }, { status: 503 }))
    await expect(requestManagerJson(manager, '/write', {
      method: 'POST', body: {}, fetch: send, timeoutMs: 300, retrySafe: true, retryRejectedMutation: 'fenced-turn'
    })).rejects.toMatchObject({ code: 'manager_persistence_degraded' })
    expect(send.mock.calls.every(([url]) => String(url).endsWith('/write'))).toBe(true)
  })

  it('never replays a write after a Manager deadline', async () => {
    vi.useFakeTimers()
    try {
      const fetchImpl = vi.fn((_url: unknown, init?: RequestInit) => new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => reject(init.signal?.reason), { once: true })
      }))
      vi.stubGlobal('fetch', fetchImpl)
      const pending = callManagerStore(manager, 'session', 'appendEvent', { event: {} })
      const rejected = expect(pending).rejects.toMatchObject({
        name: 'ServiceManagerTransportError', kind: 'timeout'
      })
      await vi.advanceTimersByTimeAsync(30_000)
      await rejected
      expect(fetchImpl).toHaveBeenCalledTimes(1)
    } finally {
      vi.useRealTimers()
      vi.unstubAllGlobals()
    }
  })
})
