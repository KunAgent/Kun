import { afterEach, describe, expect, it, vi } from 'vitest'
import { fencedAtomicJsonMutation } from './service-manager-router-fenced-mutation.js'
import { ServiceManagerState } from './service-manager-state.js'

function fixture() {
  const state = new ServiceManagerState()
  const fence = state.acquireResource({
    resource: 'atomic-json', ownerFlavor: 'production', ownerInstanceId: 'runtime'
  }).lease
  return { state, fence, end: vi.spyOn(state, 'endResourceCommit') }
}

afterEach(() => { vi.useRealTimers() })

describe('fenced atomic mutation cleanup', () => {
  it('releases the reservation even if the initial flush and cleanup both fail', async () => {
    const { state, fence, end } = fixture()
    const operation = vi.fn()
    const flushState = vi.fn().mockRejectedValueOnce(new Error('initial')).mockRejectedValue(new Error('cleanup'))
    await expect(fencedAtomicJsonMutation({ state, flushState }, { fence }, operation)).rejects.toThrow('initial')
    expect(operation).not.toHaveBeenCalled()
    expect(end).toHaveBeenCalledOnce()
    expect(flushState).toHaveBeenCalledTimes(2)
    expect(state.beginResourceCommit(fence, 'next')).not.toBeNull()
  })

  it('does not acknowledge a successful operation if its release cannot be persisted', async () => {
    const { state, fence, end } = fixture()
    const flushState = vi.fn().mockResolvedValueOnce(undefined).mockRejectedValueOnce(new Error('release flush'))
    const operation = vi.fn(async () => 'written')
    await expect(fencedAtomicJsonMutation({ state, flushState }, { fence }, operation)).rejects.toThrow('release flush')
    expect(operation).toHaveBeenCalledOnce()
    expect(end).toHaveBeenCalledOnce()
  })

  it('awaits an in-flight renewal, but does not let its failure bypass release', async () => {
    vi.useFakeTimers()
    const { state, fence, end } = fixture()
    const flushState = vi.fn(async () => {})
    let rejectRenewal!: (error: Error) => void
    const renewal = new Promise<void>((_, reject) => { rejectRenewal = reject })
    const result = fencedAtomicJsonMutation({ state, flushState, flushStateForRenewal: () => renewal },
      { fence }, async () => new Promise<void>((resolve) => setTimeout(resolve, 3500)))
    await vi.advanceTimersByTimeAsync(4000)
    expect(end).not.toHaveBeenCalled()
    rejectRenewal(new Error('renewal'))
    await expect(result).rejects.toThrow('renewal')
    expect(end).toHaveBeenCalledOnce()
    expect(flushState).toHaveBeenCalledTimes(2)
  })

  it('fails closed at the actual write after an earlier renewal rejection', async () => {
    vi.useFakeTimers()
    const { state, fence, end } = fixture()
    const write = vi.fn()
    const flushStateForRenewal = vi.fn().mockRejectedValue(new Error('renewal failed'))
    const result = fencedAtomicJsonMutation({ state, flushStateForRenewal }, { fence }, async (beforeCommit) => {
      await new Promise<void>((resolve) => setTimeout(resolve, 6500))
      beforeCommit?.()
      write()
    })
    await Promise.all([expect(result).rejects.toThrow('renewal failed'), vi.advanceTimersByTimeAsync(7000)])
    expect(write).not.toHaveBeenCalled()
    expect(flushStateForRenewal).toHaveBeenCalledOnce()
    expect(end).toHaveBeenCalledOnce()
  })

  it('preserves the operation error and does not release an externally owned reservation', async () => {
    const { state, fence, end } = fixture()
    const commitId = 'caller'
    state.beginResourceCommit(fence, commitId)
    await expect(fencedAtomicJsonMutation({ state }, { fence, commitId }, async () => {
      throw new Error('operation')
    })).rejects.toThrow('operation')
    expect(end).not.toHaveBeenCalled()
    expect(state.endResourceCommit(fence, commitId)).toBe(true)
  })
})
