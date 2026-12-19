import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  makeHarness, seedDispatch, seedWorker, setupAdeStores, teardownAdeStores,
  turnRecord, workerThread, type AdeStores
} from './manager-controls-test-support.js'

let stores: AdeStores
const stat = { changedFiles: 1, insertions: 2, deletions: 1, patchArtifactId: 'art_partial' }

beforeEach(async () => {
  stores = await setupAdeStores()
  await seedWorker(stores)
})
afterEach(async () => teardownAdeStores(stores))

describe('partial worker results', () => {
  for (const [state, outcome] of [['cancelled', 'aborted'], ['failed', 'failed']] as const) {
    it(`retains a reviewable patch when ${state} precedes the terminal hook`, async () => {
      const h = makeHarness(stores, { workspaceStat: stat })
      await seedDispatch(stores, { state, failureReason: 'original reason' })
      await stores.threads.upsert({ ...workerThread(), turns: [
        turnRecord({ status: outcome, clientRequestId: 'dsp_held' })
      ] })
      await h.lifecycle.handleWorkerTurnTerminal('wrk_1', 'turn_w1', outcome)
      await h.lifecycle.handleWorkerTurnTerminal('wrk_1', 'turn_w1', outcome)
      expect(await stores.dispatches.get('thr_mgr', 'dsp_held')).toMatchObject({
        state, failureReason: 'original reason', capture: stat, turnId: 'turn_w1'
      })
      expect(h.activity.apply).toHaveBeenCalledWith('wrk_1', { reviewRequired: true, reviewStatus: 'pending' }, 'runtime')
      expect(h.taskWorkspaces.captureForDispatch).toHaveBeenCalledTimes(1)
      expect(await stores.notices.pending('thr_mgr')).toEqual([])
      expect(h.taskWorkspaces.discard).not.toHaveBeenCalled()
      expect(h.taskWorkspaces.integrate).not.toHaveBeenCalled()
    })
  }

  it('retries a failed capture without settling the failed dispatch twice', async () => {
    const h = makeHarness(stores, { workspaceStat: stat })
    await seedDispatch(stores, { state: 'accepted', turnId: 'turn_w1' })
    await stores.threads.upsert({ ...workerThread(), turns: [turnRecord({ status: 'failed' })] })
    h.taskWorkspaces.captureForDispatch.mockRejectedValueOnce(new Error('temporarily unavailable'))
    await h.lifecycle.handleWorkerTurnTerminal('wrk_1', 'turn_w1', 'failed')
    expect((await stores.dispatches.get('thr_mgr', 'dsp_held'))?.state).toBe('failed')
    await h.lifecycle.handleWorkerTurnTerminal('wrk_1', 'turn_w1', 'failed')
    expect((await stores.dispatches.get('thr_mgr', 'dsp_held'))?.capture).toEqual(stat)
    expect(await stores.notices.pending('thr_mgr')).toHaveLength(1)
  })

  it('does not attribute a newer turn to a cancelled dispatch', async () => {
    const h = makeHarness(stores, { workspaceStat: stat })
    await seedDispatch(stores, { state: 'cancelled', turnId: 'turn_w1' })
    await stores.threads.upsert({ ...workerThread(), turns: [
      turnRecord({ status: 'aborted' }), turnRecord({ id: 'turn_w2' })
    ] })
    await h.lifecycle.handleWorkerTurnTerminal('wrk_1', 'turn_w1', 'aborted')
    expect(h.taskWorkspaces.captureForDispatch).not.toHaveBeenCalled()
  })

  it('captures only the active assignment before detaching the worker', async () => {
    const h = makeHarness(stores, { workspaceStat: stat })
    await seedDispatch(stores, { state: 'accepted', turnId: 'turn_w1' })
    await seedDispatch(stores, { dispatchId: 'dsp_queue' })
    await stores.threads.upsert({ ...workerThread(), turns: [turnRecord({ clientRequestId: 'dsp_held' })] })
    expect((await h.teamControls.detachWorker('wrk_1')).ok).toBe(true)
    expect(await stores.dispatches.get('thr_mgr', 'dsp_held')).toMatchObject({ state: 'cancelled', capture: stat })
    const queued = await stores.dispatches.get('thr_mgr', 'dsp_queue')
    expect(queued?.state).toBe('cancelled')
    expect(queued?.capture).toBeUndefined()
    expect(h.taskWorkspaces.captureForDispatch).toHaveBeenCalledTimes(1)
    expect(h.activity.apply).toHaveBeenCalledWith('wrk_1', { reviewRequired: true, reviewStatus: 'pending' }, 'runtime')
  })
})
