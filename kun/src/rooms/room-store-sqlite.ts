import type { CollaborationQuery } from '../contracts/collaboration-store.js'
import { initializeCollaborationIndexes, queryCollaboration } from './room-collaboration-sqlite.js'
import { isCollaborationKind, validateCollaborationMigration, validateCollaborationWrite, validateCollaborationTargets } from './room-collaboration-validation.js'
import { validateFollowUpLegacyWrites, validateFollowUpNativeStarts } from './room-collaboration-legacy.js'
import { eraseRoomMemoryProjections, type RoomMemoryErasure } from './room-memory-erasure.js'
import { notifyRoomStoreCommit } from './room-commit-signal.js'
import { roomAttentionPredicateSql, roomCurrentAttentionRequestSql, roomIntegrationHasTaskSql } from './room-activity-predicates.js'
import { queryRoomSidebar } from './room-sidebar-sqlite.js'
import type { RoomSidebarQuery } from '../contracts/room-sidebar.js'
import { RoomRunRecordSchema } from '../contracts/room-runs.js'
import { initializeRoomReplyIndex, roomReplyPage, projectRoomReplyCounts } from './room-replies-sqlite.js'
import type { RoomReplyPageInput } from '../contracts/room-replies.js'
import type { RoomSearchQuery, RoomRunSummaryQuery } from '../contracts/room-experience.js'
import { queryRoomSearch, queryRoomRepositories, queryRoomRunSummary } from './room-experience-sqlite.js'
import { createHash } from 'node:crypto'
import { chmod, mkdir } from 'node:fs/promises'
import { dirname } from 'node:path'
import { assertLegacyIndex } from '../shared/native-store-boundary.js'
import { DatabaseSync } from 'node:sqlite'
import { z } from 'zod'
import { RoomLatestMessageSchema } from '../contracts/room-list.js'
import { ROOM_MESSAGE_PREVIEW_INPUT_LIMIT, roomMessagePreview } from './room-message-preview.js'
import { initializeRoomIndex, roomIndexReady, refreshRoomMessageIndex, backfillRoomIndex } from './room-store-index.js'
import { initializeRoomProjections, backfillRoomProjections, projectRoomTask, queryRoomOutcomes } from './room-store-projections.js'
import { RoomOutcomeQuerySchema, type RoomOutcomeQuery } from './room-store.js'
import {
  RoomDocumentKindSchema,
  RoomStoreCommitSchema,
  RoomStoreConflictError,
  RoomStoreListOptionsSchema,
  RoomListOptionsSchema,
  type RoomDocumentKind,
  type RoomStoredDocument,
  type RoomStore,
  type RoomStoreCommit,
  type RoomStoreCommitResult,
  type RoomStoreEvent,
  type RoomStoreListOptions,
  type RoomStoreRequest,
  type RoomListOptions,
  type RoomListPage
} from './room-store.js'

type DocumentRow = {
  kind: RoomDocumentKind
  id: string
  room_id: string | null
  task_id: string | null
  revision: number
  seq: number
  document: string
}
type RequestRow = { fingerprint: string; result: string; events: string }
type EventRow = { seq: number; room_id: string; kind: string; payload: string; created_at: string }

/** Only Service Manager opens the canonical database; tests may use an isolated path. */
export class SqliteRoomStore implements RoomStore {
  private opening: Promise<DatabaseSync> | undefined
  private db: DatabaseSync | undefined
  private closed = false
  private indexTimer?: NodeJS.Immediate

  constructor(private readonly input: { path: string }) {}

  async get<T = unknown>(kind: RoomDocumentKind, id: string): Promise<RoomStoredDocument<T> | null> {
    RoomDocumentKindSchema.parse(kind)
    const db = await this.database()
    const row = db.prepare('SELECT * FROM room_documents WHERE kind = ? AND id = ?')
      .get(kind, id) as DocumentRow | undefined
    return row ? document<T>(row) : null
  }

  async collaborationQuery<T = unknown>(input: CollaborationQuery): Promise<RoomStoredDocument<T>[]> {
    return queryCollaboration<T>(await this.database(), input)
  }

  async list<T = unknown>(kind: RoomDocumentKind, options: RoomStoreListOptions = {}): Promise<RoomStoredDocument<T>[]> {
    RoomDocumentKindSchema.parse(kind)
    const parsed = RoomStoreListOptionsSchema.parse(options)
    if (kind !== 'peer_inbox' && (parsed.peerGeneration !== undefined || parsed.coalescePeerMessages)) {
      throw new z.ZodError([{ code: 'custom', path: ['peerGeneration'], message: 'peer input filters require an inbox' }])
    }
    if (parsed.activityOnly && kind !== 'task' && kind !== 'integration' && kind !== 'request') {
      throw new z.ZodError([{ code: 'custom', path: ['activityOnly'], message: 'activity projection requires a task or integration' }])
    }
    if (parsed.privateGeneration !== undefined && kind !== 'request') throw new Error('private generation requires requests')
    const db = await this.database()
    const clauses = ['kind = ?']
    const args: (string | number)[] = [kind]
    if (parsed.sourceRoomId) { clauses.push("json_extract(document, '$.sourceRoomId')=?"); args.push(parsed.sourceRoomId) }
    if (parsed.parentHandoffId) { clauses.push("json_extract(document, '$.parentHandoffId')=?"); args.push(parsed.parentHandoffId) }
    if (parsed.participantAgentId) { clauses.push(kind === 'room' ? "EXISTS(SELECT 1 FROM json_each(document, '$.participantAgentIds') a WHERE a.value=?)" : "json_extract(document, '$.participantAgentId') = ?"); args.push(parsed.participantAgentId) }
    if (parsed.conversationKind && parsed.conversationKind !== 'all') {
      clauses.push("COALESCE(json_extract(document, '$.conversationKind'),'group') = ?"); args.push(parsed.conversationKind)
    }
    if (parsed.roomId) { clauses.push('room_id = ?'); args.push(parsed.roomId) }
    if (parsed.taskId) { clauses.push('task_id = ?'); args.push(parsed.taskId) }
    if (parsed.rootRequestId) { clauses.push(kind === 'agent_handoff' ? "json_extract(document, '$.sourceRootRequestId') = ?" : "json_extract(document, '$.rootRequestId') = ?"); args.push(parsed.rootRequestId) }
    if (parsed.phase) { clauses.push("json_extract(document, '$.phase') = ?"); args.push(parsed.phase) }
    if (parsed.clientRequestId) { clauses.push("json_extract(document, '$.clientRequestId') = ?"); args.push(parsed.clientRequestId) }
    if (parsed.peerGeneration !== undefined) { clauses.push("json_extract(document, '$.generation') = ?"); args.push(parsed.peerGeneration) }
    if (parsed.coalescePeerMessages) clauses.push(`(
      json_extract(document, '$.sourceKind') NOT IN ('message', 'invitation') OR NOT EXISTS (
        SELECT 1 FROM room_documents newer WHERE newer.kind = 'peer_inbox'
          AND newer.room_id = room_documents.room_id
          AND json_extract(newer.document, '$.rootRequestId') = json_extract(room_documents.document, '$.rootRequestId')
          AND json_extract(newer.document, '$.memberId') = json_extract(room_documents.document, '$.memberId')
          AND json_extract(newer.document, '$.generation') = json_extract(room_documents.document, '$.generation')
          AND json_extract(newer.document, '$.sourceKind') IN ('message', 'invitation')
          AND json_extract(newer.document, '$.sourceId') = json_extract(room_documents.document, '$.sourceId')
          AND (json_extract(newer.document, '$.sourceRevision') > json_extract(room_documents.document, '$.sourceRevision')
            OR (json_extract(newer.document, '$.sourceRevision') = json_extract(room_documents.document, '$.sourceRevision')
              AND newer.seq > room_documents.seq))
      ))`)
    if (parsed.memberId) { clauses.push((kind.startsWith('peer_') || kind === 'room_run') ? "json_extract(document, '$.memberId') = ?" :
      "json_extract(document, '$.task.ownerMemberId') = ?"); args.push(parsed.memberId) }
    if (parsed.repositoryId) { clauses.push("json_extract(document, '$.task.repositoryId') = ?"); args.push(parsed.repositoryId) }
    if (parsed.requestId) { clauses.push(kind === 'room_run' ? "json_extract(document, '$.requestId') = ?" : kind.startsWith('peer_') ? "json_extract(document, '$.rootRequestId') = ?" :
      "json_extract(document, '$.task.requestId') = ?"); args.push(parsed.requestId) }
    if (parsed.documentId) { clauses.push(kind === 'message' ? 'id = ?' : "json_extract(document, '$.id') = ?"); args.push(parsed.documentId) }
    if (parsed.deliveryId) { clauses.push("json_extract(document, '$.deliveryId') = ?"); args.push(parsed.deliveryId) }
    if (parsed.originRunId) { clauses.push("json_extract(document, '$.originRunId') = ?"); args.push(parsed.originRunId) }
    if (parsed.threadId) {
      clauses.push("(json_extract(document,'$.threadId') = ? OR EXISTS (SELECT 1 FROM json_each(json_extract(document,'$.discussions')) d WHERE json_extract(d.value,'$.threadId') = ?))")
      args.push(parsed.threadId, parsed.threadId)
    }
    if (parsed.search) {
      if (kind === 'agent_commitment' || kind === 'agent_artifact') {
        clauses.push("instr(lower(COALESCE(json_extract(document,'$.objective'),'') || ' ' || COALESCE(json_extract(document,'$.title'),'') || ' ' || COALESCE(json_extract(document,'$.relativePath'),'') || ' ' || COALESCE(json_extract(document,'$.waitingOn'),'')),lower(?))>0"); args.push(parsed.search)
      } else if (kind === 'agent_identity') {
        clauses.push("instr(lower(COALESCE(json_extract(document,'$.name'),'') || ' ' || COALESCE(json_extract(document,'$.title'),'')),lower(?))>0"); args.push(parsed.search)
      } else if (kind === 'room_run') {
        clauses.push("instr(lower(COALESCE(json_extract(document,'$.input'),'') || ' ' || COALESCE(json_extract(document,'$.memberLabel'),'') || ' ' || COALESCE(json_extract(document,'$.reason'),'') || ' ' || COALESCE(json_extract(document,'$.error'),'')),lower(?))>0")
        args.push(parsed.search)
      } else if (kind === 'message' && parsed.search.length >= 3 && roomIndexReady(db)) {
        clauses.push('seq IN (SELECT rowid FROM room_message_fts WHERE room_message_fts MATCH ?)')
        args.push('"' + parsed.search.replaceAll('"', '""') + '"')
      } else {
        clauses.push("instr(lower(COALESCE(json_extract(document, '$.body'), json_extract(document, '$.task.title'), '')), lower(?)) > 0")
        args.push(parsed.search)
      }
    }
    if (kind === 'room' || kind === 'agent_identity') {
      if (parsed.archivedOnly) clauses.push('archived = 1')
      else if (!parsed.includeArchived) clauses.push('archived = 0')
    }
    if (parsed.beforeSourceSeq !== undefined) {
      if (kind !== 'message') throw new Error('beforeSourceSeq requires message history')
      clauses.push(`(CASE WHEN seq < ? THEN 1 ELSE EXISTS (
        SELECT 1 FROM room_documents r JOIN room_documents m
          ON m.kind = 'message' AND m.id = json_extract(r.document, '$.sourceMessageId')
        WHERE r.kind = 'request' AND r.id = json_extract(room_documents.document, '$.sourceRequestId')
          AND r.room_id = room_documents.room_id AND m.room_id = room_documents.room_id AND m.seq < ?) END)`)
      args.push(parsed.beforeSourceSeq, parsed.beforeSourceSeq)
    }
    if (parsed.beforeSeq !== undefined) { clauses.push('seq < ?'); args.push(parsed.beforeSeq) }
    if (parsed.afterSeq !== undefined) { clauses.push('seq > ?'); args.push(parsed.afterSeq) }
    if (parsed.status !== undefined) {
      const statuses = Array.isArray(parsed.status) ? parsed.status : [parsed.status]
      if (statuses.length === 0) return []
      clauses.push(`status IN (${statuses.map(() => '?').join(',')})`)
      args.push(...statuses)
    }
    if (parsed.privateGeneration !== undefined) {
      clauses.push("COALESCE(json_extract(document,'$.roomSnapshot.privateContextGeneration'),0)=?")
      args.push(parsed.privateGeneration)
    }
    args.push(parsed.limit)
    if (parsed.lifecycleOnly && kind !== 'request') throw new Error('lifecycle projection requires requests')
    const columns = parsed.lifecycleOnly ? `seq,kind,id,room_id,task_id,revision,
      json_object('privateProtocol',json_extract(document,'$.privateProtocol'),'threadId',json_extract(document,'$.threadId'),
        'turnId',json_extract(document,'$.turnId'),'admissionAttempted',json_extract(document,'$.admissionAttempted'),
        'privateContinuation',json_extract(document,'$.privateContinuation.kind'),'status',status,
        'contextGeneration',COALESCE(json_extract(document,'$.roomSnapshot.privateContextGeneration'),0),
        'transcriptEpoch',COALESCE(json_extract(document,'$.roomSnapshot.privateEpoch'),0)) AS document` : parsed.activityOnly ? `seq,kind,id,room_id,task_id,revision,
      CASE kind WHEN 'task' THEN json_object('task',json_object('status',status,'requestId',json_extract(document,'$.task.requestId')))
      WHEN 'request' THEN json_object('status',status,'currentAttentionRequest',
        CASE WHEN ${roomCurrentAttentionRequestSql('room_documents')} THEN 1 ELSE 0 END)
      ELSE json_object('status',status,'taskId',json_extract(document,'$.taskId'),
        'requestId',(SELECT json_extract(t.document,'$.task.requestId') FROM room_documents t WHERE t.kind='task' AND t.id=room_documents.task_id),
        'attention',json_extract(document,'$.attention'), 'applyIntent',json_extract(document,'$.applyIntent'),
        'taskPresent',CASE WHEN ${roomIntegrationHasTaskSql('room_documents')} THEN 1 ELSE 0 END,
        'cancelRequested',json(CASE WHEN json_extract(document,'$.cancelRequested')=1 THEN 'true' ELSE 'false' END))
      END AS document` : parsed.summaryOnly ? `seq,kind,id,room_id,task_id,revision,
      CASE kind WHEN 'request' THEN json_object('status',status,'message',json_object('body',substr(COALESCE(json_extract(document,'$.originalMessage.body'),json_extract(document,'$.message.body')),1,1000)),
        'sourceMessageId',COALESCE(json_extract(document,'$.originalSourceMessageId'),json_extract(document,'$.sourceMessageId')),'error',json_extract(document,'$.error'),'clarification',json_extract(document,'$.clarification'),'continuation',json_extract(document,'$.continuation'),'contextState',json_extract(document,'$.contextState'),
        'rootRequestId',json_extract(document,'$.rootRequestId'),'peerLatestRequestId',json_extract(document,'$.peerLatestRequestId'),
        'collaborationProtocol',json_extract(document,'$.collaborationProtocol'),
        'currentAttentionRequest',CASE WHEN ${roomCurrentAttentionRequestSql('room_documents')} THEN 1 ELSE 0 END)
      WHEN 'agent_memory_job' THEN json_remove(document,'$.snapshot')
      WHEN 'agent_handoff' THEN json_remove(document,'$.sources','$.recipientSnapshot.presetSnapshot','$.recipientSnapshot.agentInstructions','$.body','$.result')
      WHEN 'room_run' THEN json_set(document,'$.input',substr(COALESCE(json_extract(document,'$.input'),''),1,800))
      WHEN 'integration' THEN json_remove(document,'$.diff','$.candidates')
      WHEN 'delivery' THEN json_remove(document,'$.verification','$.changedFiles')
      ELSE document END AS document` : '*'
    const rows = db.prepare(`SELECT ${columns} FROM room_documents WHERE ${clauses.join(' AND ')}
      ORDER BY seq ${parsed.order === 'asc' ? 'ASC' : 'DESC'} LIMIT ?`).all(...args) as DocumentRow[]
    const documents = rows.map((row) => document<T>(row))
    if (kind !== 'message') return documents
    const values = projectRoomReplyCounts(db, documents.map((row) => row.value) as import('../contracts/rooms.js').RoomMessage[])
    return documents.map((row, index) => ({ ...row, value: values[index] as T }))
  }

  async replyPage(input: RoomReplyPageInput) { return roomReplyPage(await this.database(), input) }
  async sidebarPage(input: RoomSidebarQuery) { return queryRoomSidebar(await this.database(), input) }
  async searchRooms(input: RoomSearchQuery) { return queryRoomSearch(await this.database(), input) }
  async roomRepositories() { return queryRoomRepositories(await this.database()) }
  async runSummary(input: RoomRunSummaryQuery) { return queryRoomRunSummary(await this.database(), input) }

  /** Canonical room history and managed portraits remain attachment owners after temporary leases expire. */
  async isAttachmentReferenced(id: string): Promise<boolean> {
    const db = await this.database()
    if (db.prepare("SELECT 1 FROM room_documents WHERE kind='room_avatar' AND id=? LIMIT 1").get(id)) return true
    return Boolean(db.prepare(`SELECT 1 FROM room_documents m WHERE m.kind='message' AND (
      EXISTS(SELECT 1 FROM json_each(m.document,'$.attachmentIds') a WHERE a.value=?) OR
      EXISTS(SELECT 1 FROM json_each(m.document,'$.references') a WHERE json_extract(a.value,'$.kind')='attachment'
        AND json_extract(a.value,'$.attachmentId')=?)) LIMIT 1`).get(id, id))
  }

  async listRooms(options: RoomListOptions = {}): Promise<RoomListPage> {
    const input = RoomListOptionsSchema.parse(options)
    const cursor = input.cursor ? decodeRoomCursor(input.cursor) : undefined
    const db = await this.database()
    const conditions: string[] = [], filterArgs: Array<string | number> = []
    if (input.conversationKind !== 'all') {
      conditions.push("COALESCE(json_extract(room.document,'$.conversationKind'),'group')=?")
      filterArgs.push(input.conversationKind)
    }
    if (input.ids) { conditions.push(`room.id IN (${input.ids.map(() => '?').join(',')})`); filterArgs.push(...input.ids) }
    if (input.repositoryRoot) {
      conditions.push("EXISTS(SELECT 1 FROM json_each(room.document,'$.repositories') repo WHERE json_extract(repo.value,'$.canonicalRoot')=?)")
      filterArgs.push(input.repositoryRoot)
    }
    if (input.attentionOnly) conditions.push(`EXISTS(SELECT 1 FROM room_documents a WHERE a.room_id=room.id AND ${roomAttentionPredicateSql('a')})`)
    const rows = db.prepare(`WITH candidates AS (
      SELECT room.*, COALESCE(json_extract(room.document, '$.pinned'), 0) AS pinned,
        COALESCE((SELECT MAX(message.seq) FROM room_documents message
          WHERE message.kind = 'message' AND message.room_id = room.id
          AND COALESCE(json_extract(message.document, '$.presentationKind'), '') <> 'setup'), 0) AS latest_message_seq
      FROM room_documents room WHERE room.kind = 'room' AND room.archived = ?
      AND json_extract(room.document, '$.deletedAt') IS NULL
      AND instr(lower(COALESCE(json_extract(room.document, '$.name'), '')), lower(?)) > 0
      ${conditions.length ? 'AND ' + conditions.join(' AND ') : ''}
    ), ordered AS (
      SELECT *, CASE WHEN latest_message_seq > 0 THEN latest_message_seq ELSE seq END AS activity_seq FROM candidates
      ${input.unreadOnly ? "WHERE latest_message_seq>COALESCE((SELECT json_extract(read.document,'$.seq') FROM room_documents read WHERE read.kind='read_state' AND read.id=candidates.id),0)" : ''}
    ), page AS (
      SELECT * FROM ordered ${cursor ? 'WHERE (pinned, activity_seq, id) < (?, ?, ?)' : ''}
      ORDER BY pinned DESC, activity_seq DESC, id DESC LIMIT ?
    ) SELECT page.*, CASE WHEN message.id IS NOT NULL THEN json_object(
        'id', message.id,
        'authorKind', json_extract(message.document, '$.authorKind'),
        'authorMemberId', json_extract(message.document, '$.authorMemberId'),
        'authorLabelSnapshot', json_extract(message.document, '$.authorLabelSnapshot'),
        'createdAt', json_extract(message.document, '$.createdAt'),
        'body', substr(COALESCE(json_extract(message.document, '$.body'), ''), 1, ${ROOM_MESSAGE_PREVIEW_INPUT_LIMIT}),
        'attachmentCount', COALESCE(json_array_length(message.document, '$.attachmentIds'), 0)
      ) END AS latest_message
      FROM page LEFT JOIN room_documents message ON message.seq = page.latest_message_seq AND message.kind = 'message'
      ORDER BY page.pinned DESC, page.activity_seq DESC, page.id DESC`).all(
      input.archivedOnly ? 1 : 0,
      input.search ?? '',
      ...filterArgs, ...(cursor ? [cursor.pinned, cursor.activitySeq, cursor.id] : []), input.limit + 1
    ) as Array<DocumentRow & { pinned: number; latest_message_seq: number; activity_seq: number; latest_message: string | null }>
    const visible = rows.slice(0, input.limit)
    const last = visible.at(-1)
    return {
      rooms: visible.map((row) => {
        const projected = row.latest_message ? JSON.parse(row.latest_message) : undefined
        const latestMessage = projected ? RoomLatestMessageSchema.safeParse({
          id: projected.id, authorKind: projected.authorKind,
          authorMemberId: projected.authorMemberId ?? undefined,
          authorLabelSnapshot: projected.authorLabelSnapshot, createdAt: projected.createdAt,
          preview: roomMessagePreview(projected.body), attachmentCount: projected.attachmentCount
        }) : undefined
        return { ...document<import('../contracts/rooms.js').Room>(row), latestMessageSeq: row.latest_message_seq,
          ...(latestMessage?.success ? { latestMessage: latestMessage.data } : {}) }
      }),
      ...(rows.length > input.limit && last ? { nextCursor: Buffer.from(JSON.stringify({
        pinned: last.pinned, activitySeq: last.activity_seq, id: last.id
      })).toString('base64url') } : {})
    }
  }

  async getRequest(requestId: string): Promise<RoomStoreRequest | null> {
    const db = await this.database()
    const row = this.requestRow(db, requestId)
    return row ? {
      requestId,
      fingerprint: row.fingerprint,
      result: JSON.parse(row.result),
      events: JSON.parse(row.events)
    } : null
  }

  async events(roomId: string, sinceSeq = 0, limit = 200): Promise<RoomStoreEvent[]> {
    z.number().int().nonnegative().parse(sinceSeq)
    z.number().int().min(1).max(1000).parse(limit)
    const db = await this.database()
    return (db.prepare('SELECT * FROM room_events WHERE (? = ? OR room_id = ?) AND seq > ? ORDER BY seq ASC LIMIT ?')
      .all(roomId, '*', roomId, sinceSeq, limit) as EventRow[]).map((row) => ({
      seq: row.seq,
      roomId: row.room_id,
      kind: row.kind,
      payload: JSON.parse(row.payload),
      createdAt: row.created_at
    }))
  }
  async latestEventSeq(): Promise<number> {
    return Number((await this.database()).prepare('SELECT COALESCE(MAX(seq), 0) AS seq FROM room_events').get()?.seq ?? 0)
  }
  async requestOutcomes(input: RoomOutcomeQuery) {
    return queryRoomOutcomes(await this.database(), RoomOutcomeQuerySchema.parse(input))
  }
  async eventScope(): Promise<string> {
    return String((await this.database()).prepare("SELECT value FROM room_metadata WHERE key='event_scope'").get()!.value)
  }

  async commit(input: RoomStoreCommit, assertCurrent?: () => void): Promise<RoomStoreCommitResult> {
    const result = await this.commitNow(input, assertCurrent)
    notifyRoomStoreCommit(input)
    return result
  }

  private async commitNow(input: RoomStoreCommit, assertCurrent?: () => void): Promise<RoomStoreCommitResult> {
    // Snapshot caller-owned values before asynchronous initialization can yield.
    const parsed = RoomStoreCommitSchema.parse(JSON.parse(JSON.stringify(input)))
    const fingerprint = parsed.fingerprint ?? createHash('sha256')
      .update(JSON.stringify(canonical(parsed))).digest('hex')
    const db = await this.database()
    return immediateTransaction(db, () => {
      assertCurrent?.()
      // Deduplication precedes CAS: a lost response must replay its original result.
      const prior = this.requestRow(db, parsed.requestId)
      if (prior) {
        if (prior.fingerprint !== fingerprint) {
          throw new RoomStoreConflictError('room request identifier was reused with different content')
        }
        return { duplicate: true, result: JSON.parse(prior.result), events: JSON.parse(prior.events) }
      }
      const checks = new Map<string, number | null>()
      for (const check of parsed.checks) {
        const key = `${check.kind}:${check.id}`
        if (checks.has(key)) throw new RoomStoreConflictError('duplicate document revision check')
        checks.set(key, check.expectedRevision)
        const row = db.prepare('SELECT revision FROM room_documents WHERE kind = ? AND id = ?')
          .get(check.kind, check.id) as { revision: number } | undefined
        const revision = row?.revision ?? null
        if (revision !== check.expectedRevision) {
          throw new RoomStoreConflictError(`room ${check.kind} ${check.id} changed concurrently`, revision)
        }
      }
      const nativeStarts = validateFollowUpLegacyWrites(db, parsed)
      const written = new Set<string>()
      for (const put of parsed.puts) {
        const key = `${put.kind}:${put.id}`
        if (!checks.has(key)) throw new RoomStoreConflictError('room document write requires a revision check')
        if (written.has(key)) throw new RoomStoreConflictError('duplicate document write')
        written.add(key)
        const current = db.prepare('SELECT * FROM room_documents WHERE kind = ? AND id = ?')
          .get(put.kind, put.id) as DocumentRow | undefined
        if (current && (['delivery', 'review', 'artifact', 'rule_version', 'context', 'rule_bundle', 'request_input',
          'peer_inbox', 'peer_publication', 'peer_metric'].includes(put.kind) || put.kind === 'agent_artifact' && JSON.parse(current.document).status === 'version')) {
          throw new RoomStoreConflictError(`room ${put.kind} versions are immutable`, current.revision)
        }
        if (put.kind === 'room_run') {
          const run = RoomRunRecordSchema.parse(put.value)
          if (run.id !== put.id) throw new RoomStoreConflictError('room run id mismatch')
          if (current) {
            const before = RoomRunRecordSchema.parse(JSON.parse(current.document))
            for (const key of ['participantAgentId', 'handoffId', 'id', 'roomId', 'memberId', 'phase', 'clientRequestId', 'rootRequestId', 'taskId',
              'requestId', 'attempt', 'previousRunId', 'contextId', 'generation', 'threadId', 'turnId'] as const) {
              if (before[key] !== undefined && before[key] !== run[key]) {
                throw new RoomStoreConflictError('room run identity cannot change: ' + key, current.revision)
              }
            }
          }
        }
        put.value = validateCollaborationWrite(db, put, current)
        const metadata = record(put.value)
        const roomId = put.roomId ?? (isCollaborationKind(put.kind) ? stringValue(metadata.sourceRoomId) : undefined)
          ?? stringValue(metadata.roomId) ?? (put.kind === 'room' ? put.id : undefined)
        const taskId = put.taskId ?? stringValue(metadata.taskId)
        if (current && (current.room_id !== (roomId ?? null) || current.task_id !== (taskId ?? null))) {
          throw new RoomStoreConflictError('room document ownership cannot change', current.revision)
        }
        const status = stringValue(metadata.status) ?? (put.kind === 'task' ? stringValue(record(metadata.task).status) : undefined)
        const args = [roomId ?? null, taskId ?? null, status ?? null,
          metadata.archivedAt ? 1 : 0, JSON.stringify(put.value)]
        if (args[4] === undefined) throw new Error('room document must be JSON serializable')
        if (current) {
          db.prepare(`UPDATE room_documents SET room_id = ?, task_id = ?, status = ?, archived = ?,
            document = ?, revision = revision + 1 WHERE kind = ? AND id = ?`).run(...args, put.kind, put.id)
        } else {
          db.prepare(`INSERT INTO room_documents
            (room_id, task_id, status, archived, document, kind, id, revision) VALUES (?, ?, ?, ?, ?, ?, ?, 0)`)
            .run(...args, put.kind, put.id)
        }
        if (put.kind === 'message') refreshRoomMessageIndex(db, put.id)
        if (put.kind === 'task' && roomId) projectRoomTask(db, put.id, roomId, put.value)
      }
      validateCollaborationTargets(db, parsed.puts)
      validateFollowUpNativeStarts(db, nativeStarts)
      const now = new Date().toISOString()
      const events: RoomStoreEvent[] = parsed.events.map((event) => {
        const inserted = db.prepare('INSERT INTO room_events (room_id, kind, payload, created_at) VALUES (?, ?, ?, ?)')
          .run(event.roomId, event.kind, JSON.stringify(event.payload ?? null), now)
        return { ...event, payload: event.payload ?? null, seq: Number(inserted.lastInsertRowid), createdAt: now }
      })
      const result = parsed.result ?? null
      db.prepare('INSERT INTO room_requests (id, fingerprint, result, events) VALUES (?, ?, ?, ?)')
        .run(parsed.requestId, fingerprint, JSON.stringify(result), JSON.stringify(events))
      return { duplicate: false, result, events }
    })
  }

  async scrubMemoryData(input: RoomMemoryErasure, assertFence?: () => void): Promise<{ scrubbed: number }> {
    const db = await this.database()
    assertFence?.()
    return eraseRoomMemoryProjections(db, input)
  }

  shrinkMemory(options?: { checkpoint?: boolean }): void {
    // Never lazily open rooms.sqlite solely to reclaim memory.
    if (!this.db || this.closed) return
    try {
      if (options?.checkpoint) this.db.exec('PRAGMA wal_checkpoint(PASSIVE)')
      this.db.exec('PRAGMA shrink_memory')
    } catch {
      // Best-effort release of SQLite page cache when the handle is idle.
    }
  }

  async close(): Promise<void> {
    if (this.indexTimer) clearImmediate(this.indexTimer)
    if (this.closed) return
    this.closed = true
    const database = await this.opening?.catch(() => undefined)
    this.db = undefined
    database?.close()
  }

  async assertOwnership(): Promise<void> {
    if (this.closed) throw new Error('room store is closed')
  }

  private requestRow(db: DatabaseSync, requestId: string): RequestRow | undefined {
    return db.prepare('SELECT fingerprint, result, events FROM room_requests WHERE id = ?')
      .get(requestId) as RequestRow | undefined
  }

  private database(): Promise<DatabaseSync> {
    if (this.closed) return Promise.reject(new Error('room store is closed'))
    return this.opening ??= this.open()
  }

  private async open(): Promise<DatabaseSync> {
    const dir = dirname(this.input.path)
    assertLegacyIndex(dir, this.input.path)
    await mkdir(dir, { recursive: true, mode: 0o700 })
    assertLegacyIndex(dir, this.input.path)
    // Node >=22.19 and Electron's Node both provide this API. Unlike a native
    // addon, its ABI always matches the process that owns canonical room data.
    const db = new DatabaseSync(this.input.path)
    try {
      await chmod(this.input.path, 0o600)
      const previousVersion = Number(db.prepare('PRAGMA user_version').get()?.user_version)
      if (previousVersion > 5) {
        throw new Error('room database was created by a newer Kun version')
      }
      db.exec('PRAGMA journal_mode = WAL; PRAGMA synchronous = FULL; PRAGMA busy_timeout = 5000; PRAGMA cache_size = -1024; PRAGMA temp_store = FILE; PRAGMA mmap_size = 0')
      db.exec(`
        CREATE TABLE IF NOT EXISTS room_documents (
          seq INTEGER PRIMARY KEY AUTOINCREMENT, kind TEXT NOT NULL, id TEXT NOT NULL,
          room_id TEXT, task_id TEXT, revision INTEGER NOT NULL, status TEXT,
          archived INTEGER NOT NULL DEFAULT 0, document TEXT NOT NULL, UNIQUE(kind, id)
        );
        CREATE INDEX IF NOT EXISTS room_documents_room ON room_documents(kind, room_id, seq);
        CREATE INDEX IF NOT EXISTS room_run_scope ON room_documents(kind, room_id, json_extract(document, '$.rootRequestId'), json_extract(document, '$.memberId'), seq);
        CREATE INDEX IF NOT EXISTS room_run_phase ON room_documents(kind, room_id, json_extract(document, '$.phase'), seq);
        CREATE INDEX IF NOT EXISTS room_run_client ON room_documents(kind, room_id, json_extract(document, '$.clientRequestId'), seq);
        CREATE INDEX IF NOT EXISTS room_documents_task ON room_documents(kind, task_id, seq);
        CREATE INDEX IF NOT EXISTS room_documents_status ON room_documents(kind, status, seq);
        CREATE INDEX IF NOT EXISTS room_documents_archived ON room_documents(kind, archived, seq);
        CREATE TABLE IF NOT EXISTS room_events (
          seq INTEGER PRIMARY KEY AUTOINCREMENT, room_id TEXT NOT NULL, kind TEXT NOT NULL,
          payload TEXT NOT NULL, created_at TEXT NOT NULL
        );
        CREATE INDEX IF NOT EXISTS room_events_replay ON room_events(room_id, seq);
        CREATE TABLE IF NOT EXISTS room_requests (
          id TEXT PRIMARY KEY, fingerprint TEXT NOT NULL, result TEXT NOT NULL, events TEXT NOT NULL
        );
      `)
      immediateTransaction(db, () => {
        initializeRoomIndex(db, previousVersion < 2)
        initializeRoomReplyIndex(db)
        initializeRoomProjections(db)
        db.exec("CREATE INDEX IF NOT EXISTS room_peer_root_member ON room_documents(kind, json_extract(document, '$.rootRequestId'), json_extract(document, '$.memberId'), seq);")
        db.exec("CREATE TABLE IF NOT EXISTS room_metadata(key TEXT PRIMARY KEY,value TEXT NOT NULL); INSERT OR IGNORE INTO room_metadata VALUES('event_scope',lower(hex(randomblob(16))));")
        if (previousVersion < 5) validateCollaborationMigration(db)
        initializeCollaborationIndexes(db)
        // Disabling follow-up is a behavioral rollback, not permission to open v5 with a v4 binary.
        db.exec('PRAGMA user_version = 5')
      })
      const backfill = () => {
        if (this.closed) return
        try {
          const messagesReady = backfillRoomIndex(db)
          const outcomesReady = backfillRoomProjections(db)
          if (!messagesReady || !outcomesReady) { this.indexTimer = setImmediate(backfill); this.indexTimer.unref() }
        } catch { /* Search remains correct using its bounded query fallback. */ }
      }
      this.indexTimer = setImmediate(backfill)
      this.indexTimer.unref()
      this.db = db
      return db
    } catch (error) {
      db.close()
      throw error
    }
  }
}

function immediateTransaction<T>(db: DatabaseSync, operation: () => T): T {
  db.exec('BEGIN IMMEDIATE')
  try {
    const value = operation()
    db.exec('COMMIT')
    return value
  } catch (error) {
    db.exec('ROLLBACK')
    throw error
  }
}

function document<T>(row: DocumentRow): RoomStoredDocument<T> {
  return {
    kind: row.kind, id: row.id, revision: row.revision, seq: row.seq,
    ...(row.room_id ? { roomId: row.room_id } : {}),
    ...(row.task_id ? { taskId: row.task_id } : {}),
    value: JSON.parse(row.document) as T
  }
}
function record(value: unknown): Record<string, unknown> {
  return typeof value === 'object' && value !== null ? value as Record<string, unknown> : {}
}
function stringValue(value: unknown): string | undefined {
  return typeof value === 'string' && value ? value : undefined
}
function canonical(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonical)
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value).sort(([a], [b]) => a.localeCompare(b))
      .map(([key, child]) => [key, canonical(child)]))
  }
  return value
}

function decodeRoomCursor(value: string) {
  try {
    return z.object({ pinned: z.union([z.literal(0), z.literal(1)]), activitySeq: z.number().int().nonnegative(),
      id: z.string().min(1).max(256) }).strict().parse(JSON.parse(Buffer.from(value, 'base64url').toString('utf8')))
  } catch {
    throw new z.ZodError([{ code: 'custom', path: ['cursor'], message: 'invalid room page cursor' }])
  }
}
