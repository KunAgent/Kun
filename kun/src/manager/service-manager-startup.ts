import { AsyncLocalStorage } from 'node:async_hooks'
import { join } from 'node:path'
import { dispatchRequest } from '../server/http-server.js'
import { acquireRuntimeDataDirLease } from '../server/runtime-data-dir-lease.js'
import { startNodeHttpServer, type NodeHttpServerHandle } from '../server/node-http-server.js'
import { KUN_VERSION } from '../version.js'
import {
  createManagerDiscoveryRecord,
  publishManagerDiscovery,
  removeManagerDiscovery,
  type ManagerDiscoveryRecord
} from './manager-discovery.js'
import { readForcedRuntimeRecovery } from './forced-runtime-recovery.js'
import { RevisionedDocumentStore } from './revisioned-document-store.js'
import { buildServiceManagerRouter } from './service-manager-router.js'
import {
  reconcileVerifiedForcedRuntimeRecovery,
  KUN_MANAGER_CAPABILITIES,
  ServiceManagerState,
  type ServiceManagerHandle
} from './service-manager-state.js'
import {
  readPersistedManagerState
} from './service-manager-state-persistence.js'
import {
  ManagerStateWriteQueue,
  type ManagerStateWriter
} from './service-manager-state-write-queue.js'
import { ManagerSharedDataStore } from './shared-data-store.js'
import { sameAppSessionOwner, type AppSessionOwner } from '../contracts/app-session-owner.js'
import { assertManagerSessionReservation, assertNoAppSessionReservation, recordAppSessionParticipant } from './app-session-reservation.js'
import { runtimeProcessIsAlive } from '../server/runtime-process-identity.js'
import { runInPhysicalManagerScope } from './physical-owner-context.js'
import { ManagerMutationReplayCache } from './manager-mutation-replay.js'
import { ManagerFollowUpWriteArbitration } from './followup-arbitration.js'
import { registerInProcessManager } from './in-process-manager-transport.js'
import { createInProcessManagerEndpoint } from './service-manager-in-process.js'

export const MANAGER_STATE_DEFERRED_FLUSH_SAFE_MS = 2_000
export const MANAGER_MEMORY_SWEEP_INTERVAL_MS = 30_000
export const MANAGER_CACHE_IDLE_TTL_MS = 120_000
export const DEFAULT_MANAGER_SOFT_RECLAIM_RSS_BYTES = 384 * 1024 * 1024

function resolveSoftReclaimRssBytes(override?: number): number {
  if (override !== undefined && Number.isFinite(override) && override > 0) return Math.floor(override)
  const raw = Number(process.env.KUN_MANAGER_SOFT_RECLAIM_RSS_BYTES)
  return Number.isFinite(raw) && raw > 0 ? Math.floor(raw) : DEFAULT_MANAGER_SOFT_RECLAIM_RSS_BYTES
}

type ManagerMemorySweepOptions = {
  intervalMs?: number
  idleTtlMs?: number
  softReclaimRssBytes?: number
  readRssBytes?: () => number
}

export async function startServiceManager(input: {
  controlDir: string
  managerToken: string
  host?: string
  port?: number
  instanceId: string
  startedAt: string
  buildId?: string
  appOwner?: AppSessionOwner
  reservationPath?: string
  logPath?: string
  state?: ServiceManagerState
  dataDir: string
  sharedData?: ManagerSharedDataStore
  settingsPath: string
  documents?: RevisionedDocumentStore
  /** Test seam: override the durable writer backing the state queue. */
  stateWriter?: ManagerStateWriter
  /** Test seam: tune the write-failure retry budget. */
  stateWriteRetry?: { attempts: number; baseDelayMs: number }
  /** Test seam: override periodic idle/soft-watermark cache reclamation. */
  memorySweep?: ManagerMemorySweepOptions
  /** Skip publishing/removing controlDir/manager.json when fronted by the native gateway. */
  skipDiscovery?: boolean
}): Promise<ServiceManagerHandle> {
  return runInPhysicalManagerScope(() => startServiceManagerInScope(input))
}

async function startServiceManagerInScope(input: {
  controlDir: string
  managerToken: string
  host?: string
  port?: number
  instanceId: string
  startedAt: string
  buildId?: string
  appOwner?: AppSessionOwner
  reservationPath?: string
  logPath?: string
  state?: ServiceManagerState
  dataDir: string
  sharedData?: ManagerSharedDataStore
  settingsPath: string
  documents?: RevisionedDocumentStore
  stateWriter?: ManagerStateWriter
  stateWriteRetry?: { attempts: number; baseDelayMs: number }
  /** Test seam: override periodic idle/soft-watermark cache reclamation. */
  memorySweep?: ManagerMemorySweepOptions
  skipDiscovery?: boolean
}): Promise<ServiceManagerHandle> {
  if (input.appOwner) {
    if (!input.reservationPath) throw new Error('Owned Manager requires an application session reservation')
    await assertManagerSessionReservation(input.reservationPath, input.appOwner, input)
  } else await assertNoAppSessionReservation(input)
  const dataDirLease = await acquireRuntimeDataDirLease(input.dataDir)
  const managerStatePath = join(input.controlDir, 'manager-state.json')
  let state: ServiceManagerState
  let forcedRecovery: Awaited<ReturnType<typeof readForcedRuntimeRecovery>>
  try {
    ;[state, forcedRecovery] = await Promise.all([
      input.state ?? readPersistedManagerState(managerStatePath),
      readForcedRuntimeRecovery(input.controlDir)
    ])
    if (input.appOwner && state.snapshot().some(({ registration }) =>
      runtimeProcessIsAlive(registration.pid, registration) && !sameAppSessionOwner(registration.appOwner, input.appOwner))) {
      throw new Error('A previous Manager generation still has a live Runtime; its application must stop it before Manager recovery')
    }
  } catch (error) {
    await dataDirLease.release().catch(() => undefined)
    throw error
  }
  let requestShutdown!: () => void
  const shutdownRequested = new Promise<void>((resolve) => { requestShutdown = resolve })
  let shutdownTimer: ReturnType<typeof setTimeout> | undefined
  let draining = false
  const deferShutdown = () => {
    if (shutdownTimer) return
    shutdownTimer = setTimeout(requestShutdown, 25)
    shutdownTimer.unref?.()
  }
  const stateQueue = new ManagerStateWriteQueue(managerStatePath, {
    ...(input.stateWriter ? { writer: input.stateWriter } : {}),
    ...(input.stateWriteRetry ? { retry: input.stateWriteRetry } : {}),
    onPermanentFailure: () => deferShutdown()
  })
  state.onMutation(() => {
    stateQueue.enqueue(() => state.durableSnapshot())
  })
  const flushState = async () => {
    await stateQueue.flush()
  }
  // A renewal only extends an existing, validated fence. During a recoverable
  // outage the sole Manager retains ownership, refuses new grants and keeps
  // the latest deadlines queued. Never apply this exception to acquisition.
  const flushStateForRenewal = async (ttlMs: number) => {
    if (stateQueue.recovering) return
    const safeWindow = Math.max(0, ttlMs - MANAGER_STATE_DEFERRED_FLUSH_SAFE_MS)
    try {
      if (Date.now() - stateQueue.lastDurableFlushAt >= safeWindow) {
        await flushState()
      } else {
        await Promise.race([flushState(), new Promise<void>((resolve) => {
          setTimeout(resolve, 25).unref?.()
        })])
      }
    } catch (error) {
      if (!stateQueue.recovering) throw error
    }
  }
  const statePersistence = () => {
    const stats = stateQueue.stats()
    return { degraded: stats.degraded, durableLag: stats.durableLag, stats }
  }
  let sharedData: ManagerSharedDataStore
  try {
    sharedData = input.sharedData ?? await ManagerSharedDataStore.create(input.dataDir)
  } catch (error) {
    state.onMutation(undefined)
    await stateQueue.close().catch(() => undefined)
    await dataDirLease.release().catch(() => undefined)
    throw error
  }
  if (forcedRecovery) {
    try {
      await reconcileVerifiedForcedRuntimeRecovery({
        controlDir: input.controlDir,
        dataDir: input.dataDir,
        record: forcedRecovery,
        state,
        sharedData,
        flushState: () => stateQueue.flush()
      })
    } catch (error) {
      state.onMutation(undefined)
      await stateQueue.close().catch(() => undefined)
      await sharedData.close().catch(() => undefined)
      await dataDirLease.release().catch(() => undefined)
      throw error
    }
  }
  let reconciliationTimer: ReturnType<typeof setInterval> | undefined
  let memorySweepTimer: ReturnType<typeof setInterval> | undefined
  let reconciliationWork = Promise.resolve()
  let reconciliationInFlight = false
  let router: ReturnType<typeof buildServiceManagerRouter>
  let server!: NodeHttpServerHandle
  let discovery!: ManagerDiscoveryRecord
  const followUpWrites = new ManagerFollowUpWriteArbitration()
  try {
    const documents = input.documents ?? new RevisionedDocumentStore({
      settingsPath: input.settingsPath,
      clientStatePath: `${input.controlDir}/shared-client-state.json`
    })
    reconciliationTimer = setInterval(() => runInPhysicalManagerScope(() => {
      if (reconciliationInFlight) return
      // Continue sampling the clock and expiring genuinely lost owners. Skipping
      // the clock sample would mistake a storage outage for host sleep.
      const expired = state.expireStale()
      if (expired.length === 0 || stateQueue.recovering) return
      reconciliationInFlight = true
      reconciliationWork = (async () => {
        await flushState()
        for (const lease of expired) {
          try {
            await sharedData.reconcileExpiredLease(lease)
            state.completeExpiredLeaseReconciliation(lease)
            await flushState()
          } catch (error) {
            console.warn('[kun-manager] failed to reconcile expired thread lease:', error)
          }
        }
      })().catch((error) => {
        console.warn('[kun-manager] lease reconciliation cycle failed:', error)
      }).finally(() => { reconciliationInFlight = false })
    }), 1_000)
    reconciliationTimer.unref?.()
    const mutationReplay = new ManagerMutationReplayCache(input.instanceId)
    const sweepIntervalMs = Math.max(10, Math.floor(input.memorySweep?.intervalMs ?? MANAGER_MEMORY_SWEEP_INTERVAL_MS))
    const sweepIdleTtlMs = Math.max(0, Math.floor(input.memorySweep?.idleTtlMs ?? MANAGER_CACHE_IDLE_TTL_MS))
    const softReclaimRssBytes = resolveSoftReclaimRssBytes(input.memorySweep?.softReclaimRssBytes)
    const readRssBytes = input.memorySweep?.readRssBytes ?? (() => process.memoryUsage().rss)
    memorySweepTimer = setInterval(() => runInPhysicalManagerScope(() => {
      mutationReplay.pruneExpired()
      if (typeof sharedData.reclaimMemory === 'function') {
        sharedData.reclaimMemory({
          aggressive: readRssBytes() >= softReclaimRssBytes,
          idleTtlMs: sweepIdleTtlMs,
          checkpoint: state.activeThreadLeases === 0
        })
      }
    }), sweepIntervalMs)
    memorySweepTimer.unref?.()
    router = buildServiceManagerRouter({
      managerToken: input.managerToken,
      instanceId: input.instanceId,
      startedAt: input.startedAt,
      ...(input.buildId ? { buildId: input.buildId } : {}),
      ...(input.appOwner ? { appOwner: input.appOwner } : {}),
      isDraining: () => draining,
      beginDrain: () => { draining = true },
      ...(input.appOwner && input.reservationPath ? {
        recordParticipant: (participant) => recordAppSessionParticipant(input.reservationPath!, input.appOwner!, participant)
      } : {}),
      state,
      sharedData,
      documents,
      mutationReplay,
      followUpWrites,
      requestShutdown: deferShutdown,
      flushState,
      flushStateForRenewal,
      statePersistence
    })
    server = await startNodeHttpServer({
      router,
      host: input.host ?? '127.0.0.1',
      port: input.port ?? 0,
      wrapRequest: runInPhysicalManagerScope
    })
    const discoveryInput = {
      instanceId: input.instanceId,
      pid: process.pid,
      startedAt: input.startedAt,
      host: server.host,
      port: server.port,
      baseUrl: `http://${server.host}:${server.port}`,
      managerToken: input.managerToken,
      serviceVersion: KUN_VERSION,
      capabilities: [...KUN_MANAGER_CAPABILITIES],
      ...(input.buildId ? { buildId: input.buildId } : {}),
      ...(input.appOwner ? { appOwner: input.appOwner } : {}),
      dataDir: input.dataDir,
      settingsPath: input.settingsPath,
      ...(input.logPath ? { logPath: input.logPath } : {})
    }
    discovery = input.skipDiscovery
      ? createManagerDiscoveryRecord(discoveryInput)
      : await publishManagerDiscovery(input.controlDir, discoveryInput)
  } catch (error) {
    if (reconciliationTimer) clearInterval(reconciliationTimer)
    if (memorySweepTimer) clearInterval(memorySweepTimer)
    await server?.close().catch(() => undefined)
    await stateQueue.close().catch(() => undefined)
    state.onMutation(undefined)
    await sharedData.close().catch(() => undefined)
    await dataDirLease.release().catch(() => undefined)
    throw error
  }
  let closed = false
  const inProcessEndpoint = createInProcessManagerEndpoint({
    instanceId: input.instanceId,
    baseUrl: discovery.baseUrl,
    managerToken: input.managerToken,
    state,
    sharedData,
    followUpWrites,
    flushStateForRenewal,
    statePersistence,
    isClosed: () => closed
  })
  // Re-enter the physical owner's context, not the Runtime's ambient turn or
  // mutex. The very same routes enforce auth, body limits, fences and flushes.
  const asManager = AsyncLocalStorage.snapshot()
  const localRequests = new Set<Promise<Response>>()
  inProcessEndpoint.dispatchDataRequest = async (request) => {
    const url = new URL(request.url)
    if (closed || url.origin !== discovery.baseUrl ||
        !/^\/v1\/(?:leases\/(?:threads|resources)\/|data\/atomic-json\/(?:write|delete)$)/u.test(url.pathname)) {
      return Response.json({ code: 'manager_unavailable' }, { status: 503 })
    }
    request.signal.throwIfAborted()
    const pending = asManager(() => dispatchRequest(router, request))
    localRequests.add(pending)
    try {
      return await pending
    } catch (error) {
      console.error('[kun] in-process data request failed', request.method, error instanceof Error ? error.name : 'Error')
      return Response.json({ code: 'internal_error', message: 'Internal server error.' }, { status: 500 })
    } finally {
      localRequests.delete(pending)
    }
  }
  const unregisterCallbacks = new Set<() => void>()
  const clearInProcessRegistrations = () => {
    for (const unregister of unregisterCallbacks) unregister()
    unregisterCallbacks.clear()
  }
  return {
    ...server,
    instanceId: input.instanceId,
    discovery,
    state,
    beginDrain: () => { draining = true },
    shutdownRequested,
    statePersistence,
    registerInProcessTransport: () => {
      if (closed) return () => undefined
      const unregister = registerInProcessManager(inProcessEndpoint)
      unregisterCallbacks.add(unregister)
      return () => {
        unregisterCallbacks.delete(unregister)
        unregister()
      }
    },
    close: () => runInPhysicalManagerScope(async () => {
      if (closed) return
      closed = true
      clearInProcessRegistrations()
      if (shutdownTimer) clearTimeout(shutdownTimer)
      if (reconciliationTimer) clearInterval(reconciliationTimer)
      if (memorySweepTimer) clearInterval(memorySweepTimer)
      let firstError: unknown
      const settle = async (action: () => Promise<unknown>): Promise<void> => {
        try { await action() } catch (error) {
          if (firstError === undefined) firstError = error
        }
      }
      await settle(() => reconciliationWork)
      await settle(() => server.close())
      await Promise.allSettled(localRequests)
      state.onMutation(undefined)
      await settle(() => stateQueue.close())
      await settle(() => sharedData.close())
      if (!input.skipDiscovery) {
        await settle(() => removeManagerDiscovery(input.controlDir, input.instanceId, discovery))
      }
      await settle(() => dataDirLease.release())
      if (firstError !== undefined) throw firstError
    })
  }
}
