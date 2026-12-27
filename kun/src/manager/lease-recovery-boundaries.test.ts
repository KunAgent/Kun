import { describe, expect, it } from 'vitest'
import {
  RuntimeRegistrationRequiredError,
  ServiceManagerState,
  ThreadLeaseBusyError
} from './service-manager-state.js'

const start = new Date('2026-01-02T00:00:00.000Z')
const later = (ms: number) => new Date(start.getTime() + ms)
const instanceId = 'same-id'
const thread = { threadId: 'thread', turnId: 'turn', ownerInstanceId: instanceId, ownerFlavor: 'production' as const }
const desktop = { resource: 'desktop-host', ownerInstanceId: instanceId, ownerFlavor: 'development' as const }
function register(state: ServiceManagerState, flavor: 'production' | 'development', now = start) {
  state.register({
    flavor, instanceId, pid: process.pid, startedAt: start.toISOString(),
    host: '127.0.0.1', port: 1, baseUrl: 'http://127.0.0.1:1', runtimeToken: 'test'
  }, now)
}

describe('lease recovery boundaries', () => {
  it('does not let matching instance and turn IDs transfer ownership across flavors', () => {
    const state = new ServiceManagerState()
    register(state, 'production')
    register(state, 'development')
    const owner = state.acquireLease(thread, start)
    expect(() => state.acquireLease({ ...thread, ownerFlavor: 'development' }, later(1)))
      .toThrow(ThreadLeaseBusyError)
    expect(state.lease(thread.threadId, later(1))).toEqual(owner)
  })

  it('does not grant new work to a stale slot before the next periodic sweep', () => {
    const state = new ServiceManagerState()
    register(state, 'production')
    expect(() => state.acquireLease(thread, later(20_001))).toThrow(RuntimeRegistrationRequiredError)
    expect(state.durableSnapshot().leases).toEqual([])
    expect(state.heartbeat('production', instanceId, later(20_002))).toBe(true)
    expect(state.acquireLease(thread, later(20_003)).fencingToken).toBe(1)
  })

  it('restores pending leases as a lower bound even if the legacy high water is missing', () => {
    const state = new ServiceManagerState()
    register(state, 'production')
    const lease = state.acquireLease(thread, start)
    const pending = { ...lease, fencingToken: 9 }
    const restored = ServiceManagerState.restore({
      ...state.durableSnapshot(), leases: [], threadLeaseFenceHighWater: {}, pendingExpiredLeases: [pending]
    })
    expect(restored.completeExpiredLeaseReconciliation(pending)).toBe(true)
    expect(restored.acquireLease(thread, later(2)).fencingToken).toBeGreaterThan(pending.fencingToken)
  })

  it('does not preempt a singleton while its commit is protected, including after restart', () => {
    const state = new ServiceManagerState()
    const { lease } = state.acquireResource(desktop, start)
    expect(state.beginResourceCommit(lease, 'reservation', later(1))).not.toBeNull()
    const restored = ServiceManagerState.restore(state.durableSnapshot())
    const preferred = { ...desktop, ownerFlavor: 'production' as const }
    expect(restored.acquireResource(preferred, later(2)).acquired).toBe(false)
    expect(restored.endResourceCommit(lease, 'reservation')).toBe(true)
    expect(restored.acquireResource(preferred, later(3)).acquired).toBe(true)
  })

  it('uses the suspension reference for release just as it does for renewal', () => {
    const state = new ServiceManagerState()
    const { lease } = state.acquireResource(desktop, start)
    state.beginResourceCommit(lease, 'reservation', later(1))
    state.noteHostSuspended(later(2))
    expect(state.releaseResource(lease, later(60_000))).toBe(false)
    expect(state.endResourceCommit(lease, 'reservation')).toBe(true)
    expect(state.releaseResource(lease, later(60_001))).toBe(true)
  })
})
