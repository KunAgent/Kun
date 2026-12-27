import { join } from 'node:path'
import { DEFAULT_KUN_CAPABILITIES_CONFIG } from '../contracts/capabilities.js'
import { mergeRoomSubagentProfiles } from '../delegation/builtin-profiles.js'
import { MemoryCapabilityConfig } from '../contracts/capabilities.js'
import { createPersistentMemoryStore } from './runtime-factory-storage.js'
import { RemoteRoomStore } from '../manager/remote-room-store.js'
import { RoomExecutionLease } from '../manager/room-execution-lease.js'
import { TurnConflictError } from '../services/turn-conflict-error.js'
import { RoomRuntime } from '../rooms/room-runtime.js'
import { assistantContinuationAuthority } from '../rooms/assistant-continuation-authority.js'
import { SqliteRoomStore } from '../rooms/room-store-sqlite.js'
import type { RoomRuntimeDeps } from '../rooms/room-runtime-types.js'
import type { KunServeRuntimeOptions } from './runtime-factory-types.js'
import { activeModelConnectionProviderId,
  roomUnsupportedProviderIdsForOptions } from './runtime-factory-model.js'

export function createRuntimeRoomComposition(input: {
  options: () => KunServeRuntimeOptions
  services: Omit<RoomRuntimeDeps, 'store' | 'dataDir' | 'model' | 'profiles' | 'assertOwnership'>
}) {
  const options = input.options()
  const manager = options.serviceManager
  const lease = manager ? new RoomExecutionLease({ manager,
    flavor: options.runtimeFlavor ?? 'production', instanceId: options.instanceId ?? 'embedded' }) : undefined
  const localStore = manager ? undefined : new SqliteRoomStore({ path: join(options.dataDir, 'rooms', 'rooms.sqlite') })
  const apiStore = manager ? new RemoteRoomStore(manager) : localStore!
  const executionStore = manager
    ? new RemoteRoomStore(manager, { getFence: () => lease!.getFence(), ready: () => lease!.ready() })
    : localStore!
  // Keep storage available for management and other agents. RoomRuntime checks
  // the live desktop policy separately for the default assistant.
  const ownedAgentMemory = manager || !input.services.memoryStore ? createPersistentMemoryStore({
    ...options, capabilities: { ...(options.capabilities ?? DEFAULT_KUN_CAPABILITIES_CONFIG),
      memory: MemoryCapabilityConfig.parse({ enabled: true, maxInjectedRecords: 8 }) }
  }, () => new Date().toISOString()) : undefined
  const rooms = new RoomRuntime({
    ...input.services,
    assistantContinuationAuthority: request => assistantContinuationAuthority(input.options(), request),
    memoryStore: ownedAgentMemory ?? input.services.memoryStore,
    routineMemoryPolicy: input.services.routineMemoryPolicy ?? (() => input.options().capabilities?.memory),
    store: executionStore,
    manualFollowUp: executionStore instanceof RemoteRoomStore ? {
      stage: (agentId, commitmentId, command) => executionStore.stageManualFollowUp(agentId, commitmentId, command),
      claim: (attemptId) => executionStore.claimManualFollowUp(attemptId),
      issue: (attemptId, claimToken) => executionStore.issueManualFollowUpPermit(attemptId, claimToken),
      beginDispatch: (attemptId, claimToken) => executionStore.beginManualFollowUpDispatch(attemptId, claimToken),
      reconcile: (attemptId) => executionStore.reconcileManualFollowUp(attemptId)
    } : undefined,
    maxConcurrentTasks: options.runtime?.rooms?.maxConcurrentTasks,
    dataDir: options.dataDir,
    model: () => ({ model: input.options().model, providerId: activeModelConnectionProviderId(input.options()) }),
    // A bridge is insufficient unless the engine also gates its native tools.
    // Unsupported engines fail closed before a room request is admitted.
    unsupportedProviderIds: () => [...roomUnsupportedProviderIdsForOptions(input.options())],
    profiles: () => mergeRoomSubagentProfiles(
      (input.options().capabilities ?? DEFAULT_KUN_CAPABILITIES_CONFIG).subagents
    ),
    waitForOwnership: (signal) => lease?.waitForOwnership(signal) ?? Promise.resolve(),
    assertOwnership: () => executionStore.assertOwnership()
  }, () => lease?.held ?? true, apiStore)
  if (executionStore instanceof RemoteRoomStore) {
    const remote = executionStore
    input.services.turns.setFollowUpAdmissionGuard(async (entry, operation) => {
      if (!input.services.followUpFeatures?.().enabled) throw new TurnConflictError('native follow-up is not enabled')
      return remote.withNativeFollowUpAdmission(entry, operation)
    })
  }
  let stopped = false
  let starting: Promise<unknown> | undefined
  return {
    rooms,
    start(): void {
      if (stopped || starting) return
      // Called only after HTTP listen and successful Manager Runtime registration.
      starting = Promise.resolve(lease?.start()).then(() => {
        if (!stopped) rooms.start()
      }).catch((error) => {
        console.warn('[kun] room coordinator startup failed:', error instanceof Error ? error.message : String(error))
      })
    },
    async close(): Promise<void> {
      stopped = true
      lease?.closeAdmission()
      await starting
      try { await rooms.close(); await ownedAgentMemory?.shutdown?.() } finally {
        try { await lease?.close() } finally { await localStore?.close() }
      }
    }
  }
}
