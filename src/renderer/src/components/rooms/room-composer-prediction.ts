import type { AgentDirectActivity, RoomMessage, RoomPeerTopicSummary } from '@shared/rooms-api'
import type { ComposerPredictionCompletion, ComposerPredictionMessage } from '../chat/composer-prediction'
import { roomUnmarkMentions, ROOM_ALL_MENTION } from './room-mentions'
import { roomPeerTopicStuck, roomRespondingMemberIds, roomWaitingMemberIds } from './room-receipt-helpers'

/** A room message can be durably stored while still representing a progress update. */
function completedReply(message: RoomMessage): boolean {
  return message.authorKind === 'member' && !message.presentationKind && !message.handoffId &&
    message.status !== 'streaming' && message.status !== 'failed' &&
    (!message.deliveryPhase || message.deliveryPhase === 'final') && Boolean(message.body.trim())
}

export function roomComposerCompletion(input: {
  roomId: string
  messages: readonly RoomMessage[]
  topicId?: string
  direct?: AgentDirectActivity
  topics?: readonly RoomPeerTopicSummary[]
}): ComposerPredictionCompletion | null {
  const rows = input.messages.filter((message) => message.roomId === input.roomId && !message.presentationKind && !message.handoffId &&
    (!input.topicId || message.rootRequestId === input.topicId || message.id === input.topicId) &&
    message.authorKind !== 'system')
  const last = rows.at(-1)
  if (!last || !completedReply(last)) return null
  if (input.direct) {
    const request = input.direct.requests.find((item) =>
      item.id === last.sourceRequestId || (last.originRunId && item.runId === last.originRunId))
    if (request?.status !== 'completed') return null
  }

  const topic = input.topics?.find((item) => item.roomId === input.roomId && item.rootRequestId === last.rootRequestId)
  if (topic) {
    if (topic.requestId !== last.sourceRequestId || roomPeerTopicStuck(topic) ||
      ['paused', 'stopping', 'stopped'].includes(topic.status) || topic.requestStatus === 'cancelled') return null
    if (roomRespondingMemberIds([topic]).length || roomWaitingMemberIds([topic]).length) return null
  }

  const scoped = !input.direct && last.rootRequestId
    ? rows.filter((message) => message.rootRequestId === last.rootRequestId || message.id === last.rootRequestId) : rows
  const latestUser = scoped.filter((message) => message.authorKind === 'user' && message.status !== 'failed').at(-1)
  if (!latestUser) return null
  if (last.sourceRequestId && latestUser.sourceRequestId && last.sourceRequestId !== latestUser.sourceRequestId) {
    const steer = input.direct?.requests.find((request) => request.id === latestUser.sourceRequestId)?.steer
    if (!steer || steer.targetRunId !== last.originRunId) return null
  }
  // A request can have several final messages. Combine adjacent responses and keep a single request identity.
  const context: ComposerPredictionMessage[] = []
  for (const message of scoped) {
    if (message.status === 'failed' || (message.authorKind === 'member' && !completedReply(message))) continue
    const text = roomUnmarkMentions(message.body, [...message.mentionMemberIds, ROOM_ALL_MENTION])
      .replace(/<think>[\s\S]*?(?:<\/think>|$)/gi, '').trim()
    if (!text) continue
    const role = message.authorKind === 'user' ? 'user' : 'assistant'
    const previous = context.at(-1)
    if (previous?.role === role) previous.text += `\n${text}`
    else context.push({ role, text })
  }
  if (context.at(-1)?.role !== 'assistant') return null
  return { id: last.sourceRequestId ?? last.originRunId ?? latestUser.id, messages: context.slice(-6) }
}
