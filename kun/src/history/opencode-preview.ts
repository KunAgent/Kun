import type { OpenCodeSource } from '../contracts/history-reference.js'
import type { CodexIndex } from './codex-index.js'
import type { PageHydrator } from './codex-history.js'
import { HistorySourceError, object, string, type JsonObject } from './codex-jsonl.js'
import { indexOpenCodeSnapshot, stampOpenCodeTurns } from './opencode-history.js'
import { projectOpenCodeRecord } from './opencode-projection.js'
import { normalizedMessage, sessionInfo, sourceError, sourceId, sqliteRecordDigest, withOpenCodeDatabase, type OpenCodeMessage } from './opencode-source.js'

export type SqlitePreview = {
  index: CodexIndex
  archived: boolean
  version: string
  locations: Array<{ message: string; role: string; part: string }>
}

/** No SELECT * on parts: large tool output, reasoning and inline files must stay out of the index.
 * Keep the same role, completion, parent, tool and revert rules as the full branch parser. */
export function sqlitePreviewIndex(source: OpenCodeSource): SqlitePreview {
  return withOpenCodeDatabase(source.path, db => {
    const row = db.prepare('SELECT * FROM session WHERE id = ?').get(source.sessionId)
    if (!row) throw new HistorySourceError('changed', 'The referenced OpenCode session is missing.')
    const info = sessionInfo(row)
    if (info.id !== source.sessionId || info.parentID) throw sourceError('Select an OpenCode main session with matching identity.')
    let bytes = 0, records = 0
    const check = (size: unknown) => {
      bytes += Number(size)
      if (++records > 10000 || bytes > 64 * 1024 * 1024) throw sourceError('OpenCode snapshot exceeds 64 MiB or 10,000 records.')
    }
    // Only digests, never tool bodies, enter the sort buffer or reusable index.
    db.function('kun_history_hash', { directOnly: true }, value => sqliteRecordDigest(String(value)))
    const hashes = new Map<string, string>()
    const messages = new Map<string, OpenCodeMessage>()
    const messageRows = db.prepare(`SELECT id, length(CAST(data AS BLOB)) AS bytes, kun_history_hash(data) AS hash,
      json_extract(data, '$.sessionID') AS sessionID, json_extract(data, '$.role') AS role,
      json_extract(data, '$.parentID') AS parentID, json_extract(data, '$.finish') AS finish,
      json_extract(data, '$.path.cwd') AS cwd, json_extract(data, '$.time.created') AS created,
      json_extract(data, '$.time.completed') AS completed, json_type(data, '$.error') AS errorType
      FROM message WHERE session_id = ? ORDER BY id LIMIT 10001`)
    for (const m of messageRows.iterate(source.sessionId)) {
      check(m.bytes)
      const id = sourceId(m.id)
      hashes.set(`message:${id}`, String(m.hash))
      if (messages.has(id)) throw sourceError('Duplicate OpenCode message identity.')
      messages.set(id, normalizedMessage({ id, sessionID: m.sessionID, role: m.role, parentID: m.parentID,
        finish: m.finish, path: { cwd: m.cwd }, time: { created: m.created, completed: m.completed },
        error: Boolean(m.errorType && m.errorType !== 'null' && m.errorType !== 'false') }, [], source.sessionId))
    }
    const partRows = db.prepare(`SELECT id, message_id, length(CAST(data AS BLOB)) AS bytes, kun_history_hash(data) AS hash,
      json_extract(data, '$.sessionID') AS sessionID, json_extract(data, '$.messageID') AS messageID,
      json_extract(data, '$.type') AS type, json_extract(data, '$.tool') AS tool,
      json_extract(data, '$.callID') AS callID, json_extract(data, '$.state.status') AS status,
      json_extract(data, '$.state.time.compacted') AS compacted,
      CASE WHEN json_extract(data, '$.type') = 'text' THEN substr(json_extract(data, '$.text'), 1, 320) END AS label
      FROM part WHERE session_id = ? ORDER BY message_id, id LIMIT 10001`)
    const ids = new Set<string>()
    for (const p of partRows.iterate(source.sessionId)) {
      check(p.bytes)
      const m = messages.get(string(p.message_id))
      if (!m) continue
      const id = sourceId(p.id)
      if (ids.has(id)) throw sourceError('Duplicate OpenCode part identity.')
      ids.add(id)
      hashes.set(`part:${id}`, String(p.hash))
      if ((p.sessionID && p.sessionID !== source.sessionId) || (p.messageID && p.messageID !== p.message_id)) {
        throw sourceError('OpenCode part belongs to another message or session.')
      }
      m.parts.push({ id, type: p.type, tool: p.tool, callID: p.callID,
        state: { status: p.status, time: { compacted: p.compacted } }, text: m.info.role === 'user' ? p.label : '' })
    }
    const snapshot = { source, info, messages: [...messages.values()] }
    const parsed = indexOpenCodeSnapshot(snapshot)
    const version = stampOpenCodeTurns(snapshot, parsed, hashes)
    const { records: parts, messageIds: _ids, ...index } = parsed
    const locations = parts.map(record => ({ message: string(object(record.message).id),
      role: string(object(record.message).role), part: string(object(record.part).id) }))
    return { index, locations, version, archived: Boolean(object(info.time).archived) }
  })
}

/** Project each requested part immediately. Never add the hydrated data to the reusable index. */
export function sqlitePreviewHydrator(source: OpenCodeSource, locations: SqlitePreview['locations']): PageHydrator {
  return async (selected, transform) => withOpenCodeDatabase(source.path, db => {
    const read = db.prepare('SELECT data FROM part WHERE session_id = ? AND message_id = ? AND id = ?')
    const values = new Map<string, ReturnType<typeof transform>>()
    for (const pointer of selected) {
      const location = locations[pointer.item.offset]!
      const row = read.get(source.sessionId, location.message, location.part)
      if (!row) throw new HistorySourceError('changed', 'OpenCode history changed during preview.')
      const part: JsonObject = { ...object(JSON.parse(String(row.data))), id: location.part }
      const item = projectOpenCodeRecord({ message: { role: location.role }, part })[pointer.item.blockIndex ?? 0]
      if (!item || item.kind !== pointer.item.kind) throw new HistorySourceError('changed', 'OpenCode history changed during preview.')
      values.set(pointer.id, transform(item))
    }
    return values
  })
}
