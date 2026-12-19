import { describe, expect, it, vi } from 'vitest'
import {
  DesktopRuntimeIdleController,
  MIN_DESKTOP_RUNTIME_IDLE_STOP_MS,
  resolveDesktopRuntimeIdleStopMs
} from './desktop-runtime-idle-controller'

function createHarness(overrides: Partial<{
  idleStopMs: number
  startupReady: boolean
  stoppingForQuit: boolean
  pendingOp: boolean
  childRunning: boolean
  activeWindow: boolean
  autoStart: boolean
  pendingBackgroundWork: boolean
  stopIdleRuntime: (settings: { id: string }, stillIdle: () => boolean) => Promise<void>
  ensureRuntime: (settings: { id: string }) => Promise<void>
}> = {}) {
  let now = 1_000
  const state = {
    startupReady: overrides.startupReady ?? true,
    stoppingForQuit: overrides.stoppingForQuit ?? false,
    pendingOp: overrides.pendingOp ?? false,
    childRunning: overrides.childRunning ?? true,
    activeWindow: overrides.activeWindow ?? false,
    autoStart: overrides.autoStart ?? true,
    pendingBackgroundWork: overrides.pendingBackgroundWork ?? false
  }
  const setManagedRuntimeExpected = vi.fn()
  const onBeforeIdleStop = vi.fn()
  const stopIdleRuntime = vi.fn(overrides.stopIdleRuntime ?? (async () => {
    state.childRunning = false
  }))
  const ensureRuntime = vi.fn(overrides.ensureRuntime ?? (async () => {
    state.childRunning = true
  }))
  const onWarn = vi.fn()
  const controller = new DesktopRuntimeIdleController<{ id: string }>({
    idleStopMs: overrides.idleStopMs ?? 60_000,
    pollIntervalMs: 5_000,
    now: () => now,
    isStartupReady: () => state.startupReady,
    isStoppingForQuit: () => state.stoppingForQuit,
    hasPendingLifecycleOperation: () => state.pendingOp,
    hasPendingBackgroundWork: () => state.pendingBackgroundWork,
    isChildRunning: () => state.childRunning,
    hasActiveWindow: () => state.activeWindow,
    canAutoStart: () => state.autoStart,
    loadSettings: async () => ({ id: 'current' }),
    setManagedRuntimeExpected,
    onBeforeIdleStop,
    stopIdleRuntime,
    ensureRuntime,
    onWarn
  })
  return {
    state,
    controller,
    advance: (ms: number) => { now += ms },
    setManagedRuntimeExpected,
    onBeforeIdleStop,
    stopIdleRuntime,
    ensureRuntime,
    onWarn
  }
}

describe('resolveDesktopRuntimeIdleStopMs', () => {
  it('defaults to disabled and clamps positive durations to the minimum floor', () => {
    expect(resolveDesktopRuntimeIdleStopMs({})).toBe(0)
    expect(resolveDesktopRuntimeIdleStopMs({ KUN_RUNTIME_IDLE_STOP_MS: '' })).toBe(0)
    expect(resolveDesktopRuntimeIdleStopMs({ KUN_RUNTIME_IDLE_STOP_MS: '0' })).toBe(0)
    expect(resolveDesktopRuntimeIdleStopMs({ KUN_RUNTIME_IDLE_STOP_MS: '-100' })).toBe(0)
    expect(resolveDesktopRuntimeIdleStopMs({ KUN_RUNTIME_IDLE_STOP_MS: 'abc' })).toBe(0)
    expect(resolveDesktopRuntimeIdleStopMs({ KUN_RUNTIME_IDLE_STOP_MS: '2500' })).toBe(MIN_DESKTOP_RUNTIME_IDLE_STOP_MS)
    expect(resolveDesktopRuntimeIdleStopMs({ KUN_RUNTIME_IDLE_STOP_MS: '180000' })).toBe(180_000)
  })
})

describe('DesktopRuntimeIdleController', () => {
  it('waits a full idle window after the last visible window hides before hibernating', async () => {
    const h = createHarness({ activeWindow: true })
    h.advance(120_000)
    expect(await h.controller.evaluateOnce()).toBe('skipped')
    expect(h.stopIdleRuntime).not.toHaveBeenCalled()

    h.state.activeWindow = false
    h.advance(59_999)
    expect(await h.controller.evaluateOnce()).toBe('skipped')

    h.advance(1)
    expect(await h.controller.evaluateOnce()).toBe('hibernated')
    expect(h.controller.isHibernated()).toBe(true)
    expect(h.setManagedRuntimeExpected).toHaveBeenCalledWith(false)
    expect(h.onBeforeIdleStop).toHaveBeenCalledOnce()
    expect(h.stopIdleRuntime).toHaveBeenCalledOnce()
  })

  it('keeps a running runtime up when it cannot be auto-started', async () => {
    const h = createHarness({ autoStart: false })
    h.advance(60_000)
    expect(await h.controller.evaluateOnce()).toBe('skipped')
    expect(h.stopIdleRuntime).not.toHaveBeenCalled()
    expect(h.setManagedRuntimeExpected).not.toHaveBeenCalled()
  })

  it('restores watchdog expectation when idle stop is deferred by active turns', async () => {
    const h = createHarness({
      stopIdleRuntime: async () => {
        throw Object.assign(new Error('busy'), { code: 'runtime_busy' })
      }
    })
    h.advance(60_000)
    expect(await h.controller.evaluateOnce()).toBe('deferred')
    expect(h.controller.isHibernated()).toBe(false)
    expect(h.setManagedRuntimeExpected.mock.calls).toEqual([[false], [true]])
  })

  it('deduplicates wakes and retries after a failed wake attempt', async () => {
    let failOnce = true
    let releaseWake!: () => void
    const h = createHarness({
      ensureRuntime: async () => {
        if (failOnce) {
          failOnce = false
          h.controller.markAwake()
          throw new Error('temporary wake error')
        }
        await new Promise<void>((resolve) => { releaseWake = resolve })
        h.state.childRunning = true
      }
    })
    h.advance(60_000)
    expect(await h.controller.evaluateOnce()).toBe('hibernated')

    await h.controller.wakeIfHibernated('app-activate')
    expect(h.controller.isHibernated()).toBe(true)
    expect(h.onWarn).toHaveBeenCalledOnce()

    const first = h.controller.wakeIfHibernated('window-focus')
    const second = h.controller.wakeIfHibernated('app-activate')
    expect(second).toBe(first)
    await vi.waitFor(() => expect(h.ensureRuntime).toHaveBeenCalledTimes(2))
    releaseWake()
    await Promise.all([first, second])
    expect(h.controller.isHibernated()).toBe(false)
  })

  it('immediately wakes back up when activity occurs mid-stop', async () => {
    let triggerActivity!: () => void
    let finishStop!: () => void
    const h = createHarness({
      stopIdleRuntime: async (_settings, stillIdle) => {
        expect(stillIdle()).toBe(true)
        triggerActivity()
        expect(stillIdle()).toBe(false)
        await new Promise<void>((resolve) => { finishStop = resolve })
        h.state.childRunning = false
      }
    })
    triggerActivity = () => h.controller.noteActivity()
    h.advance(60_000)
    const pending = h.controller.evaluateOnce()
    await vi.waitFor(() => expect(finishStop).toBeTypeOf('function'))
    finishStop()
    expect(await pending).toBe('hibernated')
    await vi.waitFor(() => expect(h.ensureRuntime).toHaveBeenCalledOnce())
    expect(h.controller.isHibernated()).toBe(false)
  })

  it('skips hibernation while background work such as scheduled sends is pending', async () => {
    const h = createHarness({ pendingBackgroundWork: true })
    h.advance(120_000)
    expect(await h.controller.evaluateOnce()).toBe('skipped')
    expect(h.stopIdleRuntime).not.toHaveBeenCalled()
    expect(h.controller.isHibernated()).toBe(false)

    h.state.pendingBackgroundWork = false
    h.advance(60_000)
    expect(await h.controller.evaluateOnce()).toBe('hibernated')
    expect(h.stopIdleRuntime).toHaveBeenCalledOnce()
  })
})
