import { logInfo, logWarn } from './logger'
import type { WeixinMessage } from './weixin-bridge-state'

type WeixinFilterReason =
  | 'bot_message' | 'missing_sender' | 'not_user_message' | 'no_private_route' | 'connection_disabled'
  | 'owner_mismatch' | 'group_message' | 'chat_mismatch' | 'empty_or_unsupported_text'
  | 'missing_message_id' | 'invalid_message_id' | 'unsafe_numeric_message_id'

// Fixed codes only: never log sender, message, account or token data. Returning
// true marks a private message as consumed, preventing legacy webhook fallback.
export function dropWeixinInbound(reason: WeixinFilterReason): true {
  const log = reason === 'bot_message' ? logInfo : logWarn
  log('weixin-bridge', `WeChat inbound filtered: ${reason}`)
  return true
}

type Handler = (message: WeixinMessage, accountId: string) => Promise<boolean>
let handler: Handler | undefined
export function setPrivateAgentWeixinHandler(next: Handler | undefined): void { handler = next }
export async function routePrivateAgentWeixin(message: WeixinMessage, accountId: string): Promise<boolean> {
  return await handler?.(message, accountId) ?? false
}
export function officialWeixinApiUrl(value: string): string {
  const url = new URL(value)
  if (url.protocol !== 'https:' || url.username || url.password || url.port ||
      !['weixin.qq.com', 'wechat.com'].some((domain) => url.hostname === domain || url.hostname.endsWith('.' + domain))) {
    throw new Error('WeChat authorization returned an unsupported API host')
  }
  return url.toString()
}
