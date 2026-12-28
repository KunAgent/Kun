import type { TopicBriefWaitingItem } from '../contracts/topic-brief.js'
import type { TaskWorkspaceRecord } from '../contracts/task-workspace.js'

const TASK_WORKSPACE_ID = /\btws_[a-z0-9]+\b/i

export function waitingItemWorkspaceId(item: TopicBriefWaitingItem): string | undefined {
  const explicit = item.workspaceId?.trim()
  if (explicit) return explicit
  return `${item.title}\n${item.detail}`.match(TASK_WORKSPACE_ID)?.[0]
}

export function waitingItemMatchesWorkspace(
  item: TopicBriefWaitingItem,
  record: Pick<TaskWorkspaceRecord, 'workspaceId' | 'label' | 'unitId'>
): boolean {
  if (item.answeredAt) return false
  if (item.workspaceId && item.workspaceId === record.workspaceId) return true
  if (item.workerId && record.unitId && item.workerId === record.unitId) return true
  const haystack = `${item.title}\n${item.detail}`
  if (haystack.includes(record.workspaceId)) return true
  const label = record.label?.trim() ?? ''
  return label.length >= 4 && haystack.includes(label)
}

export function pendingUserWaitingUpsert(input: {
  record: Pick<TaskWorkspaceRecord, 'workspaceId' | 'label' | 'unitId'>
  turnId: string
  detail: string
}): {
  id: string
  title: string
  detail: string
  sourceTurnId: string
  workspaceId: string
  workerId?: string
} {
  const title = input.record.label?.trim() || input.record.workspaceId
  return {
    id: `ws_${input.record.workspaceId}`.slice(0, 160),
    title: title.slice(0, 300),
    detail: input.detail,
    sourceTurnId: input.turnId,
    workspaceId: input.record.workspaceId,
    ...(input.record.unitId ? { workerId: input.record.unitId } : {})
  }
}
