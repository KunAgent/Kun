import { afterEach, describe, expect, it, vi } from 'vitest'
import { managerRequestTimeoutError } from '../../kun/src/manager/manager-client-lifetime'
import { normalizeAppSettings, type AppSettingsV1 } from '../shared/app-settings'
import { normalizeScheduledTask } from '../shared/app-settings-schedule'
import { ScheduleRuntime } from './schedule-runtime'
import { ScheduleExecutionQueue } from './schedule-runtime-queue'
import { WorkflowRuntime } from './workflow-runtime'
import { SCHEDULER_INTERVAL_MS } from './schedule-runtime-helpers'
import { WorkflowWebhookServer } from './workflow-webhook-server'

function fixture() {
  const settings = normalizeAppSettings({
    schedule: { enabled: false }, workflow: { enabled: false }
  } as AppSettingsV1)
  const store = { load: vi.fn(async () => settings), update: vi.fn(async () => settings) }
  const logError = vi.fn()
  const deps = { store: store as never, runtimeRequest: vi.fn(), logError }
  const schedule = new ScheduleRuntime(deps)
  const workflow = new WorkflowRuntime(deps)
  vi.spyOn(schedule as unknown as { syncInternalServer(): void }, 'syncInternalServer').mockImplementation(() => {})
  vi.spyOn(WorkflowWebhookServer.prototype, 'sync').mockImplementation(() => {})
  return { settings, store, logError, schedule, workflow }
}

describe('desktop scheduling when the service manager is slow', () => {
  afterEach(() => {
    vi.useRealTimers()
    vi.restoreAllMocks()
  })

  it('contains a shared read timeout even with both features disabled and keeps polling', async () => {
    vi.useFakeTimers()
    const { settings, store, logError, schedule, workflow } = fixture()
    const sharedRead = new Promise<AppSettingsV1>((_, reject) => {
      setTimeout(() => reject(managerRequestTimeoutError(5000)), 5000)
    })
    store.load.mockReturnValueOnce(sharedRead).mockReturnValueOnce(sharedRead)
    schedule.sync(settings)
    workflow.sync(settings)
    await vi.advanceTimersByTimeAsync(5000)
    for (const source of ['schedule', 'workflow']) {
      expect(logError).toHaveBeenCalledWith(source, expect.any(String), {
        operation: 'poll', name: 'ServiceManagerTransportError', kind: 'timeout'
      })
    }
    await vi.advanceTimersByTimeAsync(SCHEDULER_INTERVAL_MS)
    expect(store.load).toHaveBeenCalledTimes(4)
    expect(logError).toHaveBeenCalledTimes(2)
    await Promise.all([schedule.stop(), workflow.stop()])
    await vi.advanceTimersByTimeAsync(SCHEDULER_INTERVAL_MS)
    expect(store.load).toHaveBeenCalledTimes(4)
  })

  it('handles detached sync and status failures while explicit reads still reject', async () => {
    vi.useFakeTimers()
    const { settings, store, logError, schedule, workflow } = fixture()
    const error = new Error('sensitive settings detail')
    store.update.mockRejectedValue(error)
    schedule.sync(settings)
    workflow.sync(settings)
    store.load.mockRejectedValue(error)
    const unsubscribe = schedule.subscribeStatus(vi.fn())
    await vi.advanceTimersByTimeAsync(0)
    expect(logError.mock.calls.map(([source, , detail]) => [source, detail.operation])).toEqual(
      expect.arrayContaining([['schedule', 'sync'], ['workflow', 'sync'], ['schedule', 'status']])
    )
    expect(JSON.stringify(logError.mock.calls)).not.toContain(error.message)
    await expect(schedule.status()).rejects.toBe(error)
    unsubscribe()
    await Promise.all([schedule.stop(), workflow.stop()])
  })

  it.each([true, false])('settles a task and releases its slot on a status write timeout (enabled=%s)', async enabled => {
    const { settings, store, schedule } = fixture()
    const task = normalizeScheduledTask({ id: 'one', prompt: 'test', enabled }, 0, new Date().toISOString())
    settings.schedule.tasks = [task]
    store.update.mockResolvedValueOnce(settings).mockRejectedValueOnce(managerRequestTimeoutError(5000))
    await expect(schedule.runTask(task.id)).resolves.toMatchObject({ ok: false })
    expect(await schedule.status()).toMatchObject({ runningTaskIds: [], queuedTaskIds: [] })
    await schedule.stop()
  })

  it('retries a stalled manual queue without enabling automatic runs', async () => {
    vi.useFakeTimers()
    const { settings, store, schedule, logError } = fixture()
    const task = normalizeScheduledTask({ id: 'one', prompt: 'test' }, 0, new Date().toISOString())
    settings.schedule.tasks = [task]
    const launch = vi.spyOn(ScheduleExecutionQueue.prototype, 'runTaskInternal')
      .mockResolvedValue({ ok: true, threadId: 'thread' })
    schedule.sync(settings)
    await vi.advanceTimersByTimeAsync(0)
    store.load.mockResolvedValueOnce(settings).mockRejectedValueOnce(managerRequestTimeoutError(5000))
    const manual = schedule.runTask(task.id)
    await vi.advanceTimersByTimeAsync(0)
    expect(launch).not.toHaveBeenCalled()
    expect(logError).toHaveBeenCalledWith('schedule', expect.any(String), expect.objectContaining({ operation: 'drain' }))
    await vi.advanceTimersByTimeAsync(SCHEDULER_INTERVAL_MS)
    await expect(manual).resolves.toMatchObject({ ok: true, threadId: 'thread' })
    expect(launch).toHaveBeenCalledExactlyOnceWith(task, false, { slotReserved: true })
    await schedule.stop()
  })

  it('keeps monitoring an accepted turn even if its start receipt cannot be saved', async () => {
    const { settings, store, schedule, logError } = fixture()
    const task = normalizeScheduledTask({ id: 'one', prompt: 'test' }, 0, new Date().toISOString())
    settings.schedule.tasks = [task]
    store.update.mockResolvedValueOnce(settings).mockResolvedValueOnce(settings)
      .mockRejectedValueOnce(managerRequestTimeoutError(5000))
    const launch = vi.spyOn(ScheduleExecutionQueue.prototype, 'runPrompt')
      .mockResolvedValue({ ok: true, threadId: 'thread', turnId: 'turn' })
    const monitor = vi.spyOn(ScheduleExecutionQueue.prototype, 'monitorTaskTurn').mockResolvedValue()
    await expect(schedule.runTask(task.id)).resolves.toMatchObject({ ok: true, threadId: 'thread' })
    expect(launch).toHaveBeenCalledOnce()
    expect(monitor).toHaveBeenCalledExactlyOnceWith('one', 'thread', 'turn', undefined)
    expect(logError).toHaveBeenCalledWith('schedule', expect.any(String), expect.objectContaining({ operation: 'started' }))
    await schedule.stop()
  })
})
