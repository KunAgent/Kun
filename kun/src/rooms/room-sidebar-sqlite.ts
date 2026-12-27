import { RoomNotificationPreferenceSchema, roomNotificationsMuted } from '../contracts/room-experience.js'
import { createHash } from 'node:crypto'
import type { DatabaseSync } from 'node:sqlite'
import { z } from 'zod'
import { AgentIdentitySchema, type AgentIdentity } from '../contracts/agent-identities.js'
import { RoomSidebarQuery, type RoomSidebarEntry, type RoomSidebarPage, type RoomSidebarWorkbenchTask } from '../contracts/room-sidebar.js'
import type { WorkbenchLink } from '../contracts/workbench-links.js'
import { roomAttentionPredicateSql } from './room-activity-predicates.js'
import { roomMessagePreview } from './room-message-preview.js'
import { RoomSchema, type RoomMember, type RoomMessage } from '../contracts/rooms.js'

const Cursor = z.object({ scope: z.string(), pinned: z.number().int().min(0).max(1), activitySeq: z.number().int().nonnegative(), id: z.string() }).strict()
/** One keyset of persisted conversations; the Agent directory is a separate surface. */
export function queryRoomSidebar(db: DatabaseSync, raw: RoomSidebarQuery): RoomSidebarPage {
  const input = RoomSidebarQuery.parse(raw)
  const { cursor: encoded, limit, ...filter } = input
  const scope = createHash('sha256').update(JSON.stringify(filter)).digest('hex')
  let cursor: z.infer<typeof Cursor> | undefined
  if (encoded) {
    try { cursor = Cursor.parse(JSON.parse(Buffer.from(encoded, 'base64url').toString('utf8'))) }
    catch { throw new z.ZodError([{ code: 'custom', path: ['cursor'], message: 'invalid sidebar cursor' }]) }
    if (cursor.scope !== scope) throw new z.ZodError([{ code: 'custom', path: ['cursor'], message: 'sidebar cursor scope changed' }])
  }
  const conditions = ['s.deleted=?'], args: Array<string | number> = [input.deletedOnly ? 1 : 0]
  if (!input.deletedOnly) { conditions.push('s.archived=?'); args.push(input.archivedOnly ? 1 : 0) }
  if (input.kind === 'all') {
    if (!input.deletedOnly) conditions.push("conversation_kind IN ('user_agent','group')")
  } else { conditions.push('conversation_kind=?'); args.push(input.kind === 'agents' ? 'user_agent' : input.kind) }
  if (input.search) { conditions.push("instr(lower(name || ' ' || title),lower(?))>0"); args.push(input.search) }
  if (input.repositoryRoot) {
    conditions.push("EXISTS(SELECT 1 FROM json_each(room_document,'$.repositories') repo WHERE json_extract(repo.value,'$.canonicalRoot')=?)")
    args.push(input.repositoryRoot)
  }
  if (input.unreadOnly) conditions.push('message_seq>read_seq')
  if (input.attentionOnly) conditions.push('attention_count>0')
  // Persisted private rooms remain conversations before the first message.
  // Unused Agent identities never enter this room-based projection.
  const rows = db.prepare(`WITH entries AS (
    SELECT 'room:' || r.id AS stable_id,
      CASE WHEN json_extract(r.document,'$.conversationKind')='user_agent'
        THEN json_extract(r.document,'$.members[0].participantAgentId') END AS agent_id,
      a.document AS agent_document, r.id AS room_id, r.document AS room_document,
      COALESCE(json_extract(r.document,'$.conversationKind'),'group') AS conversation_kind,
      COALESCE(json_extract(a.document,'$.name'),json_extract(r.document,'$.name')) AS name,
      COALESCE(json_extract(a.document,'$.title'),json_extract(r.document,'$.description'),'') AS title,
      r.archived AS archived,
      CASE WHEN json_extract(r.document,'$.deletedAt') IS NULL THEN 0 ELSE 1 END AS deleted,
      COALESCE(json_extract(r.document,'$.pinned'),0) AS pinned, r.seq AS created_seq
    FROM room_documents r LEFT JOIN room_documents a ON a.kind='agent_identity'
      AND a.id=json_extract(r.document,'$.members[0].participantAgentId')
      AND json_extract(r.document,'$.conversationKind')='user_agent'
    WHERE r.kind='room'
  ), summaries AS (
    SELECT e.*,
      (SELECT p.document FROM room_documents p WHERE p.kind='room_preference' AND p.id=e.room_id) AS notification_preference,
      COALESCE((SELECT m.seq FROM room_documents m WHERE m.kind='message' AND m.room_id=e.room_id
        AND COALESCE(json_extract(m.document,'$.status'),'final')<>'streaming'
        AND COALESCE(json_extract(m.document,'$.presentationKind'),'')<>'setup'
        ORDER BY m.seq DESC LIMIT 1),0) AS message_seq,
      COALESCE((SELECT json_extract(r.document,'$.seq') FROM room_documents r WHERE r.kind='read_state' AND r.id=e.room_id),0) AS read_seq,
      (SELECT COUNT(DISTINCT CASE WHEN t.kind='request' THEN 'request:' || t.id
        WHEN t.kind='workbench_link' THEN 'workbench:' || t.id
        WHEN COALESCE(json_extract(t.document,'$.task.requestId'),json_extract(t.document,'$.requestId')) IS NOT NULL
          THEN 'request:' || COALESCE(json_extract(t.document,'$.task.requestId'),json_extract(t.document,'$.requestId'))
        ELSE 'task:' || COALESCE(t.task_id,json_extract(t.document,'$.taskId'),t.id) END)
        FROM room_documents t WHERE t.room_id=e.room_id AND ${roomAttentionPredicateSql('t')}) AS attention_count,
      (SELECT COUNT(DISTINCT CASE WHEN r.kind='request' THEN 'request:' || r.id
        WHEN r.kind='workbench_link' THEN 'workbench:' || r.id
        WHEN r.kind='room_run' THEN 'run:' || r.id ELSE 'task:' || COALESCE(r.task_id,json_extract(r.document,'$.taskId'),r.id) END)
        FROM room_documents r WHERE
        (r.room_id=e.room_id AND ((r.kind='task' AND r.status IN ('queued','running','waiting_dependency','stopping')) OR
          (r.kind='request' AND r.status IN ('pending','running','stopping')) OR
          (r.kind='workbench_link' AND COALESCE(json_extract(r.document,'$.kind'),'')<>'watch' AND r.status IN ('queued','running')) OR
          (r.kind='integration' AND r.status IN ('preparing','validating')))) OR
        (r.kind='room_run' AND r.status IN ('queued','running','recovery_required') AND (
          (e.agent_id IS NOT NULL AND json_extract(r.document,'$.participantAgentId')=e.agent_id) OR
          (e.agent_id IS NULL AND r.room_id=e.room_id AND json_extract(r.document,'$.phase') IN ('discussion','triage','conversation'))))) AS running_count,
      (SELECT COUNT(DISTINCT CASE WHEN r.kind='workbench_link' THEN 'workbench:' || r.id
        ELSE 'task:' || COALESCE(r.task_id,json_extract(r.document,'$.taskId'),r.id) END)
        FROM room_documents r WHERE r.room_id=e.room_id AND
        ((r.kind='task' AND r.status IN ('queued','running','waiting_dependency','stopping')) OR
          (r.kind='workbench_link' AND COALESCE(json_extract(r.document,'$.kind'),'')<>'watch' AND r.status IN ('queued','running')) OR
          (r.kind='integration' AND r.status IN ('preparing','validating')))) AS task_running_count
    FROM entries e
  ), ordered AS (
    SELECT s.*, CASE WHEN s.message_seq>0 THEN s.message_seq ELSE s.created_seq END AS activity_seq,
      CASE WHEN m.id IS NOT NULL THEN json_object('id',m.id,'authorKind',json_extract(m.document,'$.authorKind'),
      'authorLabelSnapshot',json_extract(m.document,'$.authorLabelSnapshot'),'createdAt',json_extract(m.document,'$.createdAt'),
      'body',substr(COALESCE(json_extract(m.document,'$.body'),''),1,2000),
      'attachmentIds',json(COALESCE(json_extract(m.document,'$.attachmentIds'),'[]'))) END AS latest_message
    FROM summaries s LEFT JOIN room_documents m ON m.kind='message' AND m.seq=s.message_seq
    WHERE ${conditions.join(' AND ')}
  ) SELECT * FROM ordered ${cursor ? 'WHERE (pinned,activity_seq,stable_id)<(?,?,?)' : ''}
  ORDER BY pinned DESC, activity_seq DESC, stable_id DESC LIMIT ?`).all(...args,
    ...(cursor ? [cursor.pinned, cursor.activitySeq, cursor.id] : []), limit + 1) as Array<{
      stable_id: string; agent_document: string | null; agent_id: string | null; room_document: string | null; room_id: string | null
      conversation_kind: RoomSidebarEntry['kind']; name: string; title: string; archived: number; pinned: number; activity_seq: number
      notification_preference: string | null; latest_message: string | null; message_seq: number; read_seq: number; running_count: number; task_running_count: number; attention_count: number; deleted: number
    }>
  const page = rows.slice(0, limit), last = page.at(-1)
  const rooms = page.map((row) => row.room_document ? RoomSchema.parse(JSON.parse(row.room_document)) : undefined)
  const memberAgents = currentAgentIdentities(db, rooms.flatMap((room, index) => page[index].conversation_kind === 'user_agent' || !room ? []
    : room.members.flatMap((member) => member.participantAgentId ? [member.participantAgentId] : [])))
  const workbenchByRoom = workbenchTasksForRooms(db, page.flatMap((row) => row.room_id ? [row.room_id] : []))
  return { entries: page.map((row, index) => {
    const agent = row.agent_document ? AgentIdentitySchema.parse(JSON.parse(row.agent_document)) : undefined
    const room = rooms[index]
    const preference = row.notification_preference ? RoomNotificationPreferenceSchema.safeParse(JSON.parse(row.notification_preference)) : undefined
    const message = row.latest_message ? JSON.parse(row.latest_message) as RoomMessage : undefined
    const workbenchTasks = row.room_id ? workbenchByRoom.get(row.room_id) : undefined
    return { id: row.stable_id, agentId: row.agent_id ?? undefined, roomId: row.room_id ?? undefined,
      name: row.name, title: row.title, notificationsMuted: preference?.success ? roomNotificationsMuted(preference.data) : false,
      ...(room?.project ? { projectPriority: room.project.priority } : {}),
      ...(agent?.archivedAt ? { agentArchived: true } : {}),
      avatar: agent?.avatar ?? (row.conversation_kind === 'user_agent' ? undefined : room?.avatar),
      kind: row.conversation_kind, members: room ? presentMembers(room.members, memberAgents) : [],
      activitySeq: row.activity_seq, pinned: Boolean(row.pinned), archived: Boolean(row.archived), deleted: Boolean(row.deleted), latestMessageSeq: row.message_seq, readSeq: row.read_seq,
      runningCount: row.running_count, taskRunningCount: row.task_running_count, attentionCount: row.attention_count,
      ...(workbenchTasks?.length ? { workbenchTasks } : {}),
      latestMessage: message ? { id: message.id, authorKind: message.authorKind, authorLabelSnapshot: message.authorLabelSnapshot,
        createdAt: message.createdAt, preview: roomMessagePreview(message.body), attachmentCount: message.attachmentIds.length } : undefined }
  }), ...(rows.length > limit && last ? { nextCursor: Buffer.from(JSON.stringify({ scope, pinned: last.pinned,
    activitySeq: last.activity_seq, id: last.stable_id })).toString('base64url') } : {}) }
}

const TREE_STATUS_ORDER: Record<string, number> = {
  needs_attention: 0, awaiting_confirmation: 1, plan_ready: 2, running: 3, queued: 4, waiting: 5, recovery_required: 6
}

/** Loads bounded live/attention/waiting workbench tasks per room for the sidebar Chat Tree. */
function workbenchTasksForRooms(db: DatabaseSync, roomIds: string[]): Map<string, RoomSidebarWorkbenchTask[]> {
  const unique = [...new Set(roomIds)]
  const byRoom = new Map<string, RoomSidebarWorkbenchTask[]>()
  if (!unique.length) return byRoom
  const nowIso = new Date().toISOString()
  for (let offset = 0; offset < unique.length; offset += 200) {
    const chunk = unique.slice(offset, offset + 200)
    const rows = db.prepare(`SELECT room_id, document FROM room_documents
      WHERE kind='workbench_link' AND room_id IN (${chunk.map(() => '?').join(',')})
      AND status IN ('needs_attention','awaiting_confirmation','plan_ready','running','queued','waiting','recovery_required')
      AND COALESCE(json_extract(document,'$.kind'),'')<>'watch'
      ORDER BY seq DESC LIMIT 400`).all(...chunk) as Array<{ room_id: string; document: string }>
    for (const row of rows) {
      let link: WorkbenchLink
      try { link = JSON.parse(row.document) as WorkbenchLink } catch { continue }
      if (link.kind === 'watch') continue
      const list = byRoom.get(row.room_id) ?? []
      list.push({
        id: link.id,
        kind: link.kind,
        surface: link.surface,
        title: link.request.title,
        status: link.status,
        ...(link.threadId ? { threadId: link.threadId } : {}),
        ...(link.messageId ? { messageId: link.messageId } : {}),
        ...(link.request.workspaceRoot ? { workspaceRoot: link.request.workspaceRoot } : {}),
        ...(link.attention?.summary ? { attentionSummary: link.attention.summary } : {}),
        ...(link.waitReason ? { waitReason: link.waitReason } : {}),
        ...(link.waitUntil ? { waitUntil: link.waitUntil } : {}),
        ...(link.snoozedUntil && link.snoozedUntil > nowIso ? { snoozedUntil: link.snoozedUntil } : {}),
        updatedAt: link.updatedAt
      })
      byRoom.set(row.room_id, list)
    }
  }
  for (const [roomId, list] of byRoom) {
    list.sort((a, b) => {
      const aSnoozed = a.snoozedUntil ? 1 : 0
      const bSnoozed = b.snoozedUntil ? 1 : 0
      return aSnoozed - bSnoozed ||
        (TREE_STATUS_ORDER[a.status] ?? 9) - (TREE_STATUS_ORDER[b.status] ?? 9) ||
        b.updatedAt.localeCompare(a.updatedAt)
    })
    byRoom.set(roomId, list.slice(0, 8))
  }
  return byRoom
}

/** Group mosaics show each Agent as it is now, like AgentIdentityService.present() does for open rooms. */
function presentMembers(members: RoomMember[], agents: ReadonlyMap<string, AgentIdentity>): RoomMember[] {
  return members.map((member) => {
    const agent = member.participantAgentId ? agents.get(member.participantAgentId) : undefined
    return agent ? { ...member, displayName: agent.name, avatar: agent.avatar, agentTitle: agent.title } : member
  })
}

function currentAgentIdentities(db: DatabaseSync, ids: string[]): Map<string, AgentIdentity> {
  const unique = [...new Set(ids)], agents = new Map<string, AgentIdentity>()
  for (let offset = 0; offset < unique.length; offset += 400) {
    const chunk = unique.slice(offset, offset + 400)
    const rows = db.prepare(`SELECT id, document FROM room_documents WHERE kind='agent_identity' AND id IN (${chunk.map(() => '?').join(',')})`)
      .all(...chunk) as Array<{ id: string; document: string }>
    for (const row of rows) agents.set(row.id, AgentIdentitySchema.parse(JSON.parse(row.document)))
  }
  return agents
}
