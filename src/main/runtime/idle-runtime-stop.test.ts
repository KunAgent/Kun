import { describe, expect, it, vi } from 'vitest'
import type { ServiceManagerConnection } from '../../../kun/src/manager/manager-client.js'
import { reserveIdleRuntimeStop } from './idle-runtime-stop'

const target = { pid: 123, managerInstanceId: 'manager-id', runtimeInstanceId: 'runtime-id' }
function setup() {
  const fetch = vi.fn<typeof globalThis.fetch>()
  const input = {
    manager: { discovery: {
      baseUrl: 'http://127.0.0.1:8000', managerToken: 'manager-token', instanceId: target.managerInstanceId
    } } as ServiceManagerConnection,
    pid: target.pid, baseUrl: 'http://127.0.0.1:8001',
    headers: new Headers({ authorization: 'Bearer runtime-token' }), fetch
  }
  return { fetch, reserve: () => reserveIdleRuntimeStop(input) }
}

function info(count: string | null, pid = target.pid) {
  return Response.json({ instanceId: target.runtimeInstanceId, pid }, {
    headers: count === null ? {} : { 'x-kun-active-turn-count': count }
  })
}

describe('GUI idle stop', () => {
  it.each([null, '1', '-1', 'invalid'])('preserves unknown or active work (%s)', async (count) => {
    const { fetch, reserve } = setup()
    fetch.mockResolvedValueOnce(info(count))
    await expect(reserve()).rejects.toMatchObject({ code: 'runtime_busy' })
    expect(fetch).toHaveBeenCalledTimes(1)
  })

  it('preserves a mismatched child and fails closed on a missing or rejecting Manager', async () => {
    const { fetch, reserve } = setup()
    fetch.mockResolvedValueOnce(info('0', 999))
    await expect(reserve()).rejects.toMatchObject({ code: 'runtime_busy' })
    fetch.mockResolvedValueOnce(info('0')).mockRejectedValueOnce(new Error('offline'))
    await expect(reserve()).rejects.toMatchObject({ code: 'runtime_busy' })
    fetch.mockResolvedValueOnce(info('0')).mockResolvedValueOnce(new Response(null, { status: 409 }))
    await expect(reserve()).rejects.toMatchObject({ code: 'runtime_busy' })
    fetch.mockResolvedValueOnce(info('0')).mockResolvedValueOnce(Response.json({
      ...target, managerInstanceId: 'other', expiresAt: Date.now() + 30_000
    }))
    await expect(reserve()).rejects.toMatchObject({ code: 'runtime_busy' })
  })

  it('requires a reservation for the exact Runtime and Manager', async () => {
    const { fetch, reserve } = setup()
    const expiresAt = Date.now() + 30_000
    fetch.mockResolvedValueOnce(info('0')).mockResolvedValueOnce(Response.json({ ...target, expiresAt }))
    await expect(reserve()).resolves.toMatchObject({ expiresAt })
    expect(fetch).toHaveBeenLastCalledWith('http://127.0.0.1:8000/v1/manager/reserve-idle-stop',
      expect.objectContaining({
        method: 'POST', headers: expect.objectContaining({ authorization: 'Bearer manager-token' })
      }))
    expect(JSON.parse(String(fetch.mock.calls[1]?.[1]?.body))).toEqual(target)
  })
})
