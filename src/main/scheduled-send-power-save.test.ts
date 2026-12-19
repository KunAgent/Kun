import { describe, expect, it, vi } from 'vitest'
import { ScheduledSendPowerSaveMonitor } from './scheduled-send-power-save'

describe('ScheduledSendPowerSaveMonitor', () => {
  it('acquires once when scheduled turns are pending and releases once when cleared', async () => {
    let pending = true
    const powerSaveController = {
      acquire: vi.fn(() => true),
      release: vi.fn(),
      isActive: vi.fn(() => pending),
      reset: vi.fn()
    }
    const monitor = new ScheduledSendPowerSaveMonitor({
      powerSaveController,
      hasPendingScheduledTurns: async () => pending
    })

    await monitor.refresh()
    await monitor.refresh()
    expect(powerSaveController.acquire).toHaveBeenCalledTimes(1)
    expect(powerSaveController.release).not.toHaveBeenCalled()

    pending = false
    await monitor.refresh()
    await monitor.refresh()
    expect(powerSaveController.release).toHaveBeenCalledTimes(1)

    pending = true
    await monitor.refresh()
    expect(powerSaveController.acquire).toHaveBeenCalledTimes(2)
    monitor.stop()
    expect(powerSaveController.release).toHaveBeenCalledTimes(2)
  })
})
