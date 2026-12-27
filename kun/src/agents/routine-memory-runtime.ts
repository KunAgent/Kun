import { KUN_DEFAULT_AGENT_ID } from '../contracts/agent-identities.js'
import type { RoomRunRecord } from '../contracts/room-runs.js'
import type { ThreadRecord } from '../contracts/threads.js'
import type { Turn } from '../contracts/turns.js'
import { isBoundGmailSensitiveHistory, isBoundGmailSensitiveRoom } from '../gmail/thread-data-state.js'
import { runWithoutTurnMutationFence } from '../manager/turn-mutation-context.js'
import { normalizeCodeProject } from '../memory/agent-memory-scope.js'
import type { RoutineTurnMemory } from '../memory/memory-turn-context.js'
import { MemoryNotFoundError } from '../memory/memory-not-found-error.js'
import { needsRoutineConfirmation, routineStatements } from '../memory/routine-facts.js'
import type { ThreadStore } from '../ports/thread-store.js'
import { roomRunId } from '../rooms/room-run-recording.js'
import type { RoomRuntime } from '../rooms/room-runtime.js'
import type { RoomRequestState, RoomRuntimeDeps } from '../rooms/room-runtime-types.js'
import type { RuntimeEventObserver } from '../services/runtime-event-recorder.js'
import { pathWithin } from '../workbench-bridge/directory.js'
import { agentStableId } from './agent-identity-service.js'
import { frozenAgentMemoryId } from './agent-memory-input.js'
import { codeMemoryRuntime, privateCodeRoom } from './code-memory-access.js'
import { observeRoutineMemory, readRoutineRecords, type RoutineObservation, type RoutineScope } from './routine-memory-store.js'

const defaultRoom = agentStableId('agent-direct', KUN_DEFAULT_AGENT_ID)
const runtime = new WeakMap<ThreadStore, RoomRuntime>()
const ROUTINE_MEMORY_WAIT_MS = 750
const MAX_PENDING_CAPTURES = 4
type Origin = { workspace?: string; privateRoomId?: string; confirmWording?: boolean }

/** Bind both the persisted ThreadStore and its lifecycle-fenced runtime facade. */
export function bindRoutineMemory(rooms: RoomRuntime, stores: readonly ThreadStore[]) {
  for (const store of stores) runtime.set(store, rooms)
  return () => { for (const store of stores) if (runtime.get(store) === rooms) runtime.delete(store) }
}

function ordinaryTurn(turn: Turn) {
  return turn.clientSurface === 'gui' && !turn.admissionPending && !turn.messageSource && !turn.sessionWatch && !turn.imContext &&
    !turn.interruptedResume && !turn.subagentResume && !turn.paperContext && !turn.planBuild && turn.orchestration !== 'graph' &&
    !turn.scheduledFor && !turn.disableUserInput && !turn.guiDesignMode && !turn.guiDesignCanvas && !turn.guiDesignArtifact &&
    !turn.guiExcalidrawCanvas && !turn.guiBlender && !turn.clientRequestId?.startsWith('canvas-browser:')
}

export function ordinaryCode(thread: ThreadRecord, turn: Turn) {
  return ordinaryTurn(turn) && thread.id === turn.threadId && thread.agentSurface === 'code' &&
    (turn.agentSurface ?? thread.agentSurface) === 'code' && thread.mode === 'agent' && (turn.mode ?? thread.mode) === 'agent' &&
    thread.relation === 'primary' && thread.workspaceMode !== 'ade' && !thread.roomContext && !thread.taskWorkspaceId &&
    !thread.ownerExtensionId && !thread.extensionBudget && !thread.executionUnit && !thread.workbenchOrigin && !thread.designProfile &&
    !thread.historyRefId && !thread.forkedFromThreadId && !thread.parentThreadId && !thread.remoteFork && !thread.remoteRewind &&
    !thread.additionalWorkspaces?.length
}

async function authority(rooms: RoomRuntime, origin: Origin, action: 'read' | 'capture') {
  const policy = rooms.deps.routineMemoryPolicy?.()
  if (!policy?.enabled || (origin.privateRoomId !== undefined && origin.privateRoomId !== defaultRoom)) return
  const service = rooms.agentMemory
  let room
  try { room = (await privateCodeRoom(rooms, KUN_DEFAULT_AGENT_ID, defaultRoom)).value }
  catch (error) { if (error instanceof MemoryNotFoundError) return; throw error }
  if (!await service.available(KUN_DEFAULT_AGENT_ID) || !(await rooms.agents.features()).identities) return
  const agent = await rooms.agents.get(KUN_DEFAULT_AGENT_ID)
  if (agent.archivedAt || agent.executor || !(action === 'read' ? agent.memory.readEnabled : agent.memory.captureEnabled)) return
  const { policy: workbench, allowedRoots } = await rooms.workbench.agentScope(agent.id)
  if (workbench.code === 'off') return
  let project = policy.scopes.includes('project') ? normalizeCodeProject(origin.workspace) : undefined
  if (project && (origin.privateRoomId && normalizeCodeProject(room.privateWorkspace) !== project ||
      allowedRoots && !allowedRoots.some(path => pathWithin(path, project!)) ||
      !(await rooms.workbench.directory.get()).codeProjects.some(root => normalizeCodeProject(root) === project) ||
      normalizeCodeProject(await rooms.workbench.resolveDirectory(project)) !== project)) project = undefined
  const user = policy.scopes.includes('user')
  if ((!project && !user) || !service.enabled(KUN_DEFAULT_AGENT_ID)) return
  return { scope: { roomId: room.id, project, user } satisfies RoutineScope, limit: policy.maxInjectedRecords, store: service.store() }
}

function sameScope(a: RoutineScope | undefined, b: RoutineScope) {
  return a?.roomId === b.roomId && a.project === b.project && a.user === b.user
}

async function capture(rooms: RoomRuntime, origin: Origin, observation: RoutineObservation,
  permission?: AbortSignal, sourceCurrent: () => Promise<boolean> = async () => true) {
  if (permission?.aborted) return false
  const statements = routineStatements(observation.body)
  const waitingForConfirmation = !statements.length && needsRoutineConfirmation(observation.body)
  if (!statements.length && !waitingForConfirmation) return false
  const access = await authority(rooms, origin, 'capture')
  if (!access) return false
  const stillCurrent = async () => await sourceCurrent() && sameScope((await authority(rooms, origin, 'capture'))?.scope, access.scope) && !permission?.aborted
  // An explicit but unresolved correction must not fall through to automatic
  // model extraction. There is nothing to store until the user restates it.
  if (waitingForConfirmation) return stillCurrent()
  const handled = await observeRoutineMemory(access.store, access.scope, observation, stillCurrent)
  return handled && routineStatements(observation.body, { standalone: true }).length > 0
}

function codeObservation(thread: ThreadRecord, turn: Turn): RoutineObservation | undefined {
  if (turn.status !== 'completed' || !ordinaryCode(thread, turn) || turn.attachmentIds.length || turn.composerContexts?.length ||
    turn.steering.length || turn.steeringDeliveries?.length) return
  const items = turn.items.filter(item => item.kind === 'user_message')
  if (items.length !== 1) return
  const item = items[0]
  if (item.kind !== 'user_message' || item.role !== 'user' || item.status !== 'completed' || item.threadId !== thread.id ||
    item.turnId !== turn.id || item.messageSource || item.historyRefId || item.sourceHistoryOrder || item.attachmentIds?.length ||
    item.threadAgentSurface && item.threadAgentSurface !== 'code' || item.agentSurface && item.agentSurface !== 'code' ||
    item.workspace && normalizeCodeProject(item.workspace) !== normalizeCodeProject(thread.workspace) ||
    turn.prompt && item.text !== turn.prompt || item.displayText !== undefined && item.displayText !== item.text) return
  return { body: item.text, observedAt: item.createdAt, source: { threadId: thread.id, turnId: turn.id,
    itemId: item.id, locator: `code:${thread.id}/turn:${turn.id}/item:${item.id}` } }
}

/** Capture routine facts; report handled only when no separate task needs extraction. */
export async function captureRoutineCodeTurn(threads: ThreadStore, thread: ThreadRecord, turn: Turn,
  permission = runtime.get(threads)?.deps.routineMemorySignal?.()): Promise<boolean> {
  const rooms = runtime.get(threads)
  if (permission?.aborted || !rooms?.deps.routineMemoryPolicy?.()?.enabled) return false
  const observation = codeObservation(thread, turn)
  if (!observation || await isBoundGmailSensitiveHistory(threads, thread.id, turn.items)) return false
  return capture(rooms, { workspace: thread.workspace }, observation, permission, async () => {
    if (runtime.get(threads) !== rooms) return false
    const live = await (threads.getMetadata?.(thread.id) ?? threads.get(thread.id))
    const settled = live?.turns.find(candidate => candidate.id === turn.id)
    return !!live && !!settled && live.workspace === thread.workspace && settled.status === 'completed' && ordinaryCode(live, settled)
  })
}

export function routineMemoryTurnObserver(threads: ThreadStore): RuntimeEventObserver {
  let pending = 0
  return { async record(event) {
    const rooms = runtime.get(threads)
    if (event.kind !== 'turn_completed' || !event.turnId || !rooms?.deps.routineMemoryPolicy?.()?.enabled || pending >= MAX_PENDING_CAPTURES) return
    const permission = rooms.deps.routineMemorySignal?.()
    pending++
    const captureJob = runWithoutTurnMutationFence(async () => {
      const metadata = await (threads.getMetadata?.(event.threadId) ?? threads.get(event.threadId))
      const turn = metadata?.turns.find(t => t.id === event.turnId)
      if (!metadata || !turn || turn.status !== 'completed' || !ordinaryCode(metadata, turn)) return
      // Hybrid metadata deliberately omits prompt/body. Read at most one
      // complete, bounded window of this turn's durable evidence, not history.
      if (turn.prompt && !routineStatements(turn.prompt).length) return
      if (rooms.deps.sessions.loadDurableItemPage) {
        const options = { turnId: turn.id, maxItems: 64, maxBytes: 65536, durableOnly: true } as const
        const page = await rooms.deps.sessions.loadDurableItemPage(metadata.id, options)
        if (!page.hasMore && !page.nextCursor && !page.content && page.items.length <= options.maxItems &&
            page.itemBytes <= options.maxBytes && page.items.every(item => item.turnId === turn.id && item.threadId === metadata.id)) {
          await captureRoutineCodeTurn(threads, metadata, { ...turn, items: page.items }, permission)
        }
      } else if (!threads.getMetadata) {
        // Legacy stores already returned the full turn above. Never upgrade a
        // metadata-only read to an unbounded history read to recover evidence.
        await captureRoutineCodeTurn(threads, metadata, turn, permission)
      }
    }).catch(() => undefined).finally(() => { pending-- })
    // A degraded Manager may answer later. Never stall Code settlement or
    // permit an unbounded backlog of optional capture jobs.
    await waitForRoutineMemory(captureJob)
  } }
}

async function waitForRoutineMemory<T>(operation: Promise<T>): Promise<T | undefined> {
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    return await Promise.race([operation, new Promise<undefined>(resolve => {
      timer = setTimeout(() => resolve(undefined), ROUTINE_MEMORY_WAIT_MS)
    })])
  } finally { clearTimeout(timer) }
}

/** The room coordinator supplies only host-validated user evidence from a completed direct run. */
export async function captureRoutinePrivate(deps: RoomRuntimeDeps, roomId: string, workspace: string | undefined,
  observation: RoutineObservation, permission = deps.routineMemorySignal?.()) {
  if (permission?.aborted || !deps.agentMemory || !deps.routineMemoryPolicy?.()?.enabled || roomId !== defaultRoom ||
    (!routineStatements(observation.body).length && !needsRoutineConfirmation(observation.body)) ||
    await isBoundGmailSensitiveRoom(deps.threadStore, roomId) ||
    observation.source.threadId && await isBoundGmailSensitiveHistory(deps.threadStore, observation.source.threadId)) return false
  return capture(codeMemoryRuntime(deps.agentMemory), { privateRoomId: roomId, workspace }, observation, permission)
}

async function privateOrigin(rooms: RoomRuntime, thread: ThreadRecord, turn: Turn): Promise<Origin | undefined> {
  const scope = thread.roomContext
  if (scope?.kind !== 'conversation' || scope.participantAgentId !== KUN_DEFAULT_AGENT_ID || scope.roomId !== defaultRoom ||
    scope.lookAround || scope.handoffId || scope.taskId || !turn.clientRequestId || !ordinaryTurn(turn)) return
  const runId = roomRunId(scope.roomId, turn.clientRequestId)
  const run = (await rooms.deps.store.get<RoomRunRecord>('room_run', runId))?.value
  if (!run?.requestId || run.threadId !== thread.id || run.memberId !== scope.memberId || run.phase !== 'conversation' ||
    run.roomId !== scope.roomId || run.participantAgentId !== scope.participantAgentId || run.clientRequestId !== turn.clientRequestId ||
    run.turnId && run.turnId !== turn.id || run.handoffId || run.taskId || !['queued', 'running'].includes(run.status)) return
  const request = (await rooms.deps.store.get<RoomRequestState>('request', run.requestId))?.value
  if (!request || request.privateMemoryDisabled || request.privateRunId !== runId || request.threadId !== thread.id || request.roomId !== scope.roomId ||
    request.privateWorkspace !== thread.workspace || request.privateProtocol !== 'direct-v1' || request.imConnectionId ||
    request.privateContinuation || request.privateReminder || request.privateLookAround || request.privateInboundTrigger ||
    request.handoffReturnId || request.ruleAdoption || request.cancellationRequested || request.sourceMessageId !== run.triggerMessageId ||
    await isBoundGmailSensitiveRoom(rooms.deps.threadStore, scope.roomId)) return
  return { privateRoomId: scope.roomId, workspace: thread.workspace,
    confirmWording: !request.message.attachmentIds.length && needsRoutineConfirmation(request.message.body) }
}

/** Read at the model boundary. Shared facts never become stored user prompt text. */
export async function routineMemoryForTurn(threads: ThreadStore | undefined, thread: ThreadRecord, turn: Turn,
  userText = turn.prompt): Promise<RoutineTurnMemory | undefined> {
  const rooms = threads && runtime.get(threads)
  if (!threads || !rooms?.deps.routineMemoryPolicy?.()?.enabled) return
  const permission = rooms.deps.routineMemorySignal?.()
  const memory = await waitForRoutineMemory(lookupRoutineMemory(rooms, threads, thread, turn, userText))
  return permission?.aborted ? undefined : memory
}

async function lookupRoutineMemory(rooms: RoomRuntime, threads: ThreadStore, thread: ThreadRecord, turn: Turn,
  userText: string): Promise<RoutineTurnMemory | undefined> {
  try {
    const origin = thread.roomContext ? await privateOrigin(rooms, thread, turn) :
      ordinaryCode(thread, turn) ? { workspace: thread.workspace } : undefined
    if (!origin || await isBoundGmailSensitiveHistory(threads, thread.id, turn.items)) return
    const access = await authority(rooms, origin, 'read')
    if (!access) return
    const plainTurn = !turn.attachmentIds.length && !turn.composerContexts?.length && !turn.steering.length && !turn.steeringDeliveries?.length
    const confirm = plainTurn && (origin.privateRoomId ? origin.confirmWording : needsRoutineConfirmation(userText))
    const needsConfirmation = Boolean(confirm && sameScope((await authority(rooms, origin, 'capture'))?.scope, access.scope))
    let records = await readRoutineRecords(access.store, access.scope, access.limit)
    let usedRecords = 0
    let byteBudget = 4000
    if (thread.roomContext) {
      const prior = await rooms.deps.store.get<{ memoryIds?: string[]; routineFactKeys?: string[]; memoryBytes?: number }>(
        'context', frozenAgentMemoryId(thread.id, turn.clientRequestId!))
      if (!prior || prior.roomId !== origin.privateRoomId || !Array.isArray(prior.value.memoryIds) ||
        prior.value.memoryIds.length && !Array.isArray(prior.value.routineFactKeys)) return
      const occupied = new Set(prior.value.routineFactKeys)
      records = records.filter(record => !occupied.has(record.factKey!))
      usedRecords = prior.value.memoryIds.length
      byteBudget -= prior.value.memoryBytes ?? 0
      if (!await privateOrigin(rooms, thread, turn)) return
    }
    const current = await authority(rooms, origin, 'read')
    if (current && sameScope(current.scope, access.scope) && (records.length || needsConfirmation)) {
      return { records, limit: Math.max(0, current.limit - usedRecords), byteBudget, needsConfirmation }
    }
  } catch { return undefined } // Memory cannot block the model or turn authorization failures into data.
}
