import { z } from 'zod'
import type { RoomRuntime } from './room-runtime.js'
import type { RoomStore } from './room-store.js'
import { RoomStoreConflictError } from './room-store.js'
import { roomAppConnectionMessage } from './room-app-connections.js'
import { isRoomImApp } from './room-app-connection-tools.js'

export const DIRECT_IM_CARD_PATTERN = /^direct_(weixin|feishu|telegram)_[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/
export type AgentImProvider = 'feishu' | 'weixin' | 'telegram'

export function parseDirectImCard(cardId: string): AgentImProvider | undefined {
  const match = DIRECT_IM_CARD_PATTERN.exec(cardId)
  return match ? match[1] as AgentImProvider : undefined
}

export const AgentImConnectionSchema = z.object({
  id: z.string().min(1).max(128), roomId: z.string().min(1).max(128),
  agentId: z.string().min(1).max(128), cardId: z.string().min(1).max(128),
  provider: z.enum(['feishu', 'weixin', 'telegram']), ownerId: z.string().min(1).max(256),
  enabled: z.boolean(), createdAt: z.string(), disconnectedAt: z.string().optional()
}).strict()
export type AgentImConnection = z.infer<typeof AgentImConnectionSchema>

export async function hasRoomImConnectionForCard(store: RoomStore, roomId: string, cardId: string): Promise<boolean> {
  let afterSeq = 0
  for (let page = 0; page < 20; page++) {
    const rows = await store.list<AgentImConnection>('agent_im_connection', { roomId, afterSeq, order: 'asc', limit: 100 })
    if (rows.some((row) => row.value.cardId === cardId)) return true
    if (rows.length < 100) return false
    afterSeq = rows.at(-1)!.seq
  }
  throw new RoomStoreConflictError('IM card state could not be verified')
}

export async function assertImRoom(rooms: RoomRuntime, roomId: string, agentId?: string) {
  const room = await rooms.service.get(roomId)
  const member = room.members.find((item) => item.id === room.defaultMemberId)
  if (room.archivedAt || room.conversationKind !== 'user_agent' || !member?.enabled || member.removedAt ||
      !member.participantAgentId || (agentId && member.participantAgentId !== agentId)) {
    throw new RoomStoreConflictError('The private Agent conversation is unavailable or changed')
  }
  return { room, member, agentId: member.participantAgentId }
}

export async function imConnectionCard(rooms: RoomRuntime, roomId: string, cardId: string) {
  const identity = await assertImRoom(rooms, roomId)
  const directProvider = parseDirectImCard(cardId)
  if (directProvider) {
    return { ...identity, provider: directProvider, direct: true as const }
  }
  const card = await roomAppConnectionMessage(rooms.deps.store, roomId, cardId)
  if (!isRoomImApp(card.row.value.appConnection!.serverId) || card.row.value.authorMemberId !== identity.member.id) {
    throw new RoomStoreConflictError('IM card does not belong to this private Agent')
  }
  return { ...identity, ...card, direct: false as const, provider: card.row.value.appConnection!.serverId === 'im.feishu' ? 'feishu' as const : 'weixin' as const }
}

export async function activeImConnection(rooms: RoomRuntime, roomId: string, connectionId: string) {
  const row = await rooms.deps.store.get<AgentImConnection>('agent_im_connection', connectionId)
  if (!row || row.roomId !== roomId) throw new RoomStoreConflictError('IM connection not found')
  const value = AgentImConnectionSchema.parse(row.value)
  if (!value.enabled) throw new RoomStoreConflictError('IM connection is disconnected')
  await assertImRoom(rooms, roomId, value.agentId)
  return { row, value }
}
