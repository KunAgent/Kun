import { z } from 'zod'
import { randomUUID } from 'node:crypto'
import { MANAGER_MUTATION_REPLAY_CAPABILITY } from '../contracts/manager-request-replay.js'
import { requestManagerJson, type ServiceManagerConnection } from './manager-client.js'
import { isSessionMutation, isThreadMutation, managerHistoryReads } from './shared-data-store-contracts.js'
import { mutationFenceForValue } from './turn-mutation-context.js'
import { currentNativeFollowUpWriteScope } from './native-followup-write-scope.js'
import { isManagerPersistenceRejection, isServiceManagerTimeoutError } from './usage-errors.js'
import { resolveInProcessManager } from './in-process-manager-transport.js'

type ManagerStore = 'thread' | 'session' | 'artifact' | 'memory' | 'graph' | 'attachment'

const ResultSchema = z.object({ result: z.unknown() }).strict()
export const MANAGER_USAGE_REQUEST_TIMEOUT_MS = 30_000
const MANAGER_TIMELINE_DATA_REQUEST_TIMEOUT_MS = 120_000
/** One extra budget for reads; a degraded Manager often answers the second try. */
const MANAGER_READ_TIMEOUT_BUDGETS = 2

export async function callManagerStore(
  manager: ServiceManagerConnection,
  store: ManagerStore,
  operation: string,
  value?: unknown,
  signal?: AbortSignal
): Promise<unknown> {
  return (await callManagerStoreWithTransport(manager, store, operation, value, signal)).result
}

export async function callManagerStoreWithTransport(
  manager: ServiceManagerConnection,
  store: ManagerStore,
  operation: string,
  value?: unknown,
  signal?: AbortSignal
): Promise<{ result: unknown; inProcess: boolean }> {
  const turnFence = shouldFenceManagerStoreMutation(store, operation)
    ? mutationFenceForValue(value)
    : undefined
  const followUp = store === 'thread' && ['upsert', 'upsertIfRevision'].includes(operation)
    ? currentNativeFollowUpWriteScope() : undefined
  const inProcess = resolveInProcessManager(manager.discovery)
  if (inProcess) {
    try {
      return {
        result: await inProcess.dispatchStore({
          store,
          operation,
          value: value ?? {},
          ...(turnFence ? { turnFence } : {}),
          ...(followUp ? { followUp } : {}),
          ...(signal ? { signal } : {})
        }),
        inProcess: true
      }
    } catch (error) {
      // Fall through to the HTTP retry/park path only while persistence is
      // actively recovering so fenced writes keep their durable wait window.
      if (!isManagerPersistenceRejection(error)) throw error
    }
  }
  const timeoutMs = resolveManagerDataRequestTimeoutMs(store, operation)
  const replay = shouldFenceManagerStoreMutation(store, operation) &&
    manager.discovery.capabilities?.includes(MANAGER_MUTATION_REPLAY_CAPABILITY)
    ? { requestId: randomUUID(), managerInstanceId: manager.discovery.instanceId, expiresAt: Date.now() + timeoutMs }
    : undefined
  // Only short-budget reads get a second full budget. A 120 s timeline read
  // that already consumed its deadline must not double the turn's stall, and a
  // mutation may have reached the Manager, so it is never replayed this way.
  const read = isManagerStoreRead(store, operation)
  const budgets = read && timeoutMs <= MANAGER_USAGE_REQUEST_TIMEOUT_MS
    ? MANAGER_READ_TIMEOUT_BUDGETS
    : 1
  for (let budget = 1; ; budget += 1) {
    try {
      const response = await requestManagerJson(manager, `/v1/data/${store}/${operation}`, {
        method: 'POST',
        signal,
        retrySafe: read || replay !== undefined,
        retryRejectedMutation: turnFence && replay ? 'fenced-turn' : !read && (store === 'thread' || store === 'session'),
        ...(replay ? { maxAttempts: 5 } : {}),
        body: store === 'thread' || store === 'session'
          ? { value: value ?? {}, ...(turnFence ? { turnFence } : {}),
            ...(followUp ? { followUp } : {}), ...(replay ? { replay } : {}) }
          : value ?? {},
        timeoutMs
      })
      return { result: ResultSchema.parse(response).result, inProcess: false }
    } catch (error) {
      if (budget >= budgets || signal?.aborted || !isServiceManagerTimeoutError(error)) throw error
    }
  }
}

function shouldFenceManagerStoreMutation(store: ManagerStore, operation: string): boolean {
  if (store === 'thread') return isThreadMutation(operation as Parameters<typeof isThreadMutation>[0])
  if (store === 'session') {
    return operation === 'allocateEventSeq' ||
      isSessionMutation(operation as Parameters<typeof isSessionMutation>[0])
  }
  return false
}

export function resolveManagerDataRequestTimeoutMs(
  store: ManagerStore,
  operation: string
): number {
  if (store === 'session' && operation === 'aggregateUsage') {
    return MANAGER_USAGE_REQUEST_TIMEOUT_MS
  }
  if (store === 'session' && (operation === 'loadItemPage' || operation === 'highestSeq')) {
    return MANAGER_TIMELINE_DATA_REQUEST_TIMEOUT_MS
  }
  return MANAGER_USAGE_REQUEST_TIMEOUT_MS
}

/** Explicit read allowlist: new/unknown RPCs fail closed rather than replay writes. */
export function isManagerStoreRead(store: ManagerStore, operation: string): boolean {
  const reads: Record<ManagerStore, readonly string[]> = {
    ...managerHistoryReads,
    artifact: ['list', 'get', 'readRange', 'stat'],
    memory: [
      'relationContext',
      'list', 'listDirectives', 'retrieve', 'diagnostics', 'distillationPending', 'getById', 'history', 'isForgotten', 'erasureReceipt', 'previewImpact',
      'feedbackEvent', 'feedbackAggregate', 'feedbackAggregates', 'feedbackDiagnostics'
    ],
    graph: ['get', 'list', 'events', 'eventReplay', 'snapshot', 'diagnostics'],
    attachment: ['get', 'resolveContent', 'diagnostics']
  }
  return reads[store].includes(operation)
}
