import { KUN_DEFAULT_AGENT_ID, type Room } from '@shared/rooms-api'

export function isKunDirect(room?: Room | null): boolean {
  return room?.conversationKind === 'user_agent' && room.members[0]?.participantAgentId === KUN_DEFAULT_AGENT_ID
}
