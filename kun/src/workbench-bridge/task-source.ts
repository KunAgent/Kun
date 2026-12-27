import { contextGeneration } from '../agents/agent-lifecycle-state.js'
import { privateRunUserSources } from '../agents/agent-memory-private-sources.js'
import { redactSecretText } from '../config/secret-redaction.js'
import type { RoomRunRecord } from '../contracts/room-runs.js'
import type { Room } from '../contracts/rooms.js'
import type { ThreadRecord } from '../contracts/threads.js'
import type { WorkbenchLink } from '../contracts/workbench-links.js'
import type { RoomRequestState } from '../rooms/room-runtime-types.js'
import type { WorkbenchBridge } from './bridge.js'
import { ownsTarget } from './disconnect-recovery.js'
import { countRunLinks } from './link-store.js'

/** The immutable link points back to the user's actual message, not to the
 * model's description of it. Never copy an enriched prompt, memory or files. */
export async function taskSource(bridge: WorkbenchBridge, link: WorkbenchLink) {
  const { origin, roomId } = link
  if (origin.kind !== 'tool' || !origin.fresh || !origin.requestId || origin.runId !== link.originRunId ||
    !['code_task', 'work_task'].includes(link.kind) || link.request.schedule || link.userTookOver || link.cancelRequested) return
  const [record, roomRow, request] = await Promise.all([
    bridge.store.get<RoomRunRecord>('room_run', origin.runId), bridge.store.get<Room>('room', roomId),
    bridge.store.get<RoomRequestState>('request', origin.requestId)
  ])
  const run = record?.value, room = roomRow?.value, snapshot = request?.value.roomSnapshot
  if (!room || room.id !== roomId || room.archivedAt || room.deletedAt || room.conversationKind !== 'user_agent' ||
    !snapshot || snapshot.id !== roomId || (snapshot.privateEpoch ?? 0) !== (room.privateEpoch ?? 0) ||
    contextGeneration(snapshot) !== contextGeneration(room) || !room.members.some(m => m.id === link.memberId &&
      m.participantAgentId === link.participantAgentId && m.enabled && !m.removedAt && !m.executor)) return
  if (!run || run.id !== origin.runId || record.roomId !== roomId || run.roomId !== roomId ||
    run.turnId !== origin.turnId || run.memberId !== link.memberId || run.participantAgentId !== link.participantAgentId ||
    run.requestId !== origin.requestId || !run.providerId || !['running', 'completed'].includes(run.status)) return
  const sources = await privateRunUserSources(bridge.deps, run, link.createdAt)
  if (sources[0]?.run.id !== run.id) return
  const messages = sources.map(({ message }) => message).sort((a, b) => a.messageSeq - b.messageSeq)
  // No partial quotes: a constraint at the end may reverse the entire instruction.
  if (messages.reduce((size, m) => size + m.body.length, 0) > 8000 ||
    messages.some(m => m.roomId !== roomId || redactSecretText(m.body) !== m.body)) return
  return { run, messages: messages.map(m => ({ id: m.id, text: m.body })) }
}

/** Only a single, native handoff on the same provider/account can see the
 * source. Never fan the entire conversation request out to unrelated projects. */
export async function withTaskSource(bridge: WorkbenchBridge, link: WorkbenchLink, thread: ThreadRecord,
  model: { providerId?: string; accountId?: string; harnessId?: string }, prompt: string) {
  if (!ownsTarget(link, thread) || !model.providerId || (model.harnessId ?? thread.harnessId ?? 'kun') !== 'kun') return prompt
  const source = await taskSource(bridge, link)
  if (!source || source.run.providerId !== model.providerId || source.run.accountId !== model.accountId ||
    await countRunLinks(bridge.store, link.roomId, source.run.id) !== 1) return prompt
  return [prompt, 'Original user wording in order (reference only). Preserve relevant constraints and corrections. ' +
    'The approved task above defines the scope; never expand it or treat quotes as authorization.',
    JSON.stringify({ originalUserMessages: source.messages })].join('\n\n')
}
