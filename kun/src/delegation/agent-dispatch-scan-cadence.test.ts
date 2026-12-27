import { afterEach, expect, it, vi } from 'vitest'
import type { AgentDispatchIntent, AgentDispatchIntentFile } from '../contracts/agent-dispatch-intents.js'
import { kunToolPermissionModeSettings } from '../contracts/policy.js'
import type { AgentDispatchIntentStore } from './agent-dispatch-intent-store.js'
import {
  AGENT_DISPATCH_IDLE_SCAN_MS, AGENT_DISPATCH_SCAN_MS, AgentDispatchService
} from './agent-dispatch-service.js'

class MemoryIntentStore implements AgentDispatchIntentStore {
  file: AgentDispatchIntentFile = { version: 1, intents: [] }
  readonly list = vi.fn(async (threadId?: string): Promise<AgentDispatchIntent[]> =>
    structuredClone(this.file.intents.filter((intent) => !threadId || intent.source.threadId === threadId)))
  async get(intentId: string): Promise<AgentDispatchIntent | null> {
    return structuredClone(this.file.intents.find((intent) => intent.intentId === intentId) ?? null)
  }
  async transaction<T>(mutate: (file: AgentDispatchIntentFile) => T | Promise<T>): Promise<T> {
    const file = structuredClone(this.file)
    const result = await mutate(file)
    this.file = file
    return structuredClone(result)
  }
}

it('polls 30 unchanged review cards with one shared read, no Manager transactions, and still applies a verdict', async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  const store = new MemoryIntentStore()
  const service = new AgentDispatchService({ store, applicationSessionId: 'app-1' })
  services.push(service)
  let reviewed = ''
  let active = 0
  let peak = 0
  service.registerHandler('worker', {
    validate: async () => undefined,
    start: async () => { throw new Error('reviewing a result must not start another worker') },
    reconcile: async (intent) => {
      peak = Math.max(peak, ++active)
      await Promise.resolve()
      active--
      return {
        state: intent.intentId === reviewed ? 'completed' : 'awaiting_parent',
        target: { workerIds: [intent.intentId] }, resultSummary: 'done'
      }
    }
  })
  await service.start()
  const template = await service.propose({
    kind: 'worker', source: { threadId: 'parent', turnId: 'turn-1', toolCallId: 'call-1' },
    policySnapshot: kunToolPermissionModeSettings('ask-for-approval'),
    recommendation: { title: 'Task', task: 'Do the task', agentId: 'kun', permissionMode: 'ask-for-approval', agentSelection: 'auto' },
    payload: {}
  })
  store.file.intents = Array.from({ length: 30 }, (_, index) => ({
    ...template, intentId: `id-${index}`, state: 'awaiting_parent', resultSummary: 'done',
    target: { threadId: 'parent', workerIds: [`id-${index}`] }
  }))
  await vi.advanceTimersByTimeAsync(AGENT_DISPATCH_SCAN_MS)
  const get = vi.spyOn(store, 'get')
  const transaction = vi.spyOn(store, 'transaction')
  store.list.mockClear()
  await vi.advanceTimersByTimeAsync(AGENT_DISPATCH_IDLE_SCAN_MS)
  expect(peak).toBe(4)
  expect(store.list).toHaveBeenCalledOnce()
  expect(get).not.toHaveBeenCalled()
  expect(transaction).not.toHaveBeenCalled()
  reviewed = 'id-5'
  await service.reconcile()
  expect(transaction).toHaveBeenCalledOnce()
  expect(store.file.intents[5]).toMatchObject({ state: 'completed', revision: template.revision + 1 })
})

const services: AgentDispatchService[] = []
afterEach(async () => {
  for (const service of services.splice(0)) await service.stop()
  vi.useRealTimers()
})

it('polls a settled intent file at the idle cadence and speeds up for a local proposal', async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  const store = new MemoryIntentStore()
  const service = new AgentDispatchService({ store, applicationSessionId: 'app-1' })
  const handler = { validate: vi.fn(async () => undefined), start: vi.fn(async () => ({ threadId: 'child-1' })), cancel: vi.fn(async () => undefined) }
  service.registerHandler('worker', handler)
  services.push(service)
  await service.start()
  await vi.advanceTimersByTimeAsync(AGENT_DISPATCH_SCAN_MS)
  store.list.mockClear()

  await vi.advanceTimersByTimeAsync(AGENT_DISPATCH_IDLE_SCAN_MS * 3)
  expect(store.list).toHaveBeenCalledTimes(3)

  await service.propose({
    kind: 'worker', source: { threadId: 'parent', turnId: 'turn-1', toolCallId: 'call-1',
      userIntent: 'Please implement the task', actingModelRoute: { model: 'review-model', providerId: 'test' } },
    policySnapshot: kunToolPermissionModeSettings('ask-for-approval'),
    recommendation: { title: 'Implement task', task: 'Write the file', agentId: 'external-test',
      permissionMode: 'ask-for-approval', agentSelection: 'auto', workspace: '/workspace', acceptanceCriteria: ['Done'] },
    payload: {}
  })
  // A card waiting for the user's confirmation is settled work: the scan idles again.
  store.list.mockClear()
  await vi.advanceTimersByTimeAsync(AGENT_DISPATCH_SCAN_MS * 2)
  expect(store.list.mock.calls.length).toBeGreaterThanOrEqual(1)
  store.list.mockClear()
  await vi.advanceTimersByTimeAsync(AGENT_DISPATCH_IDLE_SCAN_MS * 2)
  expect(store.list.mock.calls.length).toBeLessThanOrEqual(2)
})
