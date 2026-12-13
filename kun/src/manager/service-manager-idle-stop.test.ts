import { afterEach, describe, expect, it, vi } from 'vitest'
import { dispatchRequest } from '../server/http-server.js'
import { Router } from '../server/router.js'
import { addIdleStopRoute } from './service-manager-idle-stop.js'
import { buildServiceManagerRouter } from './service-manager-router.js'
import { ServiceManagerState } from './service-manager-state.js'

const target = { managerInstanceId: 'manager', runtimeInstanceId: 'runtime', pid: 101 }
const reserve = '/v1/manager/reserve-idle-stop'
const acquire = '/v1/leases/threads/thread/acquire'
const owner = { turnId: 'turn', ownerFlavor: 'production' as const, ownerInstanceId: 'runtime' }

function setup(degraded = false) {
  const state = new ServiceManagerState()
  const startedAt = new Date().toISOString()
  const reg = {
    flavor: owner.ownerFlavor, instanceId: 'runtime', pid: target.pid, startedAt,
    host: '127.0.0.1', port: 1, baseUrl: 'http://127.0.0.1:1', runtimeToken: 'fixture'
  }
  state.register(reg)
  const router = buildServiceManagerRouter({
    state, instanceId: target.managerInstanceId, managerToken: 'fixture', startedAt,
    statePersistence: () => ({ degraded, durableLag: 0 })
  })
  const post = (path: string, body: unknown, token = 'fixture') => dispatchRequest(router, new Request(
    'http://127.0.0.1' + path,
    {
      method: 'POST',
      headers: { authorization: 'Bearer ' + token, 'content-type': 'application/json' },
      body: JSON.stringify(body)
    }
  ))
  return { state, post, reg }
}

afterEach(() => { vi.useRealTimers() })

describe('Manager idle stop', () => {
  it('refuses an unauthenticated, stale, degraded or busy stop', async () => {
    const { post } = setup()
    expect((await post(reserve, target, 'wrong')).status).toBe(401)
    for (const mismatch of [{ pid: 102 }, { managerInstanceId: 'old' }, { runtimeInstanceId: 'old' }]) {
      expect((await post(reserve, { ...target, ...mismatch })).status).toBe(409)
    }
    expect((await setup(true).post(reserve, target)).status).toBe(409)
    expect((await post(acquire, owner)).status).toBe(200)
    expect((await post(reserve, target)).status).toBe(409)
  })

  it('releases only the matching reservation and reopens thread admission', async () => {
    const { post } = setup()
    const { reservationId } = await (await post(reserve, target)).json() as { reservationId: string }
    const release = '/v1/manager/release-idle-stop'
    expect(await (await post(release, { ...target, pid: 102, reservationId })).json()).toEqual({ released: false })
    expect((await post(acquire, owner)).status).toBe(409)
    expect(await (await post(release, { ...target, reservationId })).json()).toEqual({ released: true })
    expect((await post(acquire, owner)).status).toBe(200)
  })

  it('fails closed when scheduled reminder state is unavailable', async () => {
    const { post } = setup()
    expect((await post(reserve, { ...target, preserveRoomReminders: true })).status).toBe(409)
  })

  it('keeps a runtime awake while a scheduled Room reminder exists', async () => {
    const { state, reg } = setup()
    const router = new Router()
    const hasScheduledRoomReminders = vi.fn(async () => true)
    const idleStop = addIdleStopRoute(router, {
      state, instanceId: target.managerInstanceId, managerToken: 'fixture',
      statePersistence: () => ({ degraded: false, durableLag: 0 }),
      hasScheduledRoomReminders, serializeRoomWrite: async (operation) => operation()
    })
    const reservePreservingReminders = () => dispatchRequest(router, new Request(`http://127.0.0.1${reserve}`, {
      method: 'POST', headers: { authorization: 'Bearer fixture', 'content-type': 'application/json' },
      body: JSON.stringify({ ...target, preserveRoomReminders: true })
    }))
    expect((await reservePreservingReminders()).status).toBe(409)
    expect(idleStop.isReserved(reg.instanceId)).toBe(false)
    hasScheduledRoomReminders.mockResolvedValue(false)
    expect((await reservePreservingReminders()).status).toBe(200)
    expect(idleStop.blocksRoomReminderWrites()).toBe(true)
    state.unregister(reg.flavor, reg.instanceId)
    expect(idleStop.blocksRoomReminderWrites()).toBe(false)
  })

  it('admits only one side of a racing stop and acquisition', async () => {
    const { post } = setup()
    const responses = await Promise.all([post(reserve, target), post(acquire, owner)])
    expect(responses.map(({ status }) => status).sort()).toEqual([200, 409])
  })

  it('blocks acquisitions only for the reserved generation and expires a lost stop', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    const { post, state, reg } = setup()
    const response = await post(reserve, target)
    expect(response.status).toBe(200)
    const { expiresAt } = await response.json() as { expiresAt: number }
    expect((await post(acquire, owner)).status).toBe(409)
    vi.setSystemTime(expiresAt)
    state.heartbeat(reg.flavor, reg.instanceId)
    expect((await post(acquire, owner)).status).toBe(200)

    const next = setup()
    expect((await next.post(reserve, target)).status).toBe(200)
    next.state.unregister(reg.flavor, reg.instanceId)
    next.state.register({ ...reg, instanceId: 'replacement' })
    expect((await next.post(acquire, { ...owner, ownerInstanceId: 'replacement' })).status).toBe(200)
  })
})
