/**
 * Shared parsing helpers for native slash commands across delegated harness
 * runtimes (ACP, Claude Agent SDK, Codex, Pi).
 */

/** Normalize a slash command name by trimming, stripping leading `/`, and lowercasing. */
export function normalizeNativeCommandName(name: string): string {
  return name.trim().replace(/^\/+/u, '').toLowerCase()
}

/** Extract the normalized leading `/<command>` token from user text, if any. */
export function extractLeadingSlashCommand(userText: string): string | undefined {
  const trimmed = userText.trim()
  if (!trimmed.startsWith('/')) return undefined
  const token = trimmed.slice(1).split(/\s/u, 1)[0]
  const normalized = token ? normalizeNativeCommandName(token) : ''
  return normalized || undefined
}

/** Whether `commands` advertises a native command matching `name`. */
export function hasNativeCommand(
  commands: ReadonlyArray<{ name: string }> | undefined,
  name: string
): boolean {
  const wanted = normalizeNativeCommandName(name)
  return Boolean(wanted && commands?.some((command) => normalizeNativeCommandName(command.name) === wanted))
}

/** Whether `userText` invokes one of the session's advertised native slash commands. */
export function isAdvertisedNativeSlashCommand(
  userText: string,
  commands: ReadonlyArray<{ name: string }> | undefined
): boolean {
  if (!commands?.length) return false
  const token = extractLeadingSlashCommand(userText)
  return Boolean(token && hasNativeCommand(commands, token))
}

export type BareSlashAttachmentInput = {
  userText: string
  hasPendingUserMessages?: boolean
  images?: readonly unknown[]
  attachmentPaths?: readonly string[]
  documents?: readonly unknown[]
  unreadableDocuments?: readonly string[]
  fileReferences?: readonly unknown[]
}

/** True when no pending queued messages or attachments accompany the slash command. */
export function hasNoSlashCommandAttachments(input: BareSlashAttachmentInput): boolean {
  if (input.hasPendingUserMessages) return false
  return (
    (input.images?.length ?? 0) === 0 &&
    (input.attachmentPaths?.length ?? 0) === 0 &&
    (input.documents?.length ?? 0) === 0 &&
    (input.unreadableDocuments?.length ?? 0) === 0 &&
    (input.fileReferences?.length ?? 0) === 0
  )
}

/** True when `userText` is a standalone `/compact` invocation (with optional argument text). */
export function isPureCompactSlashCommand(input: BareSlashAttachmentInput): boolean {
  return hasNoSlashCommandAttachments(input) && extractLeadingSlashCommand(input.userText) === 'compact'
}

/**
 * Pure native slash commands (e.g. `/compact`, `/context`) must be sent as bare
 * text without prepending Kun's instruction wrapper (`Current request:\n...`),
 * which breaks server-side slash-command parsing on external harnesses.
 */
export function isBareNativeSlashCommand(
  input: BareSlashAttachmentInput & {
    availableCommands?: ReadonlyArray<{ name: string }>
    hasHandoffOrTranscript: boolean
  }
): boolean {
  if (input.hasHandoffOrTranscript || !hasNoSlashCommandAttachments(input)) return false
  return isAdvertisedNativeSlashCommand(input.userText, input.availableCommands)
}
