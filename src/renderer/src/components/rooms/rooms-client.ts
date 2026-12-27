import type { RoomApprovalView } from '@shared/room-approval-presentation'
import type {
  CreateRoomRequest,
  Room,
  RoomDelivery,
  RoomMessage,
  RoomReview,
  RoomRequestOutcome,
  RoomAgreementContext,
  RoomTask,
  RoomPeerTopicSummary,
  RoomTaskAction,
  SendRoomMessage,
  RoomProposalEntry,
  RoomProposalResultRef,
  RoomReminderEntry
} from '@shared/rooms-api'
import { rendererRuntimeClient } from '../../agent/runtime-client'
export type { RoomListEntry } from '@shared/rooms-api'
import type { RoomListEntry } from '@shared/rooms-api'

export class RoomHttpError extends Error {
  constructor(
    message: string,
    readonly status: number
  ) {
    super(message)
  }
}

export type RoomInput = Omit<CreateRoomRequest, 'clientRequestId'>
export type RoomRepositoryInput = NonNullable<RoomInput['repositories']>[number]
export type RoomPatch = Omit<Partial<RoomInput>, 'avatar'> & {
  project?: Room['project']
  pinned?: boolean
  archived?: boolean
  deleted?: boolean
  avatar?: RoomInput['avatar'] | null
}
export type RoomTaskDetail = {
  approvals?: RoomApprovalView[]
  userInputs?: RoomUserInput[]
  task: RoomTask
  controlThreadId?: string
  delivery?: RoomDelivery
  workspace?: { path: string; branch?: string }
  diff?: string
  reviews: RoomReview[]
  agreements?: RoomAgreementContext
}
export type RoomUserInput = {
  id: string
  prompt: string
  questions: Array<{
    id: string
    question: string
    options: Array<{ label: string; description: string; recommended?: boolean }>
    selectionMode?: 'single' | 'multiple'
    minSelections?: number
    maxSelections?: number
  }>
}
export type RoomPreset = {
  id: string
  name: string
  description?: string
  model?: string
  providerId?: string
  toolPolicy?: string
  allowedTools?: string[]
  blockedTools?: string[]
  blockedMcpServers?: string[]
  blockedSkills?: string[]
  skillsEnabled?: boolean
  available?: boolean
  reason?: string
}
export type RoomPresetCatalog = {
  presets: RoomPreset[]
  defaultModel?: { model: string; providerId?: string }
  unsupportedProviderIds?: string[]
}
export type RoomRequestEntry = {
  id: string
  revision: number
  status: string
  sourceMessageId: string
  message: { body: string }
  error?: string
  outcome?: RoomRequestOutcome
  clarification?: string
  contextState?: 'compressing' | 'ready'
  outcomeInitializing?: boolean
}
export type RoomRule = {
  id: string
  messageId: string
  body: string
  version: number
  active?: boolean
  revision?: number
}
export type RoomPage<T> = { nextCursor?: string | null } & T

export const roomPath = (id: string): string =>
  `/v1/rooms/${encodeURIComponent(id)}`
export const roomTaskPath = (task: Pick<RoomTask, 'roomId' | 'id'>): string =>
  `${roomPath(task.roomId)}/tasks/${encodeURIComponent(task.id)}`
export const roomRequestId = (): string => crypto.randomUUID()

export async function roomsRequest<T>(
  path: string,
  method = 'GET',
  body?: unknown,
  signal?: AbortSignal
): Promise<T> {
  const result = await rendererRuntimeClient.runtimeRequest(
    path,
    method,
    body === undefined ? undefined : JSON.stringify(body),
    { signal, priority: method === 'GET' ? 'background' : 'foreground' }
  )
  let value: { error?: { message?: string } | string; message?: string } = {}
  try {
    value = JSON.parse(result.body)
  } catch {
    throw new Error(`Invalid Rooms response (${result.status})`)
  }
  if (!result.ok) {
    throw new RoomHttpError(
      typeof value.error === 'string'
        ? value.error
        : (value.error?.message ??
            value.message ??
            `Rooms request failed (${result.status})`),
      result.status
    )
  }
  return value as T
}

export const roomsClient = {
  list: (
    archived: boolean,
    cursor?: string,
    signal?: AbortSignal,
    search = '',
    filters?: { conversationKind?: 'group' | 'user_agent' | 'agent_agent'; unreadOnly?: boolean; attentionOnly?: boolean; repositoryRoot?: string; ids?: string[] }
  ) =>
    roomsRequest<RoomPage<{ rooms: RoomListEntry[] }>>(
      `/v1/rooms?limit=50&archived_only=${archived}&search=${encodeURIComponent(search)}${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}${filters?.conversationKind && filters.conversationKind !== 'group' ? '&conversation_kind=' + filters.conversationKind : ''}${filters?.unreadOnly ? '&unread_only=true' : ''}${filters?.attentionOnly ? '&attention_only=true' : ''}${filters?.repositoryRoot ? '&repository_root=' + encodeURIComponent(filters.repositoryRoot) : ''}${filters?.ids ? '&room_ids=' + encodeURIComponent(filters.ids.join(',')) : ''}`,
      'GET',
      undefined,
      signal
    ),
  get: (id: string, signal?: AbortSignal) =>
    roomsRequest<{ room: Room }>(roomPath(id), 'GET', undefined, signal),
  create: (input: RoomInput, clientRequestId: string) =>
    roomsRequest<{ room: Room }>('/v1/rooms', 'POST', {
      ...input,
      clientRequestId
    }),
  update: (room: Room, patch: RoomPatch, clientRequestId = roomRequestId()) =>
    roomsRequest<{ room: Room }>(roomPath(room.id), 'PATCH', {
      ...patch,
      expectedRevision: room.revision,
      clientRequestId
    }),
  messages: (id: string, cursor?: string, signal?: AbortSignal) =>
    roomsRequest<RoomPage<{ messages: RoomMessage[] }>>(
      `${roomPath(id)}/messages?limit=50${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`,
      'GET',
      undefined,
      signal
    ),
  topics: (id: string, cursor?: string, signal?: AbortSignal) =>
    roomsRequest<RoomPage<{ topics: RoomPeerTopicSummary[] }>>(
      `${roomPath(id)}/topics?limit=50${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`,
      'GET',
      undefined,
      signal
    ),
  stopTopic: (topic: RoomPeerTopicSummary, clientRequestId: string) =>
    roomsRequest<{ topic: RoomPeerTopicSummary }>(
      `${roomPath(topic.roomId)}/topics/${encodeURIComponent(topic.rootRequestId)}/stop`,
      'POST',
      { expectedRevision: topic.revision, clientRequestId }
    ),
  send: (id: string, input: SendRoomMessage) =>
    roomsRequest<{ message: RoomMessage }>(
      `${roomPath(id)}/messages`,
      'POST',
      input
    ),
  tasks: (
    id: string,
    signal?: AbortSignal,
    cursor?: string,
    filters?: { status?: string; memberId?: string; repositoryId?: string }
  ) =>
    roomsRequest<RoomPage<{ tasks: RoomTask[] }>>(
      `${roomPath(id)}/tasks?limit=50${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}${filters?.status ? `&status=${encodeURIComponent(filters.status)}` : ''}${filters?.memberId ? `&member_id=${encodeURIComponent(filters.memberId)}` : ''}${filters?.repositoryId ? `&repository_id=${encodeURIComponent(filters.repositoryId)}` : ''}`,
      'GET',
      undefined,
      signal
    ),
  task: (id: string, taskId: string, signal?: AbortSignal) =>
    roomsRequest<RoomTaskDetail>(
      `${roomPath(id)}/tasks/${encodeURIComponent(taskId)}?include_diff=false`,
      'GET',
      undefined,
      signal
    ),
  act: (task: RoomTask, action: RoomTaskAction, clientRequestId: string) =>
    roomsRequest<RoomTaskDetail>(
      `${roomPath(task.roomId)}/tasks/${encodeURIComponent(task.id)}/${action}`,
      'POST',
      { expectedRevision: task.revision, clientRequestId }
    ),
  presets: () => roomsRequest<RoomPresetCatalog>('/v1/rooms/presets'),
  rules: (id: string, signal?: AbortSignal) =>
    roomsRequest<{ rules: RoomRule[] }>(
      `${roomPath(id)}/rules`,
      'GET',
      undefined,
      signal
    ),
  pinMessage: (id: string, messageId: string, clientRequestId: string) =>
    roomsRequest<{ rule: RoomRule }>(`${roomPath(id)}/rules`, 'POST', {
      messageId,
      clientRequestId
    }),
  updateRule: (id: string, rule: RoomRule, input: { body?: string; active?: boolean }, clientRequestId: string) =>
    roomsRequest<{ rule: RoomRule }>(
      `${roomPath(id)}/rules/${encodeURIComponent(rule.id)}`,
      'PATCH',
      { clientRequestId, expectedRevision: rule.revision ?? 0, ...input }
    ),
  message: (roomId: string, messageId: string, signal?: AbortSignal) =>
    roomsRequest<{ message: RoomMessage }>(
      `${roomPath(roomId)}/messages/${encodeURIComponent(messageId)}`,
      'GET',
      undefined,
      signal
    ),
  getRoomProposal: (roomId: string, proposalId: string, signal?: AbortSignal) =>
    roomsRequest<RoomProposalEntry>(
      `${roomPath(roomId)}/proposals/${encodeURIComponent(proposalId)}`,
      'GET',
      undefined,
      signal
    ),
  resolveRoomProposal: (roomId: string, proposal: RoomProposalEntry, input: {
    decision: 'committed' | 'dismissed'
    resultRef?: RoomProposalResultRef
    clientRequestId?: string
  }) =>
    roomsRequest<RoomProposalEntry>(
      `${roomPath(roomId)}/proposals/${encodeURIComponent(proposal.proposalId)}/resolve`,
      'POST',
      {
        clientRequestId: input.clientRequestId ?? roomRequestId(),
        expectedRevision: proposal.revision,
        decision: input.decision,
        ...(input.resultRef ? { resultRef: input.resultRef } : {})
      }
    ),
  listRoomReminders: (roomId: string, status: 'scheduled' | 'paused' | 'all' = 'all', signal?: AbortSignal) =>
    roomsRequest<{ reminders: RoomReminderEntry[] }>(
      `${roomPath(roomId)}/reminders?status=${status}`,
      'GET',
      undefined,
      signal
    ),
  setRoomReminderPaused: (roomId: string, reminder: RoomReminderEntry, paused: boolean, clientRequestId = roomRequestId()) =>
    roomsRequest<RoomReminderEntry>(
      `${roomPath(roomId)}/reminders/${encodeURIComponent(reminder.reminderId)}/${paused ? 'pause' : 'resume'}`,
      'POST',
      { clientRequestId, expectedRevision: reminder.revision }
    ),
  cancelRoomReminder: (roomId: string, reminder: RoomReminderEntry, clientRequestId = roomRequestId()) =>
    roomsRequest<RoomReminderEntry>(
      `${roomPath(roomId)}/reminders/${encodeURIComponent(reminder.reminderId)}/cancel`,
      'POST',
      { clientRequestId, expectedRevision: reminder.revision }
    )
}

export function mergeRoomMessages(
  existing: RoomMessage[],
  incoming: RoomMessage[]
): RoomMessage[] {
  const byId = new Map(existing.map((message) => [message.id, message]))
  for (const message of incoming) {
    const current = byId.get(message.id)
    const latest = !current || message.bodyRevision >= current.bodyRevision ? message : current
    // Replies are append-only; their count changes independently of bodyRevision.
    const replyCount = Math.max(current?.replyCount ?? 0, message.replyCount ?? 0)
    byId.set(message.id, replyCount ? { ...latest, replyCount } : latest)
  }
  return Array.from(byId.values()).sort((a, b) => a.messageSeq - b.messageSeq)
}
