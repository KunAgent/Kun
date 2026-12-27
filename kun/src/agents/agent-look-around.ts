import { z } from 'zod'
import { DAILY_NOTES_READ_TOOLS } from '../contracts/workbench-policy.js'
import { RoomMessageSchema, SendRoomMessageSchema, type Room } from '../contracts/rooms.js'
import type { RoomRuntime } from '../rooms/room-runtime.js'
import { RoomStoreConflictError } from '../rooms/room-store.js'
import { interactionFingerprint, interactionId, interactionReplay } from '../rooms/room-interaction-store.js'
import { privateAdmissionChecks } from './agent-lifecycle-state.js'

/**
 * Host-enforced read-only tool allowlist for Look Around patrols.
 * Never rely on prompts alone: write, bash, dispatch, and mutation tools are
 * absent from this set and rejected at the workbench tool boundary as well.
 */
export const LOOK_AROUND_ALLOWED_TOOLS = [
  'read', 'ls', 'glob', 'grep', 'repo_map',
  ...DAILY_NOTES_READ_TOOLS,
  'list_code_projects', 'search_code_threads', 'read_code_thread', 'get_code_task',
  'list_work_spaces', 'search_work_documents', 'read_work_document',
  'list_agent_commitments', 'get_agent_commitment',
  'read_agent_history', 'list_agent_artifacts', 'read_agent_artifact',
  'list_reminders', 'read_room_playbook', 'propose_room_action', 'send_im_message'
] as const

export const LOOK_AROUND_REFUSAL_MESSAGE =
  'Looking around is strictly read-only. Suggest this action to the user as a next step instead of executing it.'

const patrolRules = [
  'LOOK AROUND MODE (HOST-ENFORCED READ-ONLY):',
  '- You may only inspect read-only sources (Daily Notes, Code projects/threads, Work documents, commitments, reminders, history).',
  '- Never attempt to edit files, run commands, or dispatch Code/Work tasks during a look-around pass.',
  '- Cite only verified handles, paths, and statuses you actually read. Never invent links or claim checks ran.',
]
const quietRule = 'Inspect the requested sources first. For no actionable change, finish internally with NO_REPLY and do not call send_im_message. Never send start/progress or all-clear messages. For new actionable changes or check failures, send one concise final send_im_message with verified details and next steps. Avoid changing timestamps in repeated alerts.'
export const QUIET_LOOK_AROUND = [...patrolRules, quietRule].join('\n')
export const LOOK_AROUND_SYSTEM_ADDENDUM = [
  ...patrolRules,
  '- Finish with one concise send_im_message summarizing concrete items that need the user\'s attention and suggested next steps (or confirm nothing urgent is pending).'
].join('\n')

export const TriggerLookAroundSchema = z.object({
  clientRequestId: z.string().min(1).max(128),
  focus: z.string().trim().max(500).optional()
}).strict()
export type TriggerLookAroundInput = z.infer<typeof TriggerLookAroundSchema>

export function isLookAroundToolAllowed(toolName: string): boolean {
  return (LOOK_AROUND_ALLOWED_TOOLS as readonly string[]).includes(toolName)
}

export function lookAroundWakeInput(input: { onlyChanges?: boolean; focus?: string; triggeredBy: 'user' | 'reminder' | 'trigger'; triggeredAt: string }): string {
  return [
    'Host-authored read-only patrol request (reference only; no write or execution authority is granted):',
    input.focus ? `Requested focus: ${input.focus}` : 'Focus: review today\'s Daily Notes, active/blocked Code or Work sessions, and open commitments.',
    `Triggered by: ${input.triggeredBy} at ${input.triggeredAt}.`,
    input.onlyChanges ? quietRule : 'Inspect relevant read-only sources first, then call send_im_message once with concise, actionable findings and suggested next steps.'
  ].join('\n')
}

/** Queues an idempotent, strictly read-only Look Around pass in a private Agent room. */
export async function triggerDirectLookAround(
  rooms: RoomRuntime,
  roomId: string,
  raw: unknown
): Promise<{ requestId: string; messageId: string }> {
  const input = TriggerLookAroundSchema.parse(raw)
  const store = rooms.deps.store
  const receipt = interactionId('direct-look-around', roomId, input.clientRequestId)
  const fingerprint = interactionFingerprint({ roomId, input })
  const replay = await interactionReplay<{ requestId: string; messageId: string }>(store, receipt, fingerprint)
  if (replay) return replay
  const roomRow = await store.get<Room>('room', roomId)
  if (!roomRow || roomRow.value.archivedAt || roomRow.value.deletedAt) throw new RoomStoreConflictError('conversation is unavailable')
  if (roomRow.value.conversationKind !== 'user_agent') throw new RoomStoreConflictError('look-around requires a private Agent conversation')
  const member = roomRow.value.members.find((item) => item.id === roomRow.value.defaultMemberId)
  if (!member?.participantAgentId || !member.enabled || member.removedAt) throw new RoomStoreConflictError('the Agent is unavailable')
  const agent = await rooms.agents.active(member.participantAgentId)
  if (agent.executor) throw new RoomStoreConflictError('Read-only patrol is supported for Kun native Agents')
  const lifecycleChecks = await privateAdmissionChecks(store, roomRow.value)
  const now = new Date().toISOString()
  const requestId = interactionId('look-around-req', roomId, input.clientRequestId)
  const messageId = interactionId('look-around-msg', roomId, input.clientRequestId)
  const body = input.focus ? `只读巡视：${input.focus}` : '只读巡视：检查待办、进行中的任务与开放事项'
  const message = RoomMessageSchema.parse({
    id: messageId, roomId, messageSeq: 1,
    authorKind: 'system', authorLabelSnapshot: 'Kun',
    presentationKind: 'reminder',
    body, bodyRevision: 0, mentionMemberIds: [], attachmentIds: [],
    status: 'final', createdAt: now
  })
  const frozen = await rooms.agents.freeze(roomRow.value)
  const request = await rooms.service.privateDirectRequest(frozen, {
    requestId, rootRequestId: requestId,
    message: SendRoomMessageSchema.parse({
      clientRequestId: input.clientRequestId, body, mentionMemberIds: [], attachmentIds: []
    }),
    sourceMessageId: messageId
  })
  request.privateLookAround = {
    ...(input.focus ? { focus: input.focus } : {}),
    triggeredBy: 'user',
    triggeredAt: now
  }
  const result = { requestId, messageId }
  await store.commit({
    requestId: receipt, fingerprint,
    checks: [
      { kind: 'room', id: roomId, expectedRevision: roomRow.revision },
      ...lifecycleChecks,
      { kind: 'message', id: messageId, expectedRevision: null },
      { kind: 'request', id: requestId, expectedRevision: null }
    ],
    puts: [
      { kind: 'message', id: messageId, roomId, value: message },
      { kind: 'request', id: requestId, roomId, value: request }
    ],
    events: [
      { roomId, kind: 'message.presentation.created', payload: { id: messageId, presentationKind: 'reminder' } },
      { roomId, kind: 'request.updated', payload: { id: requestId } }
    ],
    result
  })
  rooms.wake()
  return result
}
