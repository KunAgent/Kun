import { ROOM_REQUEST_ATTENTION_STATUSES } from './room-activity-predicates.js'
import type { RoomStore } from './room-store.js'
import type { WorkbenchLink } from '../contracts/workbench-links.js'
import { isWorkbenchLinkSnoozed } from '../workbench-bridge/usage-limit-wait.js'

const taskRunning = ['queued', 'running', 'waiting_dependency', 'stopping']
const taskAttention = ['needs_input', 'needs_approval', 'recovery_required', 'failed', 'awaiting_acceptance']
const integrationRunning = ['preparing', 'validating']
const integrationAttention = ['recovery_required', 'conflict', 'ready', 'failed']
const workbenchRunning = ['queued', 'running']
const workbenchAttention = ['needs_attention', 'awaiting_confirmation', 'plan_ready', 'recovery_required']
type ActivityProjection = {
  task?: { status: string; requestId?: string }
  requestId?: string
  taskId?: string
  status?: string
  cancelRequested?: boolean
  attention?: { approvalIds: string[]; userInputIds: string[] } | null
  applyIntent?: unknown
  currentAttentionRequest?: number | boolean
  taskPresent?: number | boolean
}

/** Count unique tasks per category, including their independently running integrations. */
export async function roomActivitySummary(store: RoomStore, roomId?: string) {
  const running = new Set<string>()
  const attention = new Set<string>()
  const deletedRooms = new Map<string, boolean>()
  const deleted = async (id: string): Promise<boolean> => {
    if (!deletedRooms.has(id)) deletedRooms.set(id, Boolean((await store.get<{ deletedAt?: string }>('room', id))?.value.deletedAt))
    return deletedRooms.get(id)!
  }
  if (roomId && await deleted(roomId)) return { runningCount: 0, attentionCount: 0, attentionKeys: [] }
  for (const kind of ['task', 'integration', 'request'] as const) {
    let afterSeq: number | undefined
    for (;;) {
      const rows = await store.list<ActivityProjection>(kind, { roomId, order: 'asc', afterSeq, limit: 1000,
        activityOnly: true,
        status: kind === 'task' ? [...taskRunning, ...taskAttention] : kind === 'request' ?
          ['pending', 'running', 'stopping', 'needs_input', 'failed', 'recovery_required'] : [...integrationRunning, ...integrationAttention] })
      for (const row of rows) {
        if (await deleted(row.roomId!)) continue
        const value = row.value
        const key = JSON.stringify([row.roomId, kind === 'task' ? row.id : row.taskId ?? value.taskId ?? row.id])
        const requestId = kind === 'request' ? row.id : value.task?.requestId ?? value.requestId
        const attentionKey = requestId ? JSON.stringify([row.roomId, 'request', requestId]) : key
        if (kind === 'task') {
          if (taskRunning.includes(value.task?.status ?? '')) running.add(key)
          if (taskAttention.includes(value.task?.status ?? '')) attention.add(attentionKey)
        } else if (kind === 'request') {
          if (['pending', 'running', 'stopping'].includes(value.status ?? '')) running.add(attentionKey)
          if (value.currentAttentionRequest &&
            (ROOM_REQUEST_ATTENTION_STATUSES as readonly string[]).includes(value.status ?? '')) {
            attention.add(attentionKey)
          }
        } else {
          if (!value.taskPresent) continue
          if (value.status === 'failed' && value.cancelRequested && !value.applyIntent) continue
          if (integrationRunning.includes(value.status ?? '')) running.add(key)
          if (integrationAttention.includes(value.status ?? '') || value.applyIntent ||
            value.attention?.approvalIds?.length || value.attention?.userInputIds?.length) attention.add(attentionKey)
        }
      }
      if (rows.length < 1000) break
      afterSeq = rows.at(-1)!.seq
    }
  }
  const nowMs = Date.now()
  let wbAfterSeq: number | undefined
  for (;;) {
    const wbRows = await store.list<WorkbenchLink>('workbench_link', {
      roomId, order: 'asc', afterSeq: wbAfterSeq, limit: 1000,
      status: [...workbenchRunning, ...workbenchAttention]
    })
    for (const row of wbRows) {
      if (!row.roomId || await deleted(row.roomId)) continue
      const link = row.value
      if (link.kind === 'watch') continue
      const key = JSON.stringify([row.roomId, 'workbench', row.id])
      if (workbenchRunning.includes(link.status)) running.add(key)
      if (workbenchAttention.includes(link.status) && !isWorkbenchLinkSnoozed(link, nowMs)) {
        attention.add(key)
      }
    }
    if (wbRows.length < 1000) break
    wbAfterSeq = wbRows.at(-1)!.seq
  }
  return { runningCount: running.size, attentionCount: attention.size, attentionKeys: [...attention] }
}
