export type PersonalAgentImRequest = { action: 'progress'; roomId: string; cardId: string; connectionId: string; progress: boolean; attemptId?: never; isLark?: never } | { action: 'targets'; roomId?: never; cardId?: never; attemptId?: never; isLark?: never } | (import('./personal-im-commands').ImControl & { roomId: string; cardId: string; attemptId?: never; isLark?: never }) | {
  action: 'start' | 'poll' | 'cancel' | 'status' | 'disconnect'
  roomId: string
  cardId: string
  attemptId?: string
  isLark?: boolean
}
export type PersonalAgentImResult =
  | { status: 'targets'; targets: Array<{ connectionId: string; roomId: string; cardId: string; provider: string }> }
  | import('./personal-im-commands').ImOptions
  | { status: 'requested' | 'pending' | 'cancelled' | 'disconnected' }
  | { status: 'qr'; attemptId: string; url: string; expiresAt: number; interval: number }
  | { status: 'connected'; connectionId: string; progress?: boolean; receivedAt?: number; sentAt?: number; errorAt?: number; uncertain?: number; globalWarning?: boolean }
  | { status: 'error'; message: string }
