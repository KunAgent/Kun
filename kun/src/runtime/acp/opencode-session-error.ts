/**
 * Detects assistant-turn failures that OpenCode-family ACP servers (such as
 * DevEco Code) record on the assistant message in SQLite while still returning
 * a normal `stopReason: "end_turn"` from `session/prompt` and dropping
 * `session.error` events.
 */
import { withOpenCodeDatabase } from '../../history/opencode-source.js'

export type OpenCodeSilentError = {
  messageId: string
  name: string
  message: string
}

type MessageRow = { id: string; data: string }

/** Record the latest message id already in the session so earlier turns are skipped. */
export function snapshotOpenCodeMessageBaseline(
  dbPath: string | undefined,
  acpSessionId: string
): string {
  if (!dbPath) return ''
  try {
    return withOpenCodeDatabase(dbPath, (db) => {
      const row = db
        .prepare('SELECT max(id) AS id FROM message WHERE session_id = ?')
        .get(acpSessionId) as { id?: string | null } | undefined
      return row?.id ?? ''
    })
  } catch {
    return ''
  }
}

/**
 * Inspect assistant messages created after `baseline`. Only the newest
 * assistant message decides whether the turn ended in an error, so a step that
 * recovered on a later assistant message still counts as completed.
 */
export function readOpenCodeSilentError(
  dbPath: string | undefined,
  acpSessionId: string,
  baseline: string
): OpenCodeSilentError | undefined {
  if (!dbPath) return undefined
  try {
    const rows = withOpenCodeDatabase(dbPath, (db) =>
      db
        .prepare('SELECT id, data FROM message WHERE session_id = ? AND id > ? ORDER BY id DESC')
        .all(acpSessionId, baseline) as MessageRow[]
    )
    for (const row of rows) {
      const parsed = parseRecord(row.data)
      if (parsed?.role !== 'assistant') continue
      return extractOpenCodeMessageError(row, parsed)
    }
    return undefined
  } catch {
    return undefined
  }
}

export function extractOpenCodeMessageError(
  row: MessageRow,
  parsed?: Record<string, unknown>
): OpenCodeSilentError | undefined {
  const info = parsed ?? parseRecord(row.data)
  if (!info || info.role !== 'assistant') return undefined
  const error = objectRecord(info.error)
  if (!error) return undefined
  const name = typeof error.name === 'string' && error.name.trim() ? error.name.trim() : 'UnknownError'
  const data = objectRecord(error.data)
  const rawMessage =
    (typeof data?.message === 'string' && data.message.trim()) ||
    (typeof error.message === 'string' && error.message.trim()) ||
    name
  return { messageId: row.id, name, message: rawMessage }
}

function parseRecord(raw: string): Record<string, unknown> | undefined {
  try {
    return objectRecord(JSON.parse(raw))
  } catch {
    return undefined
  }
}

function objectRecord(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown>
    : undefined
}
