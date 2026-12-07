import {
  parseBackgroundShellCompletionNotice,
  type BackgroundShellCompletionNotice
} from '../../kun/src/services/background-shell-notice'
import {
  inferBackgroundSubagentUserMessageSource,
  isBackgroundSubagentNoticeSource,
  type BackgroundSubagentUserMessageSource
} from './background-subagent-notice'

export { parseBackgroundShellCompletionNotice, type BackgroundShellCompletionNotice }

export function isBackgroundShellNoticeSource(
  messageSource: unknown
): messageSource is 'background_shell' {
  return messageSource === 'background_shell'
}

export type ClientUserMessageSource = 'background_shell' | BackgroundSubagentUserMessageSource

/** Client-only hint derived from persisted user_message text, not from server metadata. */
export function inferClientUserMessageSource(text: string): ClientUserMessageSource | undefined {
  if (parseBackgroundShellCompletionNotice(text)) return 'background_shell'
  return inferBackgroundSubagentUserMessageSource(text)
}

export function applyClientUserMessageSourceMeta(
  meta: Record<string, unknown>,
  text: string
): void {
  const messageSource = inferClientUserMessageSource(text)
  if (messageSource) meta.messageSource = messageSource
  else delete meta.messageSource
}

export function isBackgroundShellNoticeUserMessage(input: {
  text: string
  meta?: Record<string, unknown> | null
}): boolean {
  if (isBackgroundShellNoticeSource(input.meta?.messageSource)) return true
  if (isBackgroundSubagentNoticeSource(input.meta?.messageSource)) return false
  return inferClientUserMessageSource(input.text) === 'background_shell'
}
