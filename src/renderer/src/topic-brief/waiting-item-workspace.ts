import type { TopicBriefWaitingItem } from './topic-brief-types'

const TASK_WORKSPACE_ID = /\btws_[a-z0-9]+\b/i
const WORKSPACE_REVIEW_HINT = /任务工作区|task workspace|pending_user|并行结果|parallel result/i

export function waitingItemHasOptions(item: TopicBriefWaitingItem): boolean {
  return (item.options?.length ?? 0) > 0
}

export function waitingItemWorkspaceId(item: TopicBriefWaitingItem): string | undefined {
  const explicit = item.workspaceId?.trim()
  if (explicit) return explicit
  const haystack = `${item.title}\n${item.detail}`
  return haystack.match(TASK_WORKSPACE_ID)?.[0]
}

export function waitingItemNeedsWorkspaceReview(item: TopicBriefWaitingItem): boolean {
  if (waitingItemWorkspaceId(item)) return true
  return WORKSPACE_REVIEW_HINT.test(`${item.title}\n${item.detail}`)
}
