import type { ChatBlock } from './types'

export type UserInputAnswerSource = 'kun_watch' | 'watch_user' | 'mobile' | 'remote'

/** Only the runtime can attest the answering device. Never infer it from text or transport. */
export function userInputReceipt(status: unknown, source: unknown, time: string | undefined): {
  answeredBy?: UserInputAnswerSource
  answeredAt?: string
} {
  if (status !== 'submitted' && status !== 'completed') return {}
  return {
    ...(source === 'kun_watch' || source === 'watch_user' || source === 'mobile' || source === 'remote'
      ? { answeredBy: source } : {}),
    ...(typeof time === 'string' && Number.isFinite(Date.parse(time)) ? { answeredAt: time } : {})
  }
}

export function isRemoteAnswer(block: ChatBlock): boolean {
  return block.kind === 'user_input' && block.status === 'submitted' &&
    (block.answeredBy === 'mobile' || block.answeredBy === 'remote')
}
