import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { AppSettingsV1 } from '../../shared/app-settings'
import { normalizeAppSettings } from '../../shared/app-settings'
import { kunRuntimeAdapter } from './kun-adapter'

const harness = vi.hoisted(() => ({
  child: { pid: 123 },
  manager: { discovery: { instanceId: 'manager' } },
  reserve: vi.fn<() => Promise<{ expiresAt: number; release: () => Promise<void> }>>(),
  release: vi.fn(async () => undefined),
  stop: vi.fn(async () => undefined)
}))

vi.mock('../kun-process', () => ({
  currentKunChild: () => harness.child,
  getKunServiceManagerBinding: () => harness.manager,
  stopKunChildAndWait: harness.stop
}))
vi.mock('./idle-runtime-stop', async (original) => ({
  ...await original<typeof import('./idle-runtime-stop')>(),
  reserveIdleRuntimeStop: harness.reserve
}))

describe('final automatic stop check', () => {
  const settings = normalizeAppSettings({} as AppSettingsV1)
  beforeEach(() => {
    harness.reserve.mockReset().mockResolvedValue({ expiresAt: Date.now() + 30_000, release: harness.release })
    harness.release.mockClear()
    harness.stop.mockClear()
  })

  it('stops the same owned child within the reservation', async () => {
    await kunRuntimeAdapter.stopSharedAndWait(settings)
    expect(harness.stop).toHaveBeenCalledOnce()
  })

  it.each(['child', 'manager', 'expiry', 'suspend'])('rejects a stale decision after %s changes', async (change) => {
    harness.reserve.mockImplementationOnce(async () => {
      if (change === 'child') harness.child = { ...harness.child }
      if (change === 'manager') harness.manager.discovery = { instanceId: 'new-manager' }
      return { expiresAt: Date.now() + (change === 'expiry' ? 100 : 30_000), release: harness.release }
    })
    await expect(kunRuntimeAdapter.stopSharedAndWait(settings, () => change !== 'suspend'))
      .rejects.toMatchObject({ code: 'runtime_busy' })
    expect(harness.stop).not.toHaveBeenCalled()
    expect(harness.release).toHaveBeenCalledOnce()
  })
})
