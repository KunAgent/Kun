// Build a *drained* export through the same state machine as a real Manager.
// No server is started, and no registration secrets survive in the export.
import assert from 'node:assert/strict'
import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { ServiceManagerState } from '../../kun/src/manager/service-manager-state.ts'
import { FENCE_FLOOR_KEY } from '../../kun/src/manager/service-manager-state-fence-floor.ts'

export async function exportManager(dataDir, createdAt) {
  const now = new Date(createdAt)
  const state = new ServiceManagerState()
  const owner = { ownerInstanceId: 'fixture', ownerFlavor: 'production' }
  state.register({ flavor: owner.ownerFlavor, instanceId: owner.ownerInstanceId,
    pid: process.pid, startedAt: createdAt, host: '127.0.0.1', port: 18899,
    baseUrl: 'http://127.0.0.1:18899', runtimeToken: 'fixture-only' }, now)
  const resource = 'fixture-resource'
  for (let i = 1; i <= 3; i++) {
    if (i <= 2) {
      const thread = state.acquireLease({ ...owner, threadId: 'empty', turnId: `old-${i}` }, now)
      assert.equal(thread.fencingToken, i)
      assert(state.releaseLease(thread))
    }
    const grant = state.acquireResource({ ...owner, resource }, now)
    assert(grant.acquired)
    assert.equal(grant.lease.fencingToken, i)
    assert(state.releaseResource(grant.lease, now))
  }
  assert(state.unregister(owner.ownerFlavor, owner.ownerInstanceId))
  const report = { phase: 'resume', sourceId: 'desktop', sequence: 7, observedAt: now, receivedAt: now }
  assert(state.reportHostPower(report))
  const snapshot = state.durableSnapshot()
  assert.equal(snapshot.version, 5)
  assert.equal(snapshot.threadLeaseFenceHighWater[FENCE_FLOOR_KEY], 2)
  assert.equal(snapshot.resourceFenceHighWater[FENCE_FLOOR_KEY], 3)
  const restored = ServiceManagerState.restore(snapshot)
  assert(!restored.reportHostPower(report))
  assert.deepEqual(restored.durableSnapshot(), snapshot)
  await writeFile(join(dataDir, 'manager-state.json'), JSON.stringify(snapshot), { flag: 'wx' })
  return snapshot
}
