import type { ServerRuntime } from '../../server/routes/server-runtime.js'
import type { Room } from '../../contracts/rooms.js'
import type { RoomRequestState } from '../../rooms/room-runtime-types.js'
import type { RoomRunRecord } from '../../contracts/room-runs.js'
import type { WorkboardHostSnapshot, WorkboardSession } from '@kun/remote-protocol'
import { isRemoteCodeAllowed } from '../code/access.js'
import { hasCodeContinuation, snapshotWorkerCards } from '../code/continuation.js'
import { contextGeneration } from '../../agents/agent-lifecycle-state.js'
import { currentAgentConversation } from '../../agents/agent-conversations.js'

const LIMIT = 200
const SUMMARY_LIMIT = 1000
const IDLE_SCAN_BUDGET = 64
// Remember only version stamps for idle rows with nothing to publish. Never
// hold thread documents, message text, or authorization results across polls.
const inactiveByService = new WeakMap<ServerRuntime['threadService'], Map<string, string>>()
const valid = (id: string) => /^[A-Za-z0-9_-]{1,128}$/.test(id)
const timestamp = (value: string | undefined, fallback: number) => value && Number.isFinite(Date.parse(value)) ? Date.parse(value) : fallback

/** Only durable metadata is projected; no session item history or message text is loaded. */
export async function workboardSnapshot(
  runtime: ServerRuntime,
  now = Date.now(),
  attention: Readonly<Record<string, 'completed' | 'failed'>> = {}
): Promise<WorkboardHostSnapshot> {
  const sessions: WorkboardSession[] = []
  const cards = snapshotWorkerCards(runtime.agentDispatchService)
  let complete = true
  const summaries = await runtime.threadService.list({ includeArchived: false, includeSide: false, limit: SUMMARY_LIMIT + 1 })
  if (summaries.length >= SUMMARY_LIMIT) complete = false
  const inactive = inactiveByService.get(runtime.threadService) ?? new Map<string, string>()
  inactiveByService.set(runtime.threadService, inactive)
  const candidates = summaries.slice(0, SUMMARY_LIMIT)
  const priority = (row: typeof summaries[number]) =>
    row.status === 'running' || row.goal?.status === 'active' || row.scheduledTurnCount ? 0 : attention[row.id] ? 1 : 2
  candidates.sort((a, b) => priority(a) - priority(b))
  let scanned = 0
  for (const summary of candidates) {
    const background = priority(summary) === 2
    const version = `${summary.updatedAt}:${summary.latestSeq}:${summary.turnCount}`
    if (background && inactive.get(summary.id) === version) continue
    // Don't let a large history monopolize the service manager. A subsequent
    // poll skips unchanged negatives and resumes coverage; visible rows keep
    // their own budget so old failures can't starve the rest of the scan.
    if (sessions.length >= LIMIT || (background && scanned >= IDLE_SCAN_BUDGET)) { complete = false; break }
    if (!await isRemoteCodeAllowed(runtime, summary)) continue
    if (background) scanned++
    const thread = await runtime.threadService.getMetadata(summary.id)
    if (!thread || !valid(thread.id) || !await isRemoteCodeAllowed(runtime, thread)) continue
    const rememberInactive = () => {
      if (!background || thread.status !== 'idle' || thread.updatedAt !== summary.updatedAt) return
      if (inactive.size >= SUMMARY_LIMIT) inactive.delete(inactive.keys().next().value!)
      inactive.set(summary.id, version)
    }
    let turn = thread.turns.at(-1)
    for (let i = thread.turns.length - 1; i >= 0; i--) {
      const candidate = thread.turns[i]
      if (candidate.status === 'running' || candidate.status === 'queued') {
        turn = candidate
        break
      }
    }
    if (!turn) { rememberInactive(); continue }
    if (!valid(turn.id)) continue
    let active = ['running', 'queued'].includes(turn.status) || thread.goal?.status === 'active'
    const updatedAt = timestamp(turn.finishedAt ?? turn.startedAt ?? thread.updatedAt, now)
    if (!active && turn.status === 'completed') {
      // Check before the age cutoff: a worker may outlive the ten-minute display window.
      try { active = await hasCodeContinuation(runtime, thread, turn.id, cards) }
      catch { complete = false; continue }
    }
    const approval = runtime.approvalGate.pending(thread.id).some(gate => gate.turnId === turn.id) && turn.approvalReviewer !== 'agent'
    const input = runtime.userInputGate.pending(thread.id).some(gate => gate.turnId === turn.id)
    const phase = turn.status === 'failed' ? 'failed' : active ? approval ? 'approval' : input ? 'input' : 'running' :
      turn.status === 'completed' ? 'completed' : 'stopped'
    const unread = ['completed', 'failed'].includes(phase) && attention[thread.id] === phase
    if (!active && turn.status !== 'failed' && !unread && updatedAt < now - 600000) {
      rememberInactive()
      continue
    }
    if (background) scanned--
    sessions.push({
      id: thread.id,
      kind: 'code',
      runId: turn.id,
      phase,
      updatedAt,
      ...(['completed', 'failed'].includes(phase) ? { unread } : {})
    })
  }
  if (runtime.rooms) {
    const rooms = runtime.rooms
    const conversations = await rooms.deps.store.list<Room>('room', { limit: 201 })
    if (conversations.length > 200) complete = false
    for (const row of conversations.slice(0, 200)) {
      const room = row.value
      if (room.conversationKind !== 'user_agent' || room.deletedAt) continue
      const agentId = room.members[0]?.participantAgentId
      if (!agentId || !valid(agentId)) continue
      const agent = await rooms.agents.active(agentId).catch(() => null)
      if (!agent || (await currentAgentConversation(rooms.agents, agentId))?.id !== room.id) continue
      const rows = await rooms.deps.store.list<RoomRequestState>('request', { roomId: room.id, order: 'desc', limit: 201 })
      if (rows.length > 200) complete = false
      const visible = rows.filter(value => value.value.privateProtocol && !value.value.steer &&
        (contextGeneration(value.value.roomSnapshot) === contextGeneration(room) || value.value.cancellationRequested))
      const request = visible.find(value => value.value.status === 'recovery_required') ??
        visible.find(value => ['running', 'stopping'].includes(value.value.status)) ??
        [...visible].reverse().find(value => value.value.status === 'pending') ?? visible[0]
      if (!request || !valid(request.id)) continue
      const value = request.value
      const active = ['running', 'pending', 'stopping'].includes(value.status)
      const updatedAt = timestamp(value.roomSnapshot.updatedAt, now)
      // For terminal requests use their durable row timestamp, not a new poll time.
      const run = value.privateRunId ? await rooms.deps.store.get<RoomRunRecord>('room_run', value.privateRunId) : null
      const endedAt = timestamp(run?.value.endedAt, updatedAt)
      if (!active && !['recovery_required', 'failed'].includes(value.status) && endedAt < now - 600000) continue
      const gates = rooms.deps.approvals.pending(value.threadId).filter(gate => !value.turnId || gate.turnId === value.turnId)
      const gateThread = gates.length ? await runtime.threadService.getMetadata(value.threadId) : null
      const approval = gates.some(gate => gateThread?.turns.find(turn => turn.id === gate.turnId)?.approvalReviewer !== 'agent')
      const input = rooms.deps.inputs.pending(value.threadId).some(gate => !value.turnId || gate.turnId === value.turnId)
      const phase = value.status === 'recovery_required' ? 'failed' : active ? approval ? 'approval' : input ? 'input' : 'running' :
        value.status === 'failed' && value.failureAcknowledgedRevision === undefined ? 'failed' : value.status === 'completed' ? 'completed' : 'stopped'
      sessions.push({ id: agentId, kind: 'agent', runId: request.id, phase, updatedAt: active ? updatedAt : endedAt })
    }
  }
  // An incomplete inventory must never be interpreted as "all finished".
  if (sessions.length > LIMIT) complete = false
  sessions.sort((a, b) =>
    Number(['completed', 'stopped'].includes(a.phase) && a.unread !== true) -
      Number(['completed', 'stopped'].includes(b.phase) && b.unread !== true) || b.updatedAt - a.updatedAt)
  const unique = [...new Map(sessions.map(session => [session.kind + ':' + session.id, session])).values()]
  const result: WorkboardHostSnapshot = { schemaVersion: 2, observedAt: now, complete, sessions: unique.slice(0, LIMIT) }
  // Leave space for JSONB's whitespace and the publisher envelope at the API boundary.
  while (Buffer.byteLength(JSON.stringify(result)) > 56000) { result.sessions.pop(); result.complete = false }
  return result
}
