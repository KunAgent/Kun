import { contextGeneration } from './agent-lifecycle-state.js'
import { z } from 'zod'
import { stopDirectRequest } from './agent-direct-cancellation.js'
import { privateExecutionBinding } from './agent-direct-execution.js'
import { legacyAgentFiles } from './agent-legacy-files.js'
import { AgentArtifactQuery } from '../contracts/agent-artifacts.js'
import { artifactReference } from './agent-artifact-library.js'
import { freezeAgentPermissions } from './agent-permission-snapshot.js'
import { realpath, stat } from 'node:fs/promises'
import { relative, isAbsolute, sep } from 'node:path'
import { randomUUID } from 'node:crypto'
import type { RoomRuntime } from '../rooms/room-runtime.js'
import type { Room } from '../contracts/rooms.js'
import type { RoomRequestState } from '../rooms/room-runtime-types.js'
import type { RoomRunRecord } from '../contracts/room-runs.js'
import { RoomStoreConflictError } from '../rooms/room-store.js'
import { roomFingerprint } from '../rooms/room-service.js'
import { agentWorkspace } from './agent-direct-runner.js'
import { agentStableId } from './agent-identity-service.js'
import { clearDirectMailHold, isBackgroundPrivateRequest, readDirectMailHold } from './agent-direct-mail-hold.js'
import { prepareDirectQueuedCarry } from './agent-direct-queued-carry.js'
import { directRecovery } from './agent-direct-recovery.js'

export async function privateWorkspace(rooms: RoomRuntime, room: Room) {
  if (room.conversationKind !== 'user_agent') throw new Error('Private conversation required')
  const agentId = room.members[0].participantAgentId!
  const candidate = room.privateWorkspace ?? agentWorkspace(rooms.deps.dataDir, agentId)
  const path = await realpath(candidate).catch(() => candidate)
  return { path, id: agentStableId('private-workspace', room.id, path) }
}
export async function directActivity(rooms: RoomRuntime, roomId: string) {
  const room = await rooms.service.get(roomId)
  const rows = await rooms.deps.store.list<RoomRequestState>('request', { roomId, limit: 20 })
  const activeRows = await rooms.deps.store.list<RoomRequestState>('request', { roomId, status: ['running', 'pending', 'stopping', 'recovery_required'], order: 'asc', limit: 1000 })
  const requestSummary = (row: typeof rows[number]) => ({ id: row.id, revision: row.revision, status: row.value.status,
    runId: row.value.privateRunId, threadId: row.value.turnId ? row.value.threadId : undefined, turnId: row.value.turnId,
    clientRequestId: row.value.message.clientRequestId, steer: row.value.steer, error: row.value.error,
    failureAcknowledged: row.value.status === 'failed' && row.value.failureAcknowledgedRevision === row.revision })
  const requests = rows.filter((row) => row.value.privateProtocol).map(requestSummary)
  const activeRow = activeRows.find((row) => row.value.privateProtocol &&
    (contextGeneration(row.value.roomSnapshot) === contextGeneration(room) || row.value.cancellationRequested))
  const active = activeRow ? requestSummary(activeRow) : undefined
  const run = activeRow?.value.privateRunId
    ? await rooms.deps.store.get<RoomRunRecord>('room_run', activeRow.value.privateRunId) : null
  const items = active?.threadId && active?.turnId && rooms.deps.sessions.loadItemPage
    ? (await rooms.deps.sessions.loadItemPage(active.threadId, { turnId: active.turnId,
        maxItems: 32, maxBytes: 16_384 })).items : []
  const settledCalls = new Set(items.filter((item) => item.kind === 'tool_result').map((item) => item.callId))
  const runningTool = [...items].reverse().find((item) => item.kind === 'tool_call' && !settledCalls.has(item.callId))
  const toolName = runningTool?.kind === 'tool_call' ? runningTool.toolName : ''
  const lastActivityAt = items.at(-1)?.finishedAt ?? items.at(-1)?.createdAt ?? run?.value.startedAt
  const workKind = /^(read|ls|glob|grep|repo_map|fast_context|web_fetch|paper_details)$/i.test(toolName) ? 'reading'
    : /search|find|paper_citations|paper_search/i.test(toolName) ? 'searching'
      : /bash|shell|exec|command|write|edit|patch/i.test(toolName) ? 'command' : 'waiting_model'
  const activity = active ? {
    kind: active.status === 'pending' ? 'queued' : active.status === 'stopping' ? 'stopping' :
      active.status === 'recovery_required' ? 'failed' :
        rooms.deps.approvals.pending(active.threadId ?? '').length || rooms.deps.inputs.pending(active.threadId ?? '').length
          ? 'waiting_user' : workKind,
    startedAt: runningTool?.createdAt ?? (workKind === 'waiting_model' ? lastActivityAt : undefined) ??
      run?.value.startedAt ?? run?.value.createdAt,
    lastActivityAt,
    firstVisibleAt: run?.value.firstVisibleAt, lastVisibleAt: run?.value.lastVisibleAt
  } : undefined
  const workspace = await privateWorkspace(rooms, room)
  const cancellingSteer = activeRows.some((row) => row.value.steer?.targetRunId === activeRow?.value.privateRunId &&
    (row.value.cancellationRequested || row.value.status === 'stopping'))
  const execution = cancellingSteer ? undefined : await privateExecutionBinding(rooms, room, activeRow)
  const hold = await readDirectMailHold(rooms.deps.store, roomId)
  const heldCount = hold
    ? activeRows.filter((row) => row.value.privateProtocol && row.value.status === 'pending' &&
      !row.value.admissionAttempted && !row.value.turnId && isBackgroundPrivateRequest(row.value)).length
    : 0
  // A merged request already folded into the running reply is not queued work.
  const recovery = !activeRows.length && await directRecovery(rooms, room, rows[0]?.value)
  return { requests, active, activity, ...(execution ? { execution } : {}),
    ...(recovery ? { recovery: { ...recovery, readyAt: hold ? Math.max(recovery.readyAt, Date.parse(hold.until)) : recovery.readyAt } } : {}),
    ...(hold ? { rateLimitHold: { until: hold.until, reason: hold.reason, waitReason: hold.waitReason, heldCount } } : {}),
    pendingCount: activeRows.filter((row) => row.value.privateProtocol && !row.value.steer).length, workspace,
    approvals: active?.threadId ? rooms.deps.approvals.pending(active.threadId) : [],
    userInputs: active?.threadId ? rooms.deps.inputs.pending(active.threadId) : [] }
}
export async function resumeDirectMailHold(rooms: RoomRuntime, roomId: string) {
  await rooms.service.get(roomId)
  const cleared = await clearDirectMailHold(rooms.deps.store, roomId)
  if (cleared) rooms.wake()
  return { cleared }
}
export async function validateDirectWorkspace(dataDir: string, path: string, allowedRoots?: string[]) {
  const workspace = await realpath(path)
  if (!(await stat(workspace)).isDirectory()) throw new Error('Choose an existing directory')
  if (allowedRoots && !allowedRoots.includes(workspace)) throw new Error("Project is outside this Agent's allowed directories")
  const rel = relative(await realpath(dataDir), workspace)
  if (!isAbsolute(rel) && rel !== '..' && !rel.startsWith('..' + sep)) throw new Error('Select a project outside Kun private data')
  return workspace
}

export async function updateDirectWorkspace(rooms: RoomRuntime, roomId: string, input: {
  clientRequestId: string; expectedRevision: number; action: 'workspace' | 'reset'; path?: string | null
}) {
  const store = rooms.deps.store, key = 'private-context:' + input.clientRequestId, hash = roomFingerprint(input)
  const old = await store.getRequest(key)
  if (old) { if (old.fingerprint !== hash) throw new RoomStoreConflictError('context request changed'); return rooms.service.get(roomId) }
  const room = await rooms.service.get(roomId)
  if (room.conversationKind !== 'user_agent') throw new Error('Private conversation required')
  let workspace = room.privateWorkspace
  if (input.action === 'workspace') {
    const agent = await rooms.agents.active(room.members[0].participantAgentId!)
    workspace = input.path ? await validateDirectWorkspace(rooms.deps.dataDir, input.path, agent.allowedRepositoryRoots) : undefined
  }
  const nextRoom = {
    ...room, privateWorkspace: workspace,
    privateEpoch: (room.privateEpoch ?? 0) + 1, revision: room.revision + 1, updatedAt: new Date().toISOString()
  }
  const carry = await prepareDirectQueuedCarry({
    store, roomId, nextRoom, reason: input.action
  })
  await store.commit({ requestId: key, fingerprint: hash,
    checks: [{ kind: 'room', id: roomId, expectedRevision: input.expectedRevision }, ...carry.checks],
    puts: [{ kind: 'room', id: roomId, roomId, value: nextRoom }, ...carry.puts],
    events: [{ roomId, kind: 'room.updated', payload: { id: roomId } }, ...carry.events] })
  // The epoch bump invalidates pending continuations and carries pending user messages forward.
  rooms.wake()
  return rooms.service.get(roomId)
}
export async function controlDirectRequest(rooms: RoomRuntime, roomId: string, requestId: string,
  input: { action: 'stop' | 'retry'; clientRequestId: string; expectedRevision: number }) {
  if (input.action === 'stop') return stopDirectRequest(rooms, roomId, requestId, { ...input, action: 'stop' })
  const store = rooms.deps.store, key = 'private-control:' + input.clientRequestId, fingerprint = roomFingerprint(input)
  const prior = await store.getRequest(key)
  if (prior) { if (prior.fingerprint !== fingerprint) throw new RoomStoreConflictError('request changed'); return prior.result }
  const row = await store.get<RoomRequestState>('request', requestId)
  if (!row || row.roomId !== roomId || !row.value.privateProtocol) throw new Error('Private request not found')
  const value = row.value
  const thread = await rooms.deps.threads.getMetadata(value.threadId)
  const turn = thread?.turns.find((turn) => turn.clientRequestId === 'private-' + value.id + '-' + (value.stepAttempt ?? 0))
  if (!['failed', 'cancelled'].includes(value.status) || value.admissionAttempted && (!turn || ['queued', 'running'].includes(turn.status))) throw new RoomStoreConflictError('Reconcile the original execution before retrying')
  const currentRoom = await rooms.service.get(roomId)
  const id = 'request-' + randomUUID(), snapshot = await rooms.agents.freeze({ ...value.roomSnapshot,
    privateModelRef: currentRoom.privateModelRef, privateReasoningEffort: currentRoom.privateReasoningEffort,
    privateExecutorModel: currentRoom.privateExecutorModel,
    privateExecutionPolicy: currentRoom.privateExecutionPolicy })
  await freezeAgentPermissions(rooms.agents, snapshot)
  const request: RoomRequestState = { privateModel: await rooms.service.directBinding(snapshot), clientSurface: value.clientSurface, imConnectionId: value.imConnectionId, id, roomId, privateProtocol: 'direct-v1', status: 'pending', rootRequestId: id,
    ...((value.privateMemoryDisabled || !rooms.agentMemory.enabled(snapshot.members[0]?.participantAgentId)) && { privateMemoryDisabled: true }),
    sourceMessageId: value.sourceMessageId, roomSnapshot: snapshot, message: value.message, threadId: 'private-pending-' + id }
  await store.commit({ requestId: key, fingerprint, checks: [{ kind: 'request', id: requestId, expectedRevision: input.expectedRevision },
    { kind: 'request', id, expectedRevision: null }], puts: [{ kind: 'request', id, roomId, value: request }],
    events: [{ roomId, kind: 'request.updated', payload: { id } }], result: { id } })
  rooms.wake()
  return { accepted: true }
}
export async function directFiles(rooms: RoomRuntime, roomId: string, raw: unknown = {}) {
  const room = await rooms.service.get(roomId), workspace = await privateWorkspace(rooms, room)
  const { legacy_cursor: legacyCursor, ...input } = AgentArtifactQuery.extend({
    legacy_cursor: z.string().min(1).max(8192).optional()
  }).strict().parse(raw)
  if (legacyCursor) return legacyAgentFiles(rooms.deps.store, roomId, workspace, legacyCursor, input.search, input.limit)
  const libraryPage = await rooms.artifactLibrary.list(room.members[0].participantAgentId!, input)
  const files = libraryPage.artifacts.map(artifactReference)
  // The legacy inventory has a separate bounded cursor. Older nested references
  // and root files remain reachable; existing paths never masquerade as snapshots.
  if (libraryPage.nextCursor || input.archived === 'true') return { files, nextCursor: libraryPage.nextCursor }
  if (input.cursor) return { files, nextLegacyCursor: 'start' }
  const legacy = await legacyAgentFiles(rooms.deps.store, roomId, workspace, 'start', input.search, input.limit)
  return { files: [...files, ...legacy.files], nextLegacyCursor: legacy.nextLegacyCursor }
}
