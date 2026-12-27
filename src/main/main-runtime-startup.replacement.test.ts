import { recoverStartupManager } from './runtime/kun-startup-manager-recovery'
import { ManagedRuntimeOperationCoordinator } from './runtime/managed-runtime-operation-coordinator'
import { ManagerRecoveryBudget } from './kun-runtime-supervisor'
import { desktopProcessStack } from './runtime/desktop-process-stack'
import { ServiceManagerUnavailableError } from '../../kun/src/manager/manager-resolution-error.js'
import { AppSessionConflictError } from '../../kun/src/manager/app-session-reservation.js'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import {
  defaultKunRuntimeSettings,
  normalizeAppSettings,
  type AppSettingsV1
} from '../shared/app-settings'

const harness = vi.hoisted(() => {
  let latest: unknown
  let childRunning = false
  const child = { pid: 123 }
  const probeOnce = vi.fn(async () => ({ healthy: false }))
  const stopAndWait = vi.fn(async () => undefined)
  const stopSharedAndWait = vi.fn(async () => undefined)
  const stopSharedForReplacementAndWait = vi.fn(async () => undefined)
  const ensureRunning = vi.fn(async () => undefined)
  const ensureReplacementRunning = vi.fn(async () => undefined)
  const resolveConnection = vi.fn(async () => false)
  const resolveAvailablePort = vi.fn<(port: number) => Promise<{
    port: number
    changed: boolean
    message?: string
  }>>(async (port) => ({ port, changed: false }))
  const updateIf = vi.fn(async (
    predicate: (current: AppSettingsV1) => boolean,
    mutation: (current: AppSettingsV1) => AppSettingsV1
  ) => {
    const current = (latest ?? settings()) as AppSettingsV1
    const applied = predicate(current)
    const next = applied ? mutation(current) : current
    latest = next
    return { settings: next, applied }
  })
  const probeBundledBuildReplacement = vi.fn<() => Promise<
    | { state: 'matched'; ownership: 'none' | 'current' }
    | { state: 'mismatched' }
    | { state: 'foreign-owned'; ownerKind: 'gui' | 'tui'; buildMatches: boolean }
    | { state: 'unknown'; error: Error }
  >>(async () => ({ state: 'matched', ownership: 'none' }))
  const waitForHealthy = vi.fn(async () => true)
  const probeRuntimeApi = vi.fn(async () => ({ ok: true as const }))
  const noteRuntimeHealthy = vi.fn()
  const waitForKunStartupSettled = vi.fn(async () => undefined)
  const waitForRuntimeTurnsIdle = vi.fn<() => Promise<'idle' | 'timeout' | 'unavailable'>>(
    async () => 'idle'
  )
  const clearHistoricalKunServeProcesses = vi.fn(async (): Promise<{
    matchedPids: number[]
    terminatedPids: number[]
    alreadyExitedPids: number[]
    failedPids: number[]
  }> => ({
    matchedPids: [],
    terminatedPids: [],
    alreadyExitedPids: [],
    failedPids: []
  }))
  const drainKunOwnersForHandoff = vi.fn(async () => undefined)
  const activeServiceManager = {
    discovery: {
      dataDir: '/tmp/kun-data',
      settingsPath: '/tmp/kun-settings.json'
    }
  }
  const mainState = {
    activeServiceManager: activeServiceManager as typeof activeServiceManager | null,
    assertCanonicalRuntimeMigrationReady: vi.fn(),
    startupState: { isReady: () => true },
    managerRecoveryPending: false,
    pauseDesktopServicesForManagerRecovery: vi.fn(async () => undefined),
    resumeDesktopServicesForManagerRecovery: vi.fn(async () => undefined),
    settledRuntimeSettings: null as AppSettingsV1 | null,
    store: { updateIf, load: async () => latest ?? settings() }
  }
  const runtimeSupervisor = {
    isHostLivenessPaused: vi.fn(() => false),
    latestOr: <Settings>(fallback: Settings): Settings => (latest ?? fallback) as Settings,
    noteLatest: vi.fn((settings: unknown) => { latest = settings }),
    managerRecoveryBudget: null as ManagerRecoveryBudget | null,
    publish: vi.fn(),
    setManagedRuntimeExpected: vi.fn(),
    restart: vi.fn(async (operation: () => Promise<void>) => operation()),
    replace: vi.fn(async (operation: () => Promise<void>) => operation()),
    waitForIdle: vi.fn(async () => undefined),
    ensure: vi.fn(async (_fingerprint: string, operation: () => Promise<unknown>) => operation()),
    // These scenarios exercise every ensure; a pending lane bypasses the
    // short verified-health window.
    hasPendingOperation: vi.fn(() => true),
    lifecycleGeneration: vi.fn(() => 0)
  }

  const retireVerifiablyIdleLegacyManager = vi.fn(async () => 'retired' as const)
  const retireOrphanedAppSessionManager = vi.fn(async () => undefined)

  return {
    clearHistoricalKunServeProcesses,
    drainKunOwnersForHandoff,
    childRunning: () => childRunning,
    currentChild: () => childRunning ? child : null,
    probeOnce,
    ensureReplacementRunning,
    ensureRunning,
    resolveAvailablePort,
    resolveConnection,
    mainState,
    activeServiceManager,
    noteRuntimeHealthy,
    probeRuntimeApi,
    probeBundledBuildReplacement,
    runtimeSupervisor,
    setLatest: (settings: unknown): void => { latest = settings },
    setChildRunning: (running: boolean): void => { childRunning = running },
    stopAndWait,
    stopSharedAndWait,
    stopSharedForReplacementAndWait,
    updateIf,
    waitForHealthy,
    waitForKunStartupSettled,
    waitForRuntimeTurnsIdle,
    retireVerifiablyIdleLegacyManager,
    retireOrphanedAppSessionManager
  }
})

vi.mock('./runtime/kun-adapter', () => ({
  kunRuntimeAdapter: {
    ensureRunning: harness.ensureRunning,
    ensureReplacementRunning: harness.ensureReplacementRunning,
    isChildRunning: harness.childRunning,
    probeBundledBuildReplacement: harness.probeBundledBuildReplacement,
    resolveAvailablePort: harness.resolveAvailablePort,
    resolveConnection: harness.resolveConnection,
    stopAndWait: harness.stopAndWait,
    stopSharedAndWait: harness.stopSharedAndWait,
    stopSharedForReplacementAndWait: harness.stopSharedForReplacementAndWait
  }
}))
vi.mock('./runtime/kun-startup-manager-recovery', () => ({
  recoverStartupManager: vi.fn(async () => harness.activeServiceManager),
  rememberedManagerStartupProfile: () => ({
    controlDir: '/tmp/kun-control',
    dataDir: '/tmp/kun-data',
    settingsPath: '/tmp/kun-settings.json'
  })
}))
vi.mock('./runtime/desktop-process-stack', () => ({
  desktopProcessStack: {
    assertCanStart: vi.fn(),
    isStopping: vi.fn(() => false),
    recoverManager: vi.fn(async () => undefined),
    stopManager: vi.fn(async () => undefined)
  }
}))
vi.mock('./kun-process', () => ({
  configureKunManagerDataPlaneForCurrentProcess: (manager: unknown) => manager,
  currentKunChild: harness.currentChild,
  waitForKunStartupSettled: harness.waitForKunStartupSettled
}))
vi.mock('./runtime/kun-serve-process-cleanup', () => ({
  clearHistoricalKunServeProcesses: harness.clearHistoricalKunServeProcesses
}))
vi.mock('./runtime/kun-installed-build-handoff', () => ({
  drainKunOwnersForHandoff: harness.drainKunOwnersForHandoff
}))
vi.mock('./runtime/kun-handoff-logging', () => ({
  logKunHandoffEvent: vi.fn()
}))
vi.mock('../../kun/src/manager/legacy-manager-retire.js', () => ({
  retireVerifiablyIdleLegacyManager: harness.retireVerifiablyIdleLegacyManager
}))
vi.mock('../../kun/src/manager/app-session-recovery.js', () => ({
  retireOrphanedAppSessionManager: harness.retireOrphanedAppSessionManager
}))
vi.mock('../../kun/src/manager/manager-discovery.js', () => ({
  defaultKunControlDir: () => '/tmp/kun-control'
}))
vi.mock('./runtime/managed-runtime-idle', () => ({
  waitForRuntimeTurnsIdle: harness.waitForRuntimeTurnsIdle
}))
vi.mock('./managed-runtime-startup-policy', () => ({
  managedKunHostCanAutoStart: (settings: AppSettingsV1) => settings.agents.kun.autoStart
}))
vi.mock('./logger', () => ({ logWarn: vi.fn() }))
vi.mock('./main-app-context', () => ({
  mainState: harness.mainState,
  runtimeJsonError: (code: string, message: string) => Object.assign(new Error(message), { code })
}))
vi.mock('./main-runtime-health', () => ({
  kunRuntimeHealthMonitor: { waitForHealthy: harness.waitForHealthy, probeOnce: harness.probeOnce },
  noteRuntimeHealthy: harness.noteRuntimeHealthy,
  probeRuntimeApi: harness.probeRuntimeApi,
  RUNTIME_HUNG_CONFIRM_MS: 10_000,
  runtimeFingerprint: () => 'runtime',
  runtimeSupervisor: harness.runtimeSupervisor
}))

import {
  ensureRuntime,
  ensureKunRuntime,
  ensureManagedKunRuntimeToken,
  ensureKunServeFreshOnStartup,
  isServiceManagerDataMutexFailure,
  prepareGuiRuntimeForStartupRetry,
  recoverDesktopManagerAfterExit,
  reconcileBundledRuntimeAfterInstall,
  replaceKunServe,
  resolveManagedKunLaunchSettings,
  restartGuiRuntime,
  restartRuntime,
  restartAllKunServeProcesses
} from './main-runtime-startup'

function settings(): AppSettingsV1 {
  const base = normalizeAppSettings({} as AppSettingsV1)
  return {
    ...base,
    agents: {
      kun: {
        ...defaultKunRuntimeSettings(),
        autoStart: true,
        runtimeToken: 'existing-runtime-token'
      }
    }
  }
}

beforeEach(() => {
  harness.retireVerifiablyIdleLegacyManager.mockReset().mockResolvedValue('retired')
  harness.retireOrphanedAppSessionManager.mockReset().mockResolvedValue(undefined)
  vi.mocked(desktopProcessStack.stopManager).mockReset()
  vi.mocked(desktopProcessStack.stopManager).mockResolvedValue(undefined)
  harness.setLatest(undefined)
  harness.setChildRunning(false)
  harness.stopAndWait.mockClear()
  harness.stopSharedAndWait.mockClear()
  harness.stopSharedForReplacementAndWait.mockClear()
  harness.ensureRunning.mockClear()
  harness.ensureReplacementRunning.mockClear()
  harness.resolveAvailablePort.mockReset()
  harness.resolveAvailablePort.mockImplementation(async (port: number) => ({ port, changed: false }))
  harness.updateIf.mockClear()
  harness.drainKunOwnersForHandoff.mockReset()
  harness.drainKunOwnersForHandoff.mockResolvedValue(undefined)
  harness.mainState.activeServiceManager = harness.activeServiceManager
  harness.mainState.settledRuntimeSettings = null
  harness.mainState.managerRecoveryPending = false
  harness.mainState.pauseDesktopServicesForManagerRecovery.mockClear()
  harness.mainState.resumeDesktopServicesForManagerRecovery.mockClear()
  vi.mocked(desktopProcessStack.recoverManager).mockReset().mockResolvedValue(undefined)
  vi.mocked(desktopProcessStack.isStopping).mockReturnValue(false)
  harness.resolveConnection.mockReset()
  harness.resolveConnection.mockResolvedValue(false)
  harness.probeBundledBuildReplacement.mockReset()
  harness.probeBundledBuildReplacement.mockResolvedValue({ state: 'matched', ownership: 'none' })
  harness.waitForHealthy.mockReset().mockResolvedValue(true)
  harness.probeOnce.mockReset().mockResolvedValue({ healthy: false })
  harness.runtimeSupervisor.isHostLivenessPaused.mockReset().mockReturnValue(false)
  harness.probeRuntimeApi.mockClear()
  harness.noteRuntimeHealthy.mockClear()
  harness.waitForKunStartupSettled.mockClear()
  harness.waitForRuntimeTurnsIdle.mockReset()
  harness.waitForRuntimeTurnsIdle.mockResolvedValue('idle')
  harness.clearHistoricalKunServeProcesses.mockReset()
  harness.clearHistoricalKunServeProcesses.mockResolvedValue({
    matchedPids: [],
    terminatedPids: [],
    alreadyExitedPids: [],
    failedPids: []
  })
  harness.mainState.assertCanonicalRuntimeMigrationReady.mockClear()
  harness.runtimeSupervisor.noteLatest.mockClear()
  harness.runtimeSupervisor.restart.mockClear()
  harness.runtimeSupervisor.replace.mockClear()
  harness.runtimeSupervisor.waitForIdle.mockClear()
  harness.runtimeSupervisor.ensure.mockClear()
  harness.runtimeSupervisor.ensure.mockImplementation(async (_fingerprint: string, operation: () => Promise<unknown>) => operation())
  harness.runtimeSupervisor.managerRecoveryBudget = new ManagerRecoveryBudget()
  harness.runtimeSupervisor.publish.mockClear()
  harness.runtimeSupervisor.setManagedRuntimeExpected.mockClear()
})

describe('GUI Runtime startup preparation', () => {
  it('atomically generates and persists a missing runtime token', async () => {
    const current = settings()
    current.agents.kun.runtimeToken = ''
    harness.setLatest(current)

    const result = await ensureManagedKunRuntimeToken(current, 'test')

    expect(result.generated).toBe(true)
    expect(result.settings.agents.kun.runtimeToken).toMatch(/^[A-Za-z0-9_-]{43}$/)
    expect(harness.updateIf).toHaveBeenCalledOnce()
  })

  it('persists an available fallback port before launch', async () => {
    const current = settings()
    harness.setLatest(current)
    harness.resolveAvailablePort.mockResolvedValueOnce({
      port: current.agents.kun.port + 1,
      changed: true,
      message: `port ${current.agents.kun.port} is in use`
    })

    const result = await resolveManagedKunLaunchSettings(current, 'test')

    expect(result.agents.kun.port).toBe(current.agents.kun.port + 1)
    expect(harness.updateIf).toHaveBeenCalledOnce()
  })

  it('reselects a port only once after a bind race', async () => {
    const current = settings()
    harness.setLatest(current)
    harness.ensureRunning
      .mockRejectedValueOnce(Object.assign(new Error('address already in use'), { code: 'EADDRINUSE' }))
      .mockResolvedValueOnce(undefined)
    harness.resolveAvailablePort
      .mockResolvedValueOnce({ port: current.agents.kun.port, changed: false })
      .mockResolvedValueOnce({ port: current.agents.kun.port + 1, changed: true })

    const result = await ensureKunRuntime(current)

    expect(harness.ensureRunning).toHaveBeenCalledTimes(2)
    expect(result.agents.kun.port).toBe(current.agents.kun.port + 1)
  })

  it('leaves the watchdog armed after an ownership conflict without stopping or replacing the owner', async () => {
    const current = settings()
    harness.setLatest(current)
    const conflict = Object.assign(new Error('Kun Runtime is already owned by tui'), {
      code: 'client_runtime_owner_busy'
    })
    harness.ensureRunning.mockRejectedValueOnce(conflict)

    await expect(ensureKunRuntime(current)).rejects.toBe(conflict)

    expect(harness.ensureRunning).toHaveBeenCalledOnce()
    expect(harness.runtimeSupervisor.setManagedRuntimeExpected).not.toHaveBeenCalledWith(false)
    expect(harness.updateIf).not.toHaveBeenCalled()
    expect(harness.stopAndWait).not.toHaveBeenCalled()
    await expect(ensureKunRuntime(current)).resolves.toBe(current)
  })

  it('does not queue a draining background task behind the Manager recovery waiting for it', async () => {
    const current = settings()
    harness.mainState.settledRuntimeSettings = current
    const lane = new ManagedRuntimeOperationCoordinator<unknown>()
    harness.runtimeSupervisor.replace.mockImplementationOnce((operation) => lane.replace(operation, 'manager-recovery'))
    harness.runtimeSupervisor.ensure.mockImplementation((key, operation) => lane.ensure(key, operation))
    harness.mainState.pauseDesktopServicesForManagerRecovery.mockImplementationOnce(async () => {
      await expect(ensureRuntime(current)).rejects.toMatchObject({ code: 'runtime_offline' })
    })
    vi.mocked(desktopProcessStack.recoverManager).mockResolvedValueOnce(harness.activeServiceManager as never)
    await recoverDesktopManagerAfterExit()
    expect(harness.runtimeSupervisor.ensure).not.toHaveBeenCalled()
    await expect(ensureRuntime(current)).resolves.toBe(current)
    expect(harness.runtimeSupervisor.ensure).toHaveBeenCalledOnce()
  })

  it('rebinds desktop services when a later ensure repairs an initially failed Manager replacement', async () => {
    const current = settings()
    harness.mainState.settledRuntimeSettings = current
    vi.mocked(desktopProcessStack.recoverManager).mockRejectedValueOnce(new Error('ENOMEM'))
    await expect(recoverDesktopManagerAfterExit()).rejects.toThrow('ENOMEM')
    expect(harness.mainState.managerRecoveryPending).toBe(true)
    expect(harness.runtimeSupervisor.setManagedRuntimeExpected).toHaveBeenLastCalledWith(true)
    expect(harness.mainState.pauseDesktopServicesForManagerRecovery).toHaveBeenCalledOnce()
    expect(harness.mainState.resumeDesktopServicesForManagerRecovery).not.toHaveBeenCalled()
    vi.mocked(desktopProcessStack.recoverManager).mockResolvedValueOnce(harness.activeServiceManager as never)
    await expect(ensureRuntime(current)).resolves.toBe(current)
    expect(harness.mainState.managerRecoveryPending).toBe(false)
    expect(harness.mainState.resumeDesktopServicesForManagerRecovery).toHaveBeenCalledOnce()
  })

  it.each([false, true])('retries the data service without enabling Runtime auto-start (quit: %s)', async (quit) => {
    vi.useFakeTimers()
    try {
      const current = settings()
      current.agents.kun.autoStart = false
      harness.mainState.settledRuntimeSettings = current
      vi.mocked(desktopProcessStack.recoverManager).mockRejectedValueOnce(new Error('ENOMEM'))
        .mockResolvedValueOnce(harness.activeServiceManager as never)
      await expect(recoverDesktopManagerAfterExit()).rejects.toThrow('ENOMEM')
      vi.mocked(desktopProcessStack.isStopping).mockReturnValue(quit)
      await vi.advanceTimersByTimeAsync(90_000)
      expect(desktopProcessStack.recoverManager).toHaveBeenCalledTimes(quit ? 1 : 2)
      expect(harness.mainState.managerRecoveryPending).toBe(quit)
      expect(harness.mainState.resumeDesktopServicesForManagerRecovery).toHaveBeenCalledTimes(quit ? 0 : 1)
      expect(harness.ensureRunning).not.toHaveBeenCalled()
      expect(harness.runtimeSupervisor.setManagedRuntimeExpected).not.toHaveBeenCalledWith(true)
    } finally { vi.useRealTimers() }
  })

  it('bounds settings-only Manager retries across timer windows and leaves no retry scheduled', async () => {
    vi.useFakeTimers()
    try {
      const current = settings()
      current.agents.kun.autoStart = false
      harness.mainState.settledRuntimeSettings = current
      vi.mocked(desktopProcessStack.recoverManager).mockRejectedValue(new Error('ENOMEM'))
      await expect(recoverDesktopManagerAfterExit()).rejects.toThrow('ENOMEM')
      for (const [count, delay] of [[1, 30_000], [2, 60_000]] as const) {
        await vi.advanceTimersByTimeAsync(delay - 1)
        expect(desktopProcessStack.recoverManager).toHaveBeenCalledTimes(count)
        await vi.advanceTimersByTimeAsync(1)
        expect(desktopProcessStack.recoverManager).toHaveBeenCalledTimes(count + 1)
      }
      await vi.advanceTimersByTimeAsync(600_000)
      expect(desktopProcessStack.recoverManager).toHaveBeenCalledTimes(3)
      expect(vi.getTimerCount()).toBe(0)
      expect(harness.mainState.managerRecoveryPending).toBe(true)
      expect(harness.runtimeSupervisor.publish).toHaveBeenLastCalledWith(expect.objectContaining({
        state: 'failed', source: 'manager-recovery', attempt: 3, maxAttempts: 3,
        message: expect.stringMatching(/paused.*retry/i)
      }))
      expect(harness.runtimeSupervisor.setManagedRuntimeExpected).not.toHaveBeenCalledWith(true)
      expect(harness.ensureRunning).not.toHaveBeenCalled()
    } finally { vi.useRealTimers() }
  })

  it('counts rapid exits of rebound Managers but replenishes after stable service', async () => {
    vi.useFakeTimers()
    try {
      const current = settings()
      current.agents.kun.autoStart = false
      harness.mainState.settledRuntimeSettings = current
      vi.mocked(desktopProcessStack.recoverManager).mockResolvedValue(harness.activeServiceManager as never)
      await recoverDesktopManagerAfterExit()
      await vi.advanceTimersByTimeAsync(61_000)
      await recoverDesktopManagerAfterExit()
      expect(desktopProcessStack.recoverManager).toHaveBeenCalledTimes(2)
      for (const [count, delay] of [[2, 1_000], [3, 3_000]] as const) {
        await recoverDesktopManagerAfterExit()
        await recoverDesktopManagerAfterExit()
        await expect(ensureRuntime(current)).rejects.toThrow(/recovering/)
        await expect(ensureKunRuntime(current)).rejects.toThrow(/recovering/)
        expect(vi.getTimerCount()).toBe(1)
        await vi.advanceTimersByTimeAsync(delay - 1)
        expect(desktopProcessStack.recoverManager).toHaveBeenCalledTimes(count)
        await vi.advanceTimersByTimeAsync(1)
        expect(desktopProcessStack.recoverManager).toHaveBeenCalledTimes(count + 1)
      }
      await recoverDesktopManagerAfterExit()
      expect(desktopProcessStack.recoverManager).toHaveBeenCalledTimes(4)
      expect(harness.mainState.managerRecoveryPending).toBe(true)
      expect(harness.runtimeSupervisor.publish).toHaveBeenLastCalledWith(expect.objectContaining({
        state: 'failed', source: 'manager-recovery', attempt: 3, maxAttempts: 3
      }))
      expect(vi.getTimerCount()).toBe(0)
    } finally { vi.useRealTimers() }
  })

  it.each(['stop', 'restart', 'relaunch'])('supersedes a pending Manager backoff on %s', async (action) => {
    vi.useFakeTimers()
    try {
      const current = settings()
      harness.mainState.settledRuntimeSettings = current
      vi.mocked(desktopProcessStack.recoverManager).mockResolvedValue(harness.activeServiceManager as never)
      await recoverDesktopManagerAfterExit()
      await recoverDesktopManagerAfterExit()
      expect(vi.getTimerCount()).toBe(1)
      expect(desktopProcessStack.recoverManager).toHaveBeenCalledOnce()
      if (action === 'stop') vi.mocked(desktopProcessStack.isStopping).mockReturnValue(true)
      if (action === 'restart') await restartRuntime(current)
      if (action === 'relaunch') await prepareGuiRuntimeForStartupRetry()
      if (action !== 'stop') expect(vi.getTimerCount()).toBe(0)
      await vi.advanceTimersByTimeAsync(90_000)
      expect(desktopProcessStack.recoverManager).toHaveBeenCalledTimes(action === 'restart' ? 2 : 1)
      expect(harness.mainState.managerRecoveryPending).toBe(action !== 'restart')
      expect(vi.getTimerCount()).toBe(0)
    } finally { vi.useRealTimers() }
  })

  it('does not mistake a retry timer for a new exit during a slow manual rebind', async () => {
    vi.useFakeTimers()
    try {
      const current = settings()
      harness.mainState.settledRuntimeSettings = current
      const lane = new ManagedRuntimeOperationCoordinator<unknown>()
      vi.mocked(desktopProcessStack.recoverManager).mockResolvedValue(harness.activeServiceManager as never)
      await recoverDesktopManagerAfterExit()
      await recoverDesktopManagerAfterExit()
      harness.runtimeSupervisor.restart.mockImplementationOnce((operation) => lane.restart(operation))
      harness.runtimeSupervisor.replace.mockImplementationOnce((operation) => lane.replace(operation, 'manager-recovery'))
      harness.mainState.resumeDesktopServicesForManagerRecovery.mockImplementationOnce(async () => {
        await vi.advanceTimersByTimeAsync(2_000)
      })
      await restartRuntime(current)
      await lane.waitForIdle()
      expect(desktopProcessStack.recoverManager).toHaveBeenCalledTimes(2)
      expect(harness.mainState.managerRecoveryPending).toBe(false)
      expect(vi.getTimerCount()).toBe(0)
    } finally { vi.useRealTimers() }
  })

  it('does not lose a replacement exit while the final watchdog retry is rebinding services', async () => {
    const current = settings()
    harness.mainState.settledRuntimeSettings = current
    const lane = new ManagedRuntimeOperationCoordinator<unknown>()
    harness.runtimeSupervisor.ensure.mockImplementation((key, operation) => lane.ensure(key, operation))
    vi.mocked(desktopProcessStack.recoverManager).mockRejectedValueOnce(new Error('ENOMEM'))
      .mockRejectedValueOnce(new Error('ENOMEM')).mockResolvedValue(harness.activeServiceManager as never)
    await expect(recoverDesktopManagerAfterExit()).rejects.toThrow('ENOMEM')
    await expect(ensureRuntime(current)).rejects.toThrow('ENOMEM')
    let replacementExit: Promise<void> | undefined
    harness.runtimeSupervisor.replace.mockImplementationOnce((operation) => lane.replace(operation, 'manager-recovery'))
    harness.mainState.resumeDesktopServicesForManagerRecovery.mockImplementationOnce(async () => {
      replacementExit = recoverDesktopManagerAfterExit()
    })
    await expect(ensureRuntime(current)).rejects.toThrow(/superseded/)
    await replacementExit
    expect(harness.ensureRunning).not.toHaveBeenCalled()
    expect(desktopProcessStack.recoverManager).toHaveBeenCalledTimes(3)
    expect(harness.mainState.managerRecoveryPending).toBe(true)
    expect(harness.runtimeSupervisor.publish).toHaveBeenCalledTimes(1)
    expect(harness.runtimeSupervisor.setManagedRuntimeExpected).toHaveBeenLastCalledWith(false)
  })

  it('shares the Manager limit with watchdog ensures and allows a later explicit repair', async () => {
    const current = settings()
    harness.mainState.settledRuntimeSettings = current
    vi.mocked(desktopProcessStack.recoverManager).mockRejectedValue(new Error('ENOMEM'))
    await expect(recoverDesktopManagerAfterExit()).rejects.toThrow('ENOMEM')
    await expect(ensureRuntime(current)).rejects.toThrow('ENOMEM')
    await expect(ensureRuntime(current)).rejects.toThrow('ENOMEM')
    expect(harness.runtimeSupervisor.setManagedRuntimeExpected).toHaveBeenLastCalledWith(false)
    expect(harness.runtimeSupervisor.publish).toHaveBeenLastCalledWith(expect.objectContaining({
      state: 'failed', source: 'manager-recovery', attempt: 3, maxAttempts: 3
    }))
    await expect(ensureRuntime(current)).rejects.toThrow(/paused/)
    await expect(ensureKunRuntime(current)).rejects.toThrow(/paused/)
    expect(desktopProcessStack.recoverManager).toHaveBeenCalledTimes(3)
    expect(harness.runtimeSupervisor.setManagedRuntimeExpected).toHaveBeenLastCalledWith(false)
    vi.mocked(desktopProcessStack.recoverManager).mockResolvedValue(harness.activeServiceManager as never)
    harness.setChildRunning(true)
    harness.waitForRuntimeTurnsIdle.mockResolvedValueOnce('unavailable')
    await expect(restartRuntime(current)).rejects.toMatchObject({ code: 'runtime_activity_unavailable' })
    expect(harness.stopSharedAndWait).not.toHaveBeenCalled()
    expect(desktopProcessStack.recoverManager).toHaveBeenCalledTimes(3)
    harness.setChildRunning(false)
    await restartRuntime(current)
    expect(desktopProcessStack.recoverManager).toHaveBeenCalledTimes(4)
    expect(harness.noteRuntimeHealthy).toHaveBeenCalledWith('restart', current)
    expect(harness.mainState.managerRecoveryPending).toBe(false)
    expect(harness.mainState.resumeDesktopServicesForManagerRecovery).toHaveBeenCalledOnce()
  })

  it('fences the watchdog and stops the owned stack before Retry relaunch', async () => {
    await prepareGuiRuntimeForStartupRetry()

    expect(harness.runtimeSupervisor.setManagedRuntimeExpected).toHaveBeenCalledWith(false)
    expect(harness.stopAndWait).toHaveBeenCalledOnce()
    expect(desktopProcessStack.stopManager).toHaveBeenCalledOnce()
    expect(harness.drainKunOwnersForHandoff).not.toHaveBeenCalled()
    expect(harness.retireVerifiablyIdleLegacyManager).toHaveBeenCalledWith({
      controlDir: '/tmp/kun-control',
      dataDir: '/tmp/kun-data',
      settingsPath: '/tmp/kun-settings.json'
    })
  })

  it('recovers recorded orphan participants before probing the unresponsive Manager HTTP endpoint', async () => {
    const signal = new AbortController().signal
    await prepareGuiRuntimeForStartupRetry(new AppSessionConflictError('/tmp/kun-data'), signal)
    expect(harness.retireOrphanedAppSessionManager).toHaveBeenCalledWith({
      controlDir: '/tmp/kun-control', dataDir: '/tmp/kun-data', settingsPath: '/tmp/kun-settings.json', signal
    })
    expect(harness.retireOrphanedAppSessionManager.mock.invocationCallOrder[0])
      .toBeLessThan(harness.retireVerifiablyIdleLegacyManager.mock.invocationCallOrder[0]!)
  })

  it('preserves a live or unverifiable owner without attempting legacy retirement', async () => {
    harness.retireOrphanedAppSessionManager.mockRejectedValueOnce(new Error('application is still running'))
    await expect(prepareGuiRuntimeForStartupRetry(new AppSessionConflictError('/tmp/kun-data')))
      .rejects.toThrow('still running')
    expect(harness.retireVerifiablyIdleLegacyManager).not.toHaveBeenCalled()
  })

  it('stops retry preparation after cancellation without launching later cleanup', async () => {
    const controller = new AbortController()
    harness.stopAndWait.mockImplementationOnce(async () => { controller.abort(new Error('recovery timed out')) })
    await expect(prepareGuiRuntimeForStartupRetry(new AppSessionConflictError('/tmp/kun-data'), controller.signal))
      .rejects.toThrow('recovery timed out')
    expect(desktopProcessStack.stopManager).not.toHaveBeenCalled()
    expect(harness.retireOrphanedAppSessionManager).not.toHaveBeenCalled()
  })

  it('drains verifiably-stale owners before relaunch after an owner-busy conflict', async () => {
    const conflict = Object.assign(
      new Error('Kun Runtime is already owned by gui process 1380'),
      { code: 'client_runtime_owner_busy' }
    )

    await prepareGuiRuntimeForStartupRetry(conflict)

    expect(harness.stopAndWait).toHaveBeenCalledOnce()
    expect(desktopProcessStack.stopManager).toHaveBeenCalledOnce()
    expect(harness.drainKunOwnersForHandoff).toHaveBeenCalledWith(
      expect.objectContaining({
        reason: 'startup-retry',
        dataDirs: ['/tmp/kun-data'],
        settingsPath: '/tmp/kun-settings.json',
        controlDir: '/tmp/kun-control'
      })
    )
  })

  it('stops the owned Manager after a data-mutex HTTP 500 without launching a replacement before quit', async () => {
    await prepareGuiRuntimeForStartupRetry(new Error(
      'Kun Service Manager data mutex failed with HTTP 500: internal_error'
    ))

    expect(harness.stopAndWait).toHaveBeenCalledOnce()
    expect(desktopProcessStack.stopManager).toHaveBeenCalledOnce()
    expect(recoverStartupManager).not.toHaveBeenCalled()
    expect(harness.mainState.activeServiceManager).toBe(harness.activeServiceManager)
  })

  it('keeps the Manager binding when exact owned cleanup fails', async () => {
    vi.mocked(desktopProcessStack.stopManager).mockRejectedValueOnce(new Error('owned Manager did not exit'))

    await expect(prepareGuiRuntimeForStartupRetry(new Error(
      'Kun Service Manager data mutex failed with HTTP 500: internal_error'
    ))).rejects.toThrow(/owned Manager did not exit/)

    expect(harness.mainState.activeServiceManager).toBe(harness.activeServiceManager)
  })

  it('keeps Recheck on the recovery path when a leftover Manager is still busy', async () => {
    harness.retireVerifiablyIdleLegacyManager.mockRejectedValueOnce(
      new Error('Manager has an application owner or Runtime slots; close its clients before retiring it')
    )
    await expect(prepareGuiRuntimeForStartupRetry(new ServiceManagerUnavailableError('capability_incompatible', 18435)))
      .rejects.toThrow(/Runtime slots/)
    expect(desktopProcessStack.stopManager).toHaveBeenCalledOnce()
  })

  it('cleans a partial Manager startup before activeServiceManager is initialized', async () => {
    harness.mainState.activeServiceManager = null
    await prepareGuiRuntimeForStartupRetry(new ServiceManagerUnavailableError('transport_refused', 11288))
    expect(desktopProcessStack.stopManager).toHaveBeenCalledOnce()
    expect(recoverStartupManager).not.toHaveBeenCalled()
    expect(harness.mainState.activeServiceManager).toBeNull()
  })

  it('recognizes only the persistent Manager data-mutex failure', () => {
    expect(isServiceManagerDataMutexFailure(
      new Error('Kun Service Manager data mutex failed with HTTP 500: internal_error')
    )).toBe(true)
    expect(isServiceManagerDataMutexFailure(
      new Error('Kun Service Manager request failed with HTTP 500')
    )).toBe(false)
    expect(isServiceManagerDataMutexFailure(
      new Error('Kun Service Manager data mutex failed with HTTP 503')
    )).toBe(false)
  })

  it('does not stop a child when only a stale snapshot is missing its token', async () => {
    const current = settings()
    const stale = settings()
    stale.agents.kun.runtimeToken = ''
    harness.setLatest(current)
    harness.setChildRunning(true)
    harness.resolveConnection.mockResolvedValueOnce(true)
    await expect(ensureKunRuntime(stale)).resolves.toBe(current)
    expect(harness.stopSharedAndWait).not.toHaveBeenCalled()
    expect(harness.stopAndWait).not.toHaveBeenCalled()
  })

  it('uses the protected stop before rotating a missing token', async () => {
    const current = settings()
    current.agents.kun.runtimeToken = ''
    harness.setLatest(current)
    harness.setChildRunning(true)

    await ensureKunRuntime(current)

    expect(harness.stopAndWait).not.toHaveBeenCalled()
    expect(harness.stopSharedAndWait).toHaveBeenCalledWith(current)
    expect(harness.stopSharedForReplacementAndWait).not.toHaveBeenCalled()
  })
})

describe('explicit Kun serve replacement', () => {
  it('restarts only the GUI-owned child without scanning or replacing foreign serves', async () => {
    const current = settings()

    await expect(restartGuiRuntime(current)).resolves.toBeUndefined()

    expect(harness.runtimeSupervisor.replace).toHaveBeenCalledOnce()
    expect(harness.stopAndWait).toHaveBeenCalledOnce()
    expect(harness.ensureRunning).toHaveBeenCalledWith(current)
    expect(harness.stopSharedAndWait).not.toHaveBeenCalled()
    expect(harness.stopSharedForReplacementAndWait).not.toHaveBeenCalled()
    expect(harness.clearHistoricalKunServeProcesses).not.toHaveBeenCalled()
  })

  it('uses the verified replacement stop and launch path instead of ordinary restart', async () => {
    const current = settings()

    await expect(replaceKunServe(current)).resolves.toBeUndefined()

    expect(harness.runtimeSupervisor.replace).toHaveBeenCalledOnce()
    expect(harness.runtimeSupervisor.restart).not.toHaveBeenCalled()
    expect(harness.stopSharedForReplacementAndWait).toHaveBeenCalledWith(current)
    expect(harness.stopSharedAndWait).not.toHaveBeenCalled()
    expect(harness.ensureReplacementRunning).toHaveBeenCalledWith(current)
    expect(harness.ensureRunning).not.toHaveBeenCalled()
    expect(harness.waitForHealthy).toHaveBeenCalledWith(current, 20_000, undefined)
    expect(harness.probeRuntimeApi).toHaveBeenCalledWith(current)
    expect(harness.mainState.settledRuntimeSettings).toBe(current)
  })

  it('leaves an ownerless build mismatch for the exact client-owned election path', async () => {
    const current = settings()
    harness.probeBundledBuildReplacement.mockResolvedValue({ state: 'mismatched' })

    await expect(reconcileBundledRuntimeAfterInstall(current)).resolves.toBeUndefined()

    expect(harness.probeBundledBuildReplacement).toHaveBeenCalledWith(current)
    expect(harness.runtimeSupervisor.replace).not.toHaveBeenCalled()
    expect(harness.stopSharedForReplacementAndWait).not.toHaveBeenCalled()
    expect(harness.ensureReplacementRunning).not.toHaveBeenCalled()
    expect(harness.ensureRunning).not.toHaveBeenCalled()
  })

  it.each(['gui', 'tui'] as const)(
    'preserves a mismatched %s-owned Runtime and lets normal ensure report the owner conflict',
    async (ownerKind) => {
      const current = settings()
      const conflict = Object.assign(
        new Error(`Kun Runtime is already owned by ${ownerKind}`),
        { code: 'client_runtime_owner_busy' }
      )
      harness.probeBundledBuildReplacement.mockResolvedValue({
        state: 'foreign-owned',
        ownerKind,
        buildMatches: false
      })

      await expect(reconcileBundledRuntimeAfterInstall(current)).resolves.toBeUndefined()

      expect(harness.runtimeSupervisor.replace).not.toHaveBeenCalled()
      expect(harness.stopSharedForReplacementAndWait).not.toHaveBeenCalled()
      expect(harness.ensureReplacementRunning).not.toHaveBeenCalled()
      harness.ensureRunning.mockRejectedValueOnce(conflict)
      await expect(ensureKunServeFreshOnStartup(current)).rejects.toBe(conflict)
      expect(harness.ensureRunning).toHaveBeenCalledWith(current)
    }
  )

  it('fails closed when the bundled replacement probe is unknown', async () => {
    const current = settings()
    const probeError = new Error('manager status unavailable')
    harness.probeBundledBuildReplacement.mockResolvedValue({ state: 'unknown', error: probeError })

    await expect(reconcileBundledRuntimeAfterInstall(current)).rejects.toBe(probeError)

    expect(harness.runtimeSupervisor.replace).not.toHaveBeenCalled()
    expect(harness.stopSharedForReplacementAndWait).not.toHaveBeenCalled()
    expect(harness.ensureReplacementRunning).not.toHaveBeenCalled()
  })

  it('clears all historical serves after stopping the current owner and before launching', async () => {
    const order: string[] = []
    harness.stopSharedForReplacementAndWait.mockImplementationOnce(async () => {
      order.push('stop-current')
    })
    harness.clearHistoricalKunServeProcesses.mockImplementationOnce(async () => {
      order.push('clear-history')
      return {
        matchedPids: [101],
        terminatedPids: [101],
        alreadyExitedPids: [],
        failedPids: []
      }
    })
    harness.ensureReplacementRunning.mockImplementationOnce(async () => {
      order.push('launch-replacement')
    })
    const current = settings()

    await expect(restartAllKunServeProcesses(current)).resolves.toBeUndefined()

    expect(order).toEqual(['stop-current', 'clear-history', 'launch-replacement'])
    expect(harness.waitForHealthy).toHaveBeenCalledWith(current, 20_000, undefined)
    expect(harness.probeRuntimeApi).toHaveBeenCalledWith(current)
  })

  it('does not launch a replacement when historical cleanup fails', async () => {
    harness.clearHistoricalKunServeProcesses.mockRejectedValueOnce(
      new Error('historical process 101 remained alive')
    )
    const current = settings()

    await expect(restartAllKunServeProcesses(current)).rejects.toThrow(/101 remained alive/)

    expect(harness.stopSharedForReplacementAndWait).toHaveBeenCalledWith(current)
    expect(harness.ensureReplacementRunning).not.toHaveBeenCalled()
    expect(harness.waitForHealthy).not.toHaveBeenCalled()
  })
})

describe('startup Kun serve restart', () => {
  function unresponsiveChild(): AppSettingsV1 {
    const current = settings()
    harness.setChildRunning(true)
    harness.resolveConnection.mockResolvedValueOnce(true)
    harness.waitForHealthy.mockResolvedValueOnce(false).mockResolvedValueOnce(false)
    return current
  }

  it.each(['timeout', 'unavailable'] as const)('preserves a live child when activity is %s', async (idle) => {
    const current = unresponsiveChild()
    harness.waitForRuntimeTurnsIdle.mockResolvedValueOnce(idle)
    await expect(ensureKunRuntime(current)).rejects.toMatchObject({
      code: idle === 'timeout' ? 'runtime_busy' : 'runtime_activity_unavailable'
    })
    expect(harness.waitForRuntimeTurnsIdle).toHaveBeenCalledWith({ settings: current, timeoutMs: 0 })
    expect(harness.stopSharedAndWait).not.toHaveBeenCalled()
    expect(harness.ensureRunning).not.toHaveBeenCalled()
  })

  it('reuses a child that recovered while checking for work', async () => {
    const current = unresponsiveChild()
    harness.waitForRuntimeTurnsIdle.mockResolvedValueOnce('unavailable')
    harness.probeOnce.mockResolvedValueOnce({ healthy: true })
    await expect(ensureKunRuntime(current)).resolves.toBe(current)
    expect(harness.stopSharedAndWait).not.toHaveBeenCalled()
    expect(harness.ensureRunning).not.toHaveBeenCalled()
  })

  it('rechecks host liveness after the idle probe', async () => {
    const current = unresponsiveChild()
    harness.waitForRuntimeTurnsIdle.mockImplementationOnce(async () => {
      harness.runtimeSupervisor.isHostLivenessPaused.mockReturnValue(true)
      return 'idle'
    })
    await expect(ensureKunRuntime(current)).rejects.toMatchObject({ code: 'runtime_busy' })
    expect(harness.stopSharedAndWait).not.toHaveBeenCalled()
  })

  it('routes a persistently unhealthy idle child through the protected stop', async () => {
    const current = unresponsiveChild()
    await ensureKunRuntime(current)
    expect(harness.stopSharedAndWait).toHaveBeenCalledWith(current, expect.any(Function))
    expect(harness.ensureRunning).toHaveBeenCalledOnce()
  })

  it('still relaunches when the child exits during confirmation', async () => {
    const current = unresponsiveChild()
    harness.waitForRuntimeTurnsIdle.mockImplementationOnce(async () => {
      harness.setChildRunning(false)
      return 'unavailable'
    })
    await ensureKunRuntime(current)
    expect(harness.stopSharedAndWait).not.toHaveBeenCalled()
    expect(harness.ensureRunning).toHaveBeenCalledOnce()
  })

  it.each(['timeout', 'unavailable'] as const)('defers ordinary restart when activity is %s', async (idle) => {
    const current = settings()
    harness.setChildRunning(true)
    harness.waitForRuntimeTurnsIdle.mockResolvedValueOnce(idle)

    await expect(restartRuntime(current)).rejects.toMatchObject({
      code: idle === 'timeout' ? 'runtime_busy' : 'runtime_activity_unavailable'
    })

    expect(harness.stopSharedAndWait).not.toHaveBeenCalled()
    expect(harness.ensureRunning).not.toHaveBeenCalled()
  })

  it('reuses a healthy shared serve on GUI launch instead of replacing it', async () => {
    const current = settings()
    harness.resolveConnection.mockResolvedValueOnce(true)

    const result = await ensureKunServeFreshOnStartup(current)

    expect(result).toBe(current)
    expect(harness.runtimeSupervisor.setManagedRuntimeExpected).toHaveBeenCalledWith(true)
    expect(harness.runtimeSupervisor.ensure).toHaveBeenCalledOnce()
    expect(harness.clearHistoricalKunServeProcesses).not.toHaveBeenCalled()
    expect(harness.stopSharedForReplacementAndWait).not.toHaveBeenCalled()
    expect(harness.ensureReplacementRunning).not.toHaveBeenCalled()
    expect(harness.ensureRunning).not.toHaveBeenCalled()
    expect(harness.waitForHealthy).toHaveBeenCalledWith(current, 5_000, undefined)
    expect(harness.probeRuntimeApi).toHaveBeenCalledWith(current)
  })

  it('starts a missing shared serve without a broad historical-process cleanup', async () => {
    const current = settings()

    await ensureKunServeFreshOnStartup(current)

    expect(harness.clearHistoricalKunServeProcesses).not.toHaveBeenCalled()
    expect(harness.stopSharedForReplacementAndWait).not.toHaveBeenCalled()
    expect(harness.ensureReplacementRunning).not.toHaveBeenCalled()
    expect(harness.ensureRunning).toHaveBeenCalledWith(current)
  })

  it('attaches without replacing when automatic startup is disabled', async () => {
    const current = {
      ...settings(),
      agents: { kun: { ...settings().agents.kun, autoStart: false } }
    }

    const result = await ensureKunServeFreshOnStartup(current)

    expect(result).toBe(current)
    expect(harness.runtimeSupervisor.setManagedRuntimeExpected).not.toHaveBeenCalled()
    expect(harness.runtimeSupervisor.ensure).not.toHaveBeenCalled()
    expect(harness.clearHistoricalKunServeProcesses).not.toHaveBeenCalled()
    expect(harness.stopSharedForReplacementAndWait).not.toHaveBeenCalled()
  })
})
