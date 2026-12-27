import type { RoomReminder } from '../contracts/room-reminders.js'
import type { WorkbenchLink } from '../contracts/workbench-links.js'
import { resolveWorkbenchPolicy } from '../contracts/workbench-policy.js'
import type { AgentIdentity } from '../contracts/agent-identities.js'
import { roomFingerprint } from './room-fingerprint.js'
import type { RoomStore } from './room-store.js'

type Check = NonNullable<RoomReminder['history']>[number]
export function recordCheck(reminder: RoomReminder, check: Check): Check[] {
  const history = reminder.history ?? []
  // A condition can be polled every minute. Keep the start of the wait, not twelve copies.
  if (reminder.deferredReason === check.status && history[0]?.status === check.status) return history
  return [check, ...history.slice(0, 11)]
}

/** No prompt, content reads, dispatch, or model wake. Only inspect links in this private room. */
export async function checkWorkbench(store: RoomStore, reminder: Pick<RoomReminder, 'memberId' | 'roomId' | 'participantAgentId' | 'lastFinding'>, agent: AgentIdentity, now: string) {
  const policy = resolveWorkbenchPolicy(agent.workbench)
  const at = Date.parse(now)
  const findings: { key: string; text: string }[] = []
  let afterSeq: number | undefined
  let partial = false
  for (;;) {
    const page = await store.list<WorkbenchLink>('workbench_link', {
      roomId: reminder.roomId, participantAgentId: reminder.participantAgentId,
      status: ['awaiting_confirmation', 'needs_attention', 'plan_ready', 'recovery_required', 'running', 'queued'],
      order: 'asc', limit: 100, afterSeq
    })
    for (const { value: link } of page) {
      if (link.memberId !== reminder.memberId || link.userTookOver || link.cancelRequested ||
        (link.snoozedUntil && Date.parse(link.snoozedUntil) > at)) continue
      if (policy[link.surface] === 'off') { partial = true; continue }
      const idle = link.status === 'queued' || link.status === 'running'
      if (idle && at - Date.parse(link.updatedAt) < 30 * 60_000) continue
      const label = idle ? '已 30 分钟无状态更新' : link.status === 'awaiting_confirmation' || link.status === 'plan_ready'
        ? '待确认' : '需要处理'
      findings.push({ key: `${link.id}:${link.status}`, text: `${label}：${link.request.title}` })
    }
    if (page.length < 100) break
    afterSeq = page.at(-1)!.seq
  }
  const unavailable = partial || (policy.code === 'off' && policy.work === 'off')
  const lastFinding = findings.length ? roomFingerprint(findings.map(item => item.key).sort())
    : unavailable ? reminder.lastFinding : undefined
  const status: Check['status'] = !findings.length && unavailable ? 'unavailable'
    : lastFinding ? lastFinding === reminder.lastFinding ? 'unchanged' : 'alert'
      : reminder.lastFinding ? 'recovered' : 'clear'
  const body = status === 'alert' ? [`后台巡视 · ${findings.length} 项需要关注`, ...findings.slice(0, 5).map(item => item.text),
    '请在当前私聊的任务面板查看。'].join('\n') : status === 'recovered' ? '后台巡视：此前关注的任务已不再需要提醒。' : undefined
  return { lastFinding, body, status }
}

type Request = import('./room-runtime-types.js').RoomRequestState
type Commit = import('./room-store.js').RoomStoreCommit

/** Stage the notification receipt with the chat message. Never silence a human turn. */
export async function stagePatrolNotice(store: RoomStore, commit: Commit, message: import('../contracts/rooms.js').RoomMessage) {
  if (!message.sourceRequestId?.startsWith('reminder-fire:')) return true
  const request = await store.get<Request>('request', message.sourceRequestId)
  const wake = request?.value.privateReminder
  if (!wake || !request?.value.privateLookAround?.onlyChanges) return true
  if (message.deliveryPhase !== 'final' || message.body.trim() === 'NO_REPLY') return false
  const row = await store.get<RoomReminder>('room_reminder', wake.reminderId)
  if (!row || row.roomId !== message.roomId || row.value.status === 'cancelled') return false
  const history = row.value.history ?? []
  const item = history.find(entry => entry.requestId === request.id)
  if (!item || item.status !== 'queued') return false
  const lastFinding = roomFingerprint([message.body.trim().replace(/\s+/g, ' '), message.references])
  const duplicate = lastFinding === row.value.lastFinding
  item.status = duplicate ? 'unchanged' : 'sent'
  const value = { ...row.value, history, lastFinding }
  const check = { kind: 'room_reminder' as const, id: row.id, expectedRevision: row.revision }
  const put = { kind: 'room_reminder' as const, id: row.id, roomId: row.roomId, value }
  if (duplicate) {
    await store.commit({ requestId: `patrol-duplicate:${request.id}`, checks: [check], puts: [put],
      events: [{ roomId: message.roomId, kind: 'room.reminder.updated', payload: { reminderId: row.id } }] })
    return false
  }
  commit.checks!.push(check)
  commit.puts!.push(put)
  commit.events!.push({ roomId: message.roomId, kind: 'room.reminder.updated', payload: { reminderId: row.id } })
  return true
}

export async function settleReminderCheck(store: RoomStore, request: Request) {
  if (!request.privateReminder || !['completed', 'failed', 'cancelled'].includes(request.status)) return
  const row = await store.get<RoomReminder>('room_reminder', request.privateReminder.reminderId)
  if (!row || row.roomId !== request.roomId) return
  const item = row.value.history?.find(entry => entry.requestId === request.id)
  if (!item || item.status !== 'queued') return
  const run = request.privateRunId ? await store.get<import('../contracts/room-runs.js').RoomRunRecord>('room_run', request.privateRunId) : null
  item.status = request.status !== 'completed' ? 'failed' : run?.value.publishedMessageId ? 'sent' : 'silent'
  if (item.status === 'silent' && row.value.firedRequestId === request.id) delete row.value.lastFinding
  await store.commit({ requestId: `patrol-finish:${request.id}`,
    checks: [{ kind: 'room_reminder', id: row.id, expectedRevision: row.revision }],
    puts: [{ kind: 'room_reminder', id: row.id, roomId: row.roomId, value: row.value }],
    events: [{ roomId: request.roomId, kind: 'room.reminder.updated', payload: { reminderId: row.id } }] })
}
