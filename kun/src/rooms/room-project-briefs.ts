import { KUN_DEFAULT_AGENT_ID } from '../contracts/agent-identities.js'
import { RoomMessageSchema, type Room } from '../contracts/rooms.js'
import { isBoundGmailSensitiveRoom } from '../gmail/thread-data-state.js'
import { interactionId } from './room-interaction-store.js'
import type { AgentImConnection } from './room-im-connections.js'
import type { RoomRuntimeDeps } from './room-runtime-types.js'
import { availableLead, kunRoomId, projectCounts, sharedProjects } from './room-projects.js'

export function localBriefDay(now: Date) {
  if (!Number.isFinite(now.getTime()) || now.getHours() < 9) return
  return [now.getFullYear(), String(now.getMonth() + 1).padStart(2, '0'), String(now.getDate()).padStart(2, '0')].join('-')
}

type Counts = Awaited<ReturnType<typeof projectCounts>>
type Notice = { day: string; connections: string[]; sources: Array<{ id: string; revision: number; counts: Counts }> }
const briefId = (day: string) => interactionId('project-brief', kunRoomId, day)
const noticeId = (day: string) => interactionId('project-notice', kunRoomId, day)
const eligible = (c: AgentImConnection) => c.enabled && !c.disconnectedAt && c.roomId === kunRoomId &&
  c.agentId === KUN_DEFAULT_AGENT_ID && (c.provider === 'feishu' || c.provider === 'weixin')

// The wall clock day and the CAS live in durable storage. A restart never replays yesterday's summary.
export async function publishProjectBriefs(deps: RoomRuntimeDeps, now = new Date()) {
  const day = localBriefDay(now)
  if (!day) return
  const { store } = deps
  const kun = await store.get<Room>('room', kunRoomId)
  if (!kun || kun.value.id !== kunRoomId || await isBoundGmailSensitiveRoom(deps.threadStore, kunRoomId)) return
  const lead = await availableLead(store, kun.value)
  if (!lead || lead.id !== KUN_DEFAULT_AGENT_ID) return
  const desktop = !await store.getRequest(briefId(day))
  const mobile = !await store.getRequest(noticeId(day))
  if (!desktop && !mobile) return
  const projects = (await sharedProjects(deps)).filter(({ row }) => {
    const p = row.value.project!
    return !p.paused && ((desktop && p.dailyBrief) || (mobile && p.notifyIm))
  })
  if (!projects.length) return
  const summaries = []
  for (const project of projects.slice(0, 450)) {
    summaries.push({ ...project, counts: await projectCounts(deps, project.row.value, now.getTime()) })
  }
  const checks = [kun, lead, ...summaries.flatMap(s => [s.row, s.agent])]
    .map(({ kind, id, revision }) => ({ kind, id, expectedRevision: revision }))
  const lines = summaries.filter(s => s.row.value.project!.dailyBrief).map(({ row, counts: c }) => {
    const name = row.value.name.replace(/[\r\n]/g, ' ')
    return `P${row.value.project!.priority} ${name} · 待处理 ${c.pending}，进行中 ${c.running}，计划 ${c.planned}，已完成 ${c.completed}（已验收 ${c.accepted}），失败 ${c.failed}`
  })
  if (desktop && lines.length) {
    const id = briefId(day)
    const message = RoomMessageSchema.parse({ id, roomId: kunRoomId, messageSeq: 1, authorKind: 'system',
      authorLabelSnapshot: 'Kun', status: 'final', createdAt: now.toISOString(), bodyRevision: 0, mentionMemberIds: [],
      attachmentIds: [], body: [`每日项目简报 · ${day}`, ...lines].join('\n').slice(0, 64000) })
    await store.commit({ requestId: id, checks: [...checks, { kind: 'message', id, expectedRevision: null }],
      puts: [{ kind: 'message', id, roomId: kunRoomId, value: message }],
      events: [{ roomId: kunRoomId, kind: 'message.created', payload: { id } }] })
  }
  const sources = summaries.filter(s => s.row.value.project!.notifyIm)
    .map(({ row, counts }) => ({ id: row.id, revision: row.revision, counts }))
  if (!mobile || !sources.length) return
  const connections = (await store.list<AgentImConnection>('agent_im_connection', { roomId: kunRoomId, limit: 1000 }))
    .filter(c => eligible(c.value)).map(c => c.id)
  if (!connections.length) return
  const id = noticeId(day)
  // Separate from room messages. No generic message, request root or stored free-form text can be exported here.
  await store.commit({ requestId: id, checks: [...checks, { kind: 'project_notice', id, expectedRevision: null }],
    puts: [{ kind: 'project_notice', id, roomId: kunRoomId, value: { day, connections, sources } satisfies Notice }] })
}

export async function projectNotice(deps: RoomRuntimeDeps, connection: AgentImConnection, now = new Date()) {
  const day = localBriefDay(now)
  if (!day || !eligible(connection)) return
  const id = noticeId(day)
  const row = await deps.store.get<Notice>('project_notice', id)
  if (!row || row.roomId !== kunRoomId || row.value.day !== day || !row.value.connections.includes(connection.id) ||
    await isBoundGmailSensitiveRoom(deps.threadStore, kunRoomId)) return
  let pending = 0, running = 0, completed = 0, failed = 0, projects = 0
  for (const source of row.value.sources) {
    const current = await deps.store.get<Room>('room', source.id)
    const p = current?.value.project
    if (!current || current.revision !== source.revision || !p?.shareWithKun || !p.notifyIm || p.paused ||
      !await availableLead(deps.store, current.value) || await isBoundGmailSensitiveRoom(deps.threadStore, source.id)) continue
    const c = source.counts
    if (![c.pending, c.running, c.completed, c.failed].every(n => Number.isSafeInteger(n) && n >= 0)) continue
    pending += c.pending; running += c.running; completed += c.completed; failed += c.failed; projects++
  }
  if (!projects) return
  return { id, text: `Kun 项目进度：待处理 ${pending}，进行中 ${running}，已完成 ${completed}，失败 ${failed}。请在 Kun 中查看详情。` }
}
