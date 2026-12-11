import i18n from '../../i18n'
import { roomRequestId, roomsClient, roomsRequest } from './rooms-client'
import { resolveBotRoomId } from './workbench-bridge-actions'

/** 小 Kun's private chat; if it was deleted or archived, the most recent other private chat. */
export async function resolveKunRoomId(): Promise<string> {
  const entry = await roomsRequest<{ roomId?: string }>('/v1/agents/chat-entry', 'POST', { action: 'initialize', clientRequestId: roomRequestId() })
  if (entry.roomId) {
    const room = await roomsClient.get(entry.roomId).then((result) => result.room, () => null)
    if (room && !room.deletedAt && !room.archivedAt) return room.id
  }
  const fallback = await resolveBotRoomId('agent-chat')
  if (!fallback || fallback === entry.roomId) throw new Error(i18n.t('agentIntegrations.askKunUnavailable', { ns: 'common' }))
  return fallback
}
