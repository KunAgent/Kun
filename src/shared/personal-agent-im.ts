export const directImCard = /^direct_(weixin|feishu|telegram)_[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/
export const telegramTokenPattern = /^[1-9]\d{0,15}:[A-Za-z0-9_-]{30,128}$/
export type PersonalAgentImProvider = 'feishu' | 'weixin' | 'telegram'

export type PersonalAgentImRequest =
  | { action: 'progress'; roomId: string; cardId: string; connectionId: string; progress: boolean; attemptId?: never; isLark?: never }
  | { action: 'targets'; roomId?: never; cardId?: never; attemptId?: never; isLark?: never }
  | { action: 'startTelegram'; roomId: string; cardId: string; botToken: string; attemptId?: never; isLark?: never }
  | (import('./personal-im-commands').ImControl & { roomId: string; cardId: string; attemptId?: never; isLark?: never })
  | {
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
