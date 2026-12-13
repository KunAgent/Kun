/** Display evidence only: these fields never authorize execution or network access. */
export type ToolPresentationState = 'pending' | 'running' | 'completed' | 'failed' | 'canceled'
export type ToolPresentationLocation = { path: string; line?: number; endLine?: number }
export type ToolPresentationDiff = { path: string; oldText: string | null; newText: string }
export type ToolPresentationTerminal = {
  terminalId: string
  command?: string
  cwd?: string
  output: string
  exitCode?: number | null
  signal?: string | null
  truncated?: boolean
}
export type ToolPresentationSearchResult = {
  path?: string
  line?: number
  text?: string
  url?: string
  title?: string
}
export type ToolPresentationContent = {
  type: string
  text?: string
  data?: string
  mimeType?: string
  uri?: string
  name?: string
  resource?: { uri?: string; mimeType?: string; text?: string; blob?: string }
  raw?: unknown
  omitted?: boolean
  originalBytes?: number
}
export type ToolPresentation = {
  version: 1
  kind: string
  state: ToolPresentationState
  /** True only while an individually cancellable runtime handle is registered. */
  canCancel: boolean
  source?: 'native' | 'acp' | 'legacy'
  /** Opaque ID shared by native tool calls admitted to one parallel dispatch batch. */
  parallelBatchId?: string
  title?: string
  name?: string
  server?: string
  input?: unknown
  output?: unknown
  error?: string
  text?: string
  filePath?: string
  line?: number
  fileContent?: string
  /** A provider-supplied unified patch when before/after full text is unavailable. */
  patch?: string
  /** Compact structural digest of `diffs` preserved when list compaction replaces full diffs with `patch`. */
  diffDigest?: string
  command?: string
  cwd?: string
  query?: string
  url?: string
  statusCode?: number
  offset?: number
  limit?: number
  locations?: ToolPresentationLocation[]
  diffs?: ToolPresentationDiff[]
  terminals?: ToolPresentationTerminal[]
  results?: ToolPresentationSearchResult[]
  content?: ToolPresentationContent[]
  truncated?: boolean
  startedAt?: string
  finishedAt?: string
  durationMs?: number
}

function mixHashString(state: { h1: number; h2: number }, value: string): void {
  let { h1, h2 } = state
  h1 = Math.imul(h1 ^ value.length, 0x01000193)
  h2 = Math.imul(h2 ^ (value.length + 1), 0x85ebca6b)
  for (let index = 0; index < value.length; index += 1) {
    const code = value.charCodeAt(index)
    h1 = Math.imul(h1 ^ code, 0x01000193)
    h2 = Math.imul(h2 ^ ((code << 1) | (index & 1)), 0x85ebca6b)
  }
  state.h1 = h1
  state.h2 = h2
}

/**
 * Compute a deterministic digest over non-truncated ACP `diffs` entries so
 * `/timeline` list compaction can drop full file bodies without breaking
 * client-side deduplication of mediated `acp:fs.write` records.
 */
export function acpDiffDigestFromDiffs(
  diffs: readonly unknown[],
  alreadyTruncated = false
): string | undefined {
  if (alreadyTruncated || diffs.length === 0) return undefined
  const state = { h1: 0x811c9dc5, h2: 0x9e3779b1 }
  let totalChars = 0
  mixHashString(state, String(diffs.length))
  for (const raw of diffs) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined
    const entry = raw as { path?: unknown; oldText?: unknown; newText?: unknown }
    if (
      typeof entry.path !== 'string' ||
      typeof entry.newText !== 'string' ||
      (entry.oldText !== undefined && entry.oldText !== null && typeof entry.oldText !== 'string')
    ) {
      return undefined
    }
    mixHashString(state, entry.path)
    mixHashString(state, typeof entry.oldText === 'string' ? `S:${entry.oldText}` : 'N')
    mixHashString(state, entry.newText)
    totalChars += entry.path.length + (typeof entry.oldText === 'string' ? entry.oldText.length : 0) + entry.newText.length
  }
  const left = (state.h1 >>> 0).toString(16).padStart(8, '0')
  const right = (state.h2 >>> 0).toString(16).padStart(8, '0')
  return `v1:${left}${right}:${totalChars}`
}
