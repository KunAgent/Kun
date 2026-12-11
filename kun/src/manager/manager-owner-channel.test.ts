import { describe, expect, it, vi } from 'vitest'
import { EventEmitter } from 'node:events'
import type { AppSessionOwner } from '../contracts/app-session-owner.js'
import type { RuntimeRegistration } from '../contracts/runtime-flavor.js'
import {
  armOwnerLossExitDeadline,
  drainManagerAfterOwnerLoss,
  monitorManagerOwner,
  ownedManagerRuntimes,
  stopManagerAfterOwnerLoss
} from './manager-owner-channel.js'

const owner: AppSessionOwner = {
  ownerSessionId: 'gui-session',
  ownerKind: 'gui',
  ownerPid: process.pid,
  ownerStartedAt: new Date().toISOString(),
  ownerProcessIdentity: 'test-identity',
  generation: 1
}

const foreign: AppSessionOwner = { ...owner, ownerSessionId: 'foreign-session' }

function registration(input: {
  pid: number
  appOwner?: AppSessionOwner
  instanceId?: string
}): RuntimeRegistration {
  return {
    flavor: 'production',
    instanceId: input.instanceId ?? `runtime-${input.pid}`,
    pid: input.pid,
    startedAt: new Date().toISOString(),
    host: '127.0.0.1',
    port: 18900,
    baseUrl: 'http://127.0.0.1:18900',
    runtimeToken: 'token',
    ...(input.appOwner ? { appOwner: input.appOwner } : {})
  }
}

function handle(slots: RuntimeRegistration[], discoveryPid?: number) {
  return {
    beginDrain: vi.fn(),
    close: vi.fn(async () => undefined),
    discovery: { appOwner: owner, ...(discoveryPid !== undefined ? { pid: discoveryPid } : {}) },
    state: {
      snapshot: () => slots.map((item) => ({
        registration: item,
        lastHeartbeatAt: new Date().toISOString()
      }))
    }
  }
}

describe('manager owner-loss drain', () => {
  it('ignores Runtime slots that belong to a different application owner', () => {
    const foreignRuntime = registration({ pid: process.pid, appOwner: foreign })
    expect(ownedManagerRuntimes(handle([foreignRuntime]))).toEqual([])
  })

  it('does not wait on a foreign live Runtime during owner-loss drain', async () => {
    const foreignRuntime = registration({ pid: process.pid, appOwner: foreign })
    await expect(drainManagerAfterOwnerLoss(handle([foreignRuntime]), {
      deadlineMs: 50,
      fetchImpl: (async () => { throw new Error('should not shutdown a foreign runtime') }) as typeof fetch
    })).resolves.toBeUndefined()
  })

  it('still waits for foreign live Runtimes on a requested all-consumer drain', async () => {
    const foreignRuntime = registration({ pid: process.pid, appOwner: foreign })
    await expect(drainManagerAfterOwnerLoss(handle([foreignRuntime]), {
      deadlineMs: 40,
      wait: 'all',
      fetchImpl: (async () => new Response(null, { status: 204 })) as typeof fetch
    })).rejects.toThrow(/Owned Runtime remained alive/)
  })

  it('times out only on owned live Runtimes', async () => {
    const ownedRuntime = registration({ pid: process.pid, appOwner: owner })
    await expect(drainManagerAfterOwnerLoss(handle([ownedRuntime]), {
      deadlineMs: 40,
      fetchImpl: (async () => new Response(null, { status: 204 })) as typeof fetch
    })).rejects.toThrow(/Owned Runtime remained alive/)
  })

  it('still closes and unpublishes when owned drain times out', async () => {
    const ownedRuntime = registration({ pid: process.pid, appOwner: owner })
    const manager = handle([ownedRuntime])
    await stopManagerAfterOwnerLoss(manager, {
      deadlineMs: 40,
      fetchImpl: (async () => new Response(null, { status: 204 })) as typeof fetch
    })
    expect(manager.close).toHaveBeenCalledOnce()
  })

  it.each(['owned', 'all'] as const)('does not self-wait on a co-hosted Runtime sharing Manager PID (wait: %s)', async (wait) => {
    const coHostedRuntime = registration({ pid: process.pid, appOwner: owner, instanceId: 'cohosted' })
    const fetchImpl = vi.fn(async () => { throw new Error('should not HTTP-shutdown co-hosted runtime') })
    await expect(drainManagerAfterOwnerLoss(handle([coHostedRuntime], process.pid), {
      deadlineMs: 2_000,
      wait,
      fetchImpl: fetchImpl as unknown as typeof fetch
    })).resolves.toBeUndefined()
    expect(fetchImpl).not.toHaveBeenCalled()
  })

  it('still waits on external live Runtimes even when a co-hosted Runtime is registered', async () => {
    const coHostedRuntime = registration({ pid: 999_999, appOwner: owner, instanceId: 'cohosted' })
    const externalRuntime = registration({ pid: process.pid, appOwner: owner, instanceId: 'external' })
    const fetchImpl = vi.fn(async () => new Response(null, { status: 204 }))
    await expect(drainManagerAfterOwnerLoss(handle([coHostedRuntime, externalRuntime], 999_999), {
      deadlineMs: 40,
      fetchImpl: fetchImpl as unknown as typeof fetch
    })).rejects.toThrow(/Owned Runtime remained alive/)
    expect(fetchImpl).toHaveBeenCalledOnce()
  })
})

describe('manager owner-loss exit deadline', () => {
  it('arms the deadline when the parent disconnects during an already requested stop', async () => {
    vi.useFakeTimers()
    const channel = Object.assign(new EventEmitter(), { connected: true, send: vi.fn() })
    const exit = vi.fn()
    const monitor = monitorManagerOwner(owner, { channel: channel as never, exit, deadlineMs: 1_000 })
    try {
      channel.emit('message', { type: 'kun-manager-stop', owner })
      await monitor.stopRequested
      channel.emit('disconnect')
      await monitor.disconnected
      await vi.advanceTimersByTimeAsync(1_000)
      expect(exit).toHaveBeenCalledWith(75)
    } finally {
      monitor.dispose()
      vi.useRealTimers()
    }
  })

  it('covers startup that is still waiting when the owner exits', async () => {
    vi.useFakeTimers()
    const channel = Object.assign(new EventEmitter(), { connected: true, send: vi.fn() })
    const exit = vi.fn()
    const monitor = monitorManagerOwner(owner, { channel: channel as never, exit, deadlineMs: 1_000 })
    try {
      channel.emit('disconnect')
      await expect(monitor.startGranted).resolves.toBe(false)
      await vi.advanceTimersByTimeAsync(1_000)
      expect(exit).toHaveBeenCalledWith(75)
    } finally {
      monitor.dispose()
      vi.useRealTimers()
    }
  })

  it('exits when owner-loss cleanup stalls past the deadline', async () => {
    vi.useFakeTimers()
    try {
      const exit = vi.fn()
      const log = vi.fn()
      armOwnerLossExitDeadline(exit, { deadlineMs: 1_000, log })
      await vi.advanceTimersByTimeAsync(999)
      expect(exit).not.toHaveBeenCalled()
      await vi.advanceTimersByTimeAsync(1)
      expect(exit).toHaveBeenCalledWith(75)
      expect(log).toHaveBeenCalledWith(expect.stringContaining('did not finish within 1000ms'))
    } finally {
      vi.useRealTimers()
    }
  })

  it('does not exit once cleanup finished and the deadline was cancelled', async () => {
    vi.useFakeTimers()
    try {
      const exit = vi.fn()
      const cancel = armOwnerLossExitDeadline(exit, { deadlineMs: 1_000, log: vi.fn() })
      cancel()
      await vi.advanceTimersByTimeAsync(5_000)
      expect(exit).not.toHaveBeenCalled()
    } finally {
      vi.useRealTimers()
    }
  })
})
