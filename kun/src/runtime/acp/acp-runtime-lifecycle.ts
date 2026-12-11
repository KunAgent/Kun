/**
 * AcpRuntime plumbing helpers kept out of the runtime class: connection
 * acquisition (spawn → attach → exit marking → initialize), mediation-root
 * resolution, image decoding, the ensure-once workspace checkpoint gate, and
 * the session-binding commit.
 */
import { acpLaunchArgs } from '../../harness/acp-launch-args.js'
import { intersectCapabilities } from '../../harness/effective-capabilities.js'
import type { HarnessCapabilities } from '../../contracts/harness-capabilities.js'
import type { Turn } from '../../contracts/turns.js'
import type { HarnessDefinition, HarnessId } from '../../contracts/harness.js'
import type { SessionStore } from '../../ports/session-store.js'
import type { TurnService } from '../../services/turn-service.js'
import type { AttachmentStore } from '../../attachments/attachment-store.js'
import { MAX_TURN_ATTACHMENT_BYTES, MAX_TURN_ATTACHMENT_IDS } from '../../contracts/attachments.js'
import type { TurnHandoff } from '../../handoff/turn-handoff.js'
import { buildHarnessEnv } from '../../harness/harness-env.js'
import { nativeAgentLaunchEnv as acpLaunchEnv } from '../../harness/native-agent-network.js'
import { resolvePathThroughSymlinks } from '../../adapters/tool/workspace-path.js'
import type { DelegatedSessionPreparation } from '../delegated-session-binding.js'
import { AcpConnection } from './acp-connection.js'
import type {
  AcpConnectionLease,
  AcpConnectionPool
} from './acp-connection-pool.js'
import type { AcpClientHost } from './acp-client-host.js'
import type { AcpSessionManager, AcpSessionHandle } from './acp-session-manager.js'
import { filterGoalContextsForGoalKey } from '../../loop/continuation-instructions.js'
import { startAcpProcess, type AcpSpawnFn } from './acp-process.js'
import { AcpError, type AcpInitializeResult } from './acp-schema.js'
import type { AcpDebugLog } from './acp-jsonrpc.js'
import {
  resolveHarnessSecretEnv,
  type HarnessSecretRefResolver
} from '../../harness/harness-secret-env.js'
import {
  capabilitiesFromAcp,
  type AcpSessionFacts
} from './acp-capabilities.js'
import { acpLegacyCapabilities } from './acp-runtime-support.js'
import type { RuntimeEventDraft, RuntimeEventRecorder } from '../../services/runtime-event-recorder.js'
import { nativeAgentsFromAcpModes } from '../../contracts/harness-native-agents.js'
import { makeAssistantTextItem } from '../../domain/item.js'
import { acpSessionModeSelector } from './acp-session-modes.js'
import { acpSessionSettings } from './acp-session-settings.js'

/** Connections whose unexpected exit already invalidates hosted session bindings. */
const watchedConnections = new WeakSet<AcpConnection>()

export type AcpLifecycleDeps = {
  binaryPath?: (harnessId: HarnessId) => string | undefined
  /** Extra env keys to strip from the harness child beyond the shared denylist. */
  stripEnv?: readonly string[]
  /** Resolves `launch.secretEnv` credential-store refs at spawn. */
  resolveSecretEnv?: HarnessSecretRefResolver
  spawn?: AcpSpawnFn
  debug?: AcpDebugLog
}

/**
 * Pool-acquire a connection: spawn the launch command, attach the client-host
 * handlers, register exit marking so hosted bindings rebase on process death,
 * and run the initialize handshake. Non-retriable startup failures close the
 * connection before they reach the caller.
 */
export async function acquireAcpConnection(
  deps: AcpLifecycleDeps,
  pool: AcpConnectionPool,
  host: AcpClientHost,
  sessions: AcpSessionManager,
  input: {
    permissionModeId?: string
    poolKey: string
    command?: string
    definition: HarnessDefinition
    credentialEnv: Record<string, string>
    identity: string
    workspace: string
    signal: AbortSignal
    validateLaunch?: () => Promise<unknown>
  }
): Promise<AcpConnectionLease> {
  await input.validateLaunch?.()
  const lease = await pool.acquire(input.poolKey, async () => {
    const command = input.command ??
      deps.binaryPath?.(input.definition.id) ?? input.definition.launch?.command ?? ''
    if (!command) {
      throw new Error(`harness ${input.definition.id} has no launch command`)
    }
    const secretEnv = await resolveHarnessSecretEnv(
      input.definition,
      deps.resolveSecretEnv
    )
    await input.validateLaunch?.()
    input.signal.throwIfAborted()
    const process = await startAcpProcess({
      harnessId: input.definition.id,
      signal: input.signal, validateLaunch: input.validateLaunch,
      command,
      args: acpLaunchArgs(input.definition, input.permissionModeId),
      env: acpLaunchEnv(input.definition, { ...secretEnv, ...input.credentialEnv }),
      secretEnv,
      credentialEnv: input.credentialEnv,
      stripEnv: acpStripEnv(deps, input.definition, input.credentialEnv),
      cwd: input.workspace,
      spawn: deps.spawn
    })
    const conn = AcpConnection.start({
      process,
      identity: input.identity,
      debug: deps.debug
    })
    host.attach(conn)
    if (input.signal.aborted) {
      await conn.close().catch(() => undefined)
      throw new AcpError('request_aborted', 'turn aborted before initialize')
    }
    try {
      await conn.initialize({ fileWrites: input.definition.acpClientWrites !== false })
    } catch (error) {
      await conn.close().catch(() => undefined)
      throw error
    }
    return conn
  }, { signal: input.signal, validate: input.validateLaunch })
  // Exit listeners attach to a published pool entry, so this must run after
  // acquire resolves; registering inside the factory was a no-op that left
  // stale native session ids after an Agent crash.
  const conn = lease.connection
  if (!watchedConnections.has(conn)) {
    watchedConnections.add(conn)
    const detachExit = pool.onExit(input.poolKey, () => {
      detachExit()
      void sessions
        .handleConnectionExit(conn, input.definition.id)
        .catch(() => undefined)
    })
  }
  try {
    await input.validateLaunch?.()
    input.signal.throwIfAborted()
    return lease
  } catch (error) {
    lease.release()
    throw error
  }
}

/**
 * Strip keys for an ACP child (spawn or mediated terminal). In gateway mode
 * the child must not inherit provider secrets the generated config replaces.
 */
function acpStripEnv(
  deps: Pick<AcpLifecycleDeps, 'stripEnv'>,
  definition: HarnessDefinition,
  credentialEnv: Record<string, string>
): readonly string[] {
  return [
    ...(deps.stripEnv ?? []),
    ...(Object.keys(credentialEnv).length > 0
      ? (definition.gateway?.stripEnv ?? [])
      : [])
  ]
}

/** The scoped env a mediated terminal sees — identical to the agent's. */
export function acpChildEnv(
  deps: Pick<AcpLifecycleDeps, 'stripEnv'>,
  definition: HarnessDefinition,
  credentialEnv: Record<string, string>,
  secretEnv: Record<string, string> = {}
): NodeJS.ProcessEnv {
  return buildHarnessEnv({
    base: process.env,
    strip: acpStripEnv(deps, definition, credentialEnv),
    add: { ...acpLaunchEnv(definition, { ...secretEnv, ...credentialEnv }), ...secretEnv, ...credentialEnv }
  }) as NodeJS.ProcessEnv
}

/**
 * Physical mediation roots. `allowed` replaces the set for delegated child
 * scopes — a child with restricted paths sees only those roots, so a scoped
 * agent can never mediate outside its declared boundary.
 */
export async function resolveAcpRoots(
  roots: readonly string[],
  allowed?: readonly string[]
): Promise<string[]> {
  if (allowed?.length) {
    const narrowed: string[] = []
    for (const path of allowed) {
      try {
        narrowed.push(await resolvePathThroughSymlinks(path))
      } catch {
        // Unresolvable child-scope roots contribute no coverage.
      }
    }
    return narrowed
  }
  const physical: string[] = []
  const seen = new Set<string>()
  for (const root of roots) {
    try {
      const resolved = await resolvePathThroughSymlinks(root)
      if (!seen.has(resolved)) {
        seen.add(resolved)
        physical.push(resolved)
      }
    } catch {
      // Missing roots contribute no coverage rather than failing the turn.
    }
  }
  return physical
}

/** Image payloads for the prompt when the agent advertises image input. */
export async function resolveAcpImages(
  attachmentStore: AttachmentStore | undefined,
  threadId: string,
  workspace: string,
  attachmentIds: readonly string[],
  imageCapable: boolean
): Promise<{ mediaType: string; base64: string }[]> {
  if (!imageCapable || !attachmentStore || !attachmentIds.length) return []
  const images: { mediaType: string; base64: string }[] = []
  let totalBytes = 0
  for (const id of [...new Set(attachmentIds)].slice(0, MAX_TURN_ATTACHMENT_IDS)) {
    try {
      const attachment = await attachmentStore.resolveContent(id, {
        threadId,
        workspace
      })
      if (
        attachment.mimeType?.startsWith('image/') &&
        attachment.data.byteLength > 0 &&
        totalBytes + attachment.data.byteLength <= MAX_TURN_ATTACHMENT_BYTES
      ) {
        totalBytes += attachment.data.byteLength
        images.push({
          mediaType: attachment.mimeType,
          base64: attachment.data.toString('base64')
        })
      }
    } catch {
      // Unresolvable attachments are reported by resolveAcpDocuments.
    }
  }
  return images
}

/** Ensure-once checkpoint gate for the first mutating mediated call. */
export function acpCheckpointGate(
  deps: {
    turns: Pick<TurnService, 'updateTurnMetadata' | 'updateItem'>
    awaitWorkspaceCheckpoint?: (
      checkpointRequestId: string,
      signal: AbortSignal
    ) => Promise<string | null>
  },
  threadId: string,
  turnId: string,
  turn: Turn,
  signal: AbortSignal
): (() => Promise<void>) | undefined {
  const requestId = turn.workspaceCheckpointRequestId?.trim()
  const awaitCheckpoint = deps.awaitWorkspaceCheckpoint
  if (!requestId || !awaitCheckpoint) return undefined
  let gate: Promise<void> | undefined
  return async () => {
    gate ??= (async () => {
      const checkpointId = await awaitCheckpoint(requestId, signal)
      if (!checkpointId) return
      await deps.turns.updateTurnMetadata(threadId, turnId, {
        workspaceCheckpointId: checkpointId
      })
      await deps.turns.updateItem(threadId, `item_${turnId}_user`, {
        workspaceCheckpointId: checkpointId
      })
    })()
    await gate
  }
}

/** Persist the session binding after the turn (best-effort). */
export async function commitAcpSession(
  sessions: AcpSessionManager,
  sessionStore: Pick<SessionStore, 'loadItems'>,
  session: AcpSessionHandle,
  goalContextKeyForHistory: string | null | undefined,
  threadId: string,
  turnId: string,
  turnHandoff: TurnHandoff | undefined
): Promise<void> {
  try {
    await sessions.commit(session, {
      committedItems: filterGoalContextsForGoalKey(
        await sessionStore.loadItems(threadId),
        goalContextKeyForHistory
      ),
      lastCommittedTurnId: turnId,
      handoffBriefDigest: turnHandoff?.brief.digest
    })
  } catch {
    // Portable history stays authoritative if the binding cannot be saved.
  }
}

export function delegatedPhase(
  preparation: DelegatedSessionPreparation
): 'portable' | 'resumed' | 'rebased' {
  if (preparation.resumed) return 'resumed'
  return preparation.rebaseReason ? 'rebased' : 'portable'
}

/** Record the `delegated_runtime` event for an ACP turn (phase + caps v2). */
export async function recordAcpDelegatedRuntime(
  events: Pick<RuntimeEventRecorder, 'record'>,
  input: {
    threadId: string
    turnId: string
    harnessId: HarnessId
    preparation: DelegatedSessionPreparation
    declaredCapabilities?: HarnessCapabilities
    initResult: AcpInitializeResult | undefined
    session: AcpSessionFacts
    sandbox: 'host' | 'native' | 'none'
    liveSteering?: boolean
  }
): Promise<void> {
  const reported = capabilitiesFromAcp(input.initResult, input.session, {
    sandbox: input.sandbox,
    ...(input.liveSteering ? { liveSteering: true } : {})
  })
  const capabilitiesV2 = input.declaredCapabilities ? intersectCapabilities(input.declaredCapabilities, reported) : reported
  await events.record({
    kind: 'delegated_runtime',
    threadId: input.threadId,
    turnId: input.turnId,
    providerKind: 'acp',
    providerId: input.harnessId,
    harnessId: input.harnessId,
    phase: delegatedPhase(input.preparation),
    ...(input.preparation.rebaseReason
      ? { reason: input.preparation.rebaseReason }
      : {}),
    capabilities: {
      ...acpLegacyCapabilities(),
      liveSteering: capabilitiesV2.statuses.sameTurnSteer.supported === true,
      // Legacy bag mirrors v2 honesty: only a delivered descriptor counts.
      kunTools:
        input.session.kunToolsDescriptor === 'http' ||
        input.session.kunToolsDescriptor === 'stdio'
    },
    capabilitiesV2
  })
}

/** Initial `harness_session_state` draft combining modes, settings, and early/replayed commands. */
export function initialAcpSessionStateDraft(input: {
  threadId: string
  turnId: string
  definition: HarnessDefinition
  session: AcpSessionHandle
  nativeDefaultCatalog: boolean
}): RuntimeEventDraft | undefined {
  const modeSelector = acpSessionModeSelector(input.session)
  const nativeAgents = input.definition.nativeAgents === 'session-modes' ? nativeAgentsFromAcpModes(modeSelector) : []
  const settings = acpSessionSettings(input.session.configOptions, input.definition.acpPermission?.configOptionId)
  const commands = input.session.availableCommands
  if (!nativeAgents.length && !settings.length && commands === undefined && !input.nativeDefaultCatalog) {
    return undefined
  }
  return {
    kind: 'harness_session_state',
    threadId: input.threadId,
    turnId: input.turnId,
    harnessId: input.definition.id,
    ...(commands !== undefined ? { commands } : {}),
    ...(nativeAgents.length ? { agents: nativeAgents } : {}),
    ...(settings.length ? { settings } : {}),
    ...(nativeAgents.length && modeSelector?.currentModeId ? { currentModeId: modeSelector.currentModeId } : {})
  }
}

/** Update the session manager's observed window map when `usage_update` carries a positive `size`. */
export function observeAcpUsageWindow(
  sessions: AcpSessionManager,
  harnessId: string,
  model: string | undefined,
  update: { sessionUpdate: string; size?: number },
  session?: Pick<AcpSessionHandle, 'sawUsageTelemetry'>
): void {
  if (update.sessionUpdate !== 'usage_update') return
  const size = Math.trunc(update.size ?? 0)
  if (size > 0) {
    if (session) session.sawUsageTelemetry = true
    sessions.observeModelWindow(harnessId, model, size)
  }
}

const FRESH_SESSION_COMPACT_MESSAGE =
  'Session context is already fresh; prior history will be carried as a compact handoff brief on the next message.'

/** Settle a standalone `/compact` that landed on a brand-new / just-rebased session without wrapping `/compact` into the handoff prompt. */
export async function completeFreshAcpCompact(input: {
  threadId: string
  turnId: string
  itemId: string
  createdAt?: string
  emitter: { emitAll(drafts: readonly RuntimeEventDraft[]): Promise<void>; flush(): Promise<void> }
  turns: Pick<TurnService, 'finishTurn'>
}): Promise<'completed'> {
  await input.emitter.emitAll([
    {
      kind: 'compaction_completed',
      threadId: input.threadId,
      turnId: input.turnId,
      auto: false,
      summary: FRESH_SESSION_COMPACT_MESSAGE
    },
    {
      kind: 'item_created',
      threadId: input.threadId,
      turnId: input.turnId,
      item: makeAssistantTextItem({
        id: input.itemId,
        threadId: input.threadId,
        turnId: input.turnId,
        text: FRESH_SESSION_COMPACT_MESSAGE,
        status: 'completed',
        ...(input.createdAt ? { createdAt: input.createdAt } : {})
      })
    }
  ])
  await input.emitter.flush()
  await input.turns.finishTurn({ threadId: input.threadId, turnId: input.turnId, status: 'completed' })
  return 'completed'
}
