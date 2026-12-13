import { z } from 'zod'
import type { ManagerFollowUpWriteArbitration } from './followup-arbitration.js'
import { assertFollowUpArbitrationFence } from './followup-arbitration.js'
import { managerFollowUpThreadDeletionGuard } from './followup-thread-deletion.js'
import { managerFollowUpThreadWriteGuard } from './followup-thread-writes.js'
import { GraphRunConflictError } from '../graph/graph-run-store.js'
import type { InProcessManagerEndpoint } from './in-process-manager-transport.js'
import { managerMemoryErrorResponse } from './manager-memory-errors.js'
import { NativeFollowUpPermitError } from './native-followup-write-scope.js'
import { runInPhysicalManagerScope } from './physical-owner-context.js'
import { ResourceFenceStaleError } from './resource-lease-state.js'
import { flushRenewal } from './service-manager-router-fenced-mutation.js'
import { guardManagerDataTurnFence } from './service-manager-router-turn-fencing.js'
import type { ManagerStateWriteQueueStats } from './service-manager-state-write-queue.js'
import { RuntimeFlavorSchema } from '../contracts/runtime-flavor.js'
import {
  ArtifactStoreOperationSchema,
  AttachmentStoreOperationSchema,
  GraphStoreOperationSchema,
  MemoryStoreOperationSchema,
  RUNTIME_HEARTBEAT_TTL_MS,
  SessionStoreOperationSchema,
  StaleTurnFenceError,
  ThreadStoreOperationSchema,
  type ServiceManagerState
} from './service-manager-state.js'
import {
  isUsageIndexUnavailable,
  usageIndexUnavailableResponse
} from './service-manager-usage-response.js'
import type {
  ManagerArtifactStoreOperation,
  ManagerAttachmentStoreOperation,
  ManagerGraphStoreOperation,
  ManagerSessionStoreOperation
} from './shared-data-store.js'
import type { ManagerSharedDataStore } from './shared-data-store.js'
import { managerHistoryReads } from './shared-data-store-contracts.js'
import { withThreadAdmissionWriteGuard, withThreadDeletionGuard } from './thread-admission-context.js'
import { ServiceManagerHttpError } from './usage-errors.js'

function httpError(status: number, code: string, message: string): ServiceManagerHttpError {
  const detail = JSON.stringify({ code, message })
  return new ServiceManagerHttpError(
    status,
    code,
    `Kun Service Manager request failed with HTTP ${status}: ${detail}`,
    detail
  )
}

function mapDispatchError(error: unknown, label: string): never {
  if (error instanceof ServiceManagerHttpError || error instanceof GraphRunConflictError) throw error
  if (error instanceof z.ZodError) {
    throw httpError(400, 'validation_error', `invalid ${label} request`)
  }
  if (error instanceof ResourceFenceStaleError) {
    throw httpError(409, 'resource_fence_stale', 'resource lease fence is stale')
  }
  if (error instanceof NativeFollowUpPermitError) {
    throw httpError(409, error.code, error.message)
  }
  if (error instanceof Error && 'code' in error && error.code === 'native_followup_request_conflict') {
    throw httpError(409, 'native_followup_request_conflict', error.message)
  }
  if (error instanceof StaleTurnFenceError) {
    throw httpError(409, error.code, error.message)
  }
  if (isUsageIndexUnavailable(error)) {
    const response = usageIndexUnavailableResponse(error)
    const code = error instanceof Error && 'code' in error && typeof error.code === 'string'
      ? error.code
      : 'usage_index_unavailable'
    throw new ServiceManagerHttpError(
      response.status,
      code,
      `Kun Service Manager request failed with HTTP ${response.status}: ${response.body}`,
      response.body
    )
  }
  if (label === 'memory-store' && managerMemoryErrorResponse(error)) {
    throw error
  }
  throw error
}

/**
 * Direct same-process endpoint used exclusively when the desktop Runtime is
 * co-hosted inside Service Manager, keeping all fence/admission guards while
 * bypassing loopback HTTP and JSON/Base64 payload round-trips.
 */
export function createInProcessManagerEndpoint(input: {
  instanceId: string
  baseUrl: string
  managerToken: string
  state: ServiceManagerState
  sharedData: ManagerSharedDataStore
  followUpWrites: ManagerFollowUpWriteArbitration
  flushStateForRenewal: (ttlMs: number) => Promise<void>
  statePersistence: () => {
    degraded: boolean
    durableLag: number
    stats?: ManagerStateWriteQueueStats
  }
  isClosed: () => boolean
}): InProcessManagerEndpoint {
  const assertOpen = () => {
    if (input.isClosed()) {
      throw httpError(503, 'manager_closing', 'Service Manager is closed')
    }
  }
  const assertHistoryAdmitted = (store: 'thread' | 'session', operation: string) => {
    if (!managerHistoryReads[store].includes(operation) && input.statePersistence().stats?.recovering) {
      throw httpError(503, 'manager_persistence_degraded', 'manager state persistence is degraded; rejecting state mutation')
    }
  }
  return {
    instanceId: input.instanceId,
    baseUrl: input.baseUrl,
    managerToken: input.managerToken,
    dispatchStore: ({ store, operation, value, turnFence, followUp, signal }) => runInPhysicalManagerScope(async () => {
      signal?.throwIfAborted()
      assertOpen()
      try {
        switch (store) {
          case 'thread': {
            const parsedOp = ThreadStoreOperationSchema.parse(operation)
            const envelope = { value, ...(turnFence ? { turnFence } : {}), ...(followUp ? { followUp } : {}) }
            const assertCurrent = await guardManagerDataTurnFence(
              input.state, 'thread', parsedOp, envelope,
              (threadId) => input.sharedData.executeThread('getMetadata', { threadId })
            )
            if (followUp) assertFollowUpArbitrationFence(input.state, followUp.arbitration)
            assertHistoryAdmitted('thread', parsedOp)
            assertCurrent?.()
            const guard = managerFollowUpThreadWriteGuard({
              state: input.state,
              roomStore: input.sharedData.roomStore,
              writes: input.followUpWrites,
              scope: followUp,
              turnFence
            })
            const deleteGuard = managerFollowUpThreadDeletionGuard({
              rooms: input.sharedData.roomStore,
              writes: input.followUpWrites,
              assertCurrent
            })
            return await withThreadDeletionGuard(deleteGuard, () => withThreadAdmissionWriteGuard(guard, () =>
              input.sharedData.executeThread(parsedOp, value, assertCurrent)))
          }
          case 'session': {
            const parsedOp = SessionStoreOperationSchema.parse(operation) as ManagerSessionStoreOperation
            const envelope = { value, ...(turnFence ? { turnFence } : {}) }
            const assertCurrent = await guardManagerDataTurnFence(
              input.state, 'session', parsedOp, envelope,
              (threadId) => input.sharedData.executeThread('getMetadata', { threadId })
            )
            assertHistoryAdmitted('session', parsedOp)
            assertCurrent?.()
            return await input.sharedData.executeSession(parsedOp, value, assertCurrent, signal)
          }
          case 'artifact': {
            const parsedOp = ArtifactStoreOperationSchema.parse(operation) as ManagerArtifactStoreOperation
            return await input.sharedData.executeArtifact(parsedOp, value)
          }
          case 'memory': {
            const parsedOp = MemoryStoreOperationSchema.parse(operation)
            return await input.sharedData.executeMemory(parsedOp, value, signal)
          }
          case 'graph': {
            const parsedOp = GraphStoreOperationSchema.parse(operation) as ManagerGraphStoreOperation
            return await input.sharedData.executeGraph(parsedOp, value)
          }
          case 'attachment': {
            const parsedOp = AttachmentStoreOperationSchema.parse(operation) as ManagerAttachmentStoreOperation
            return await input.sharedData.executeAttachment(parsedOp, value)
          }
        }
      } catch (error) {
        mapDispatchError(error, `${store}-store`)
      }
    }),
    createAttachmentBinary: (payload) => runInPhysicalManagerScope(async () => {
      assertOpen()
      try {
        return await input.sharedData.createAttachmentBinary(payload)
      } catch (error) {
        mapDispatchError(error, 'attachment-store')
      }
    }),
    resolveAttachmentBinary: (payload) => runInPhysicalManagerScope(async () => {
      assertOpen()
      try {
        return await input.sharedData.resolveAttachmentBinary(payload)
      } catch (error) {
        mapDispatchError(error, 'attachment-store')
      }
    }),
    readAtomicJsonConditional: (path, ifNoneMatch) => runInPhysicalManagerScope(async () => {
      assertOpen()
      const snapshot = await input.sharedData.readAtomicJsonConditional(path, ifNoneMatch)
      // Clone cached values so in-process callers cannot mutate shared document state before CAS write.
      return 'unchanged' in snapshot ? snapshot : { ...snapshot, value: structuredClone(snapshot.value) }
    }),
    heartbeat: (flavor, instanceId) => runInPhysicalManagerScope(async () => {
      assertOpen()
      const persistence = input.statePersistence()
      if (persistence.degraded && !persistence.stats?.recovering) {
        throw httpError(503, 'manager_persistence_degraded', 'manager state persistence is degraded; rejecting state mutation')
      }
      const parsedFlavor = RuntimeFlavorSchema.parse(flavor)
      if (!input.state.heartbeat(parsedFlavor, instanceId)) return false
      await flushRenewal(input, RUNTIME_HEARTBEAT_TTL_MS)
      return true
    })
  }
}
