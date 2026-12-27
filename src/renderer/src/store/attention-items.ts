import type { AttentionSnapshot, QuotaJob } from '../../../../kun/src/contracts/quota-coordination'
import type { NormalizedThread } from '../agent/types'
import {
  sidebarThreadActivity,
  type SidebarThreadActivity,
  type SidebarThreadActivityContext
} from '../components/chat/sidebar-project-selectors'

export type AttentionItemKind = 'awaiting-input' | 'failed' | 'unread' | 'approval' | 'question' | 'merge' | 'quota' | 'ready' | 'review' | 'waiting'

export type AttentionItem = {
  threadId: string
  kind: AttentionItemKind
  title: string
  updatedAt: string
  workspaceId?: string
  mergeRevisions?: string[]
  quota?: Pick<QuotaJob, 'threadId' | 'turnId'>
}

const KIND_ORDER: Record<AttentionItemKind, number> = {
  approval: 0, question: 1, 'awaiting-input': 2, merge: 3,
  ready: 4, review: 5, quota: 6, failed: 7, unread: 8, waiting: 9
}

const KIND_BY_ACTIVITY: Partial<Record<SidebarThreadActivity, AttentionItemKind>> = {
  'awaiting-input': 'awaiting-input',
  failed: 'failed',
  unread: 'unread'
}

/**
 * The single list behind both the sidebar "needs you" panel and the app badge.
 * A badge number can therefore always be opened from a matching panel row.
 *
 * Rows the sidebar shows as `running` or `scheduled` are deliberately excluded:
 * they are live work, not unread results. The classifier already applies the
 * visibility rule for the open thread's completion attention, so a pending
 * question on the open thread still surfaces here while its unread reply does
 * not.
 */
export function selectAttentionItems(input: {
  threads: readonly NormalizedThread[]
  activityContext: SidebarThreadActivityContext
  snapshot?: AttentionSnapshot
  includeWaiting?: boolean
}): AttentionItem[] {
  const { snapshot } = input
  const approvals = new Set(snapshot?.approvals)
  const questions = new Set(snapshot?.questions)
  // The panel has one row per thread. Review still opens the last workspace,
  // while dismissal covers only the revisions represented by this snapshot.
  const merges = new Map<string, { workspaceId: string; mergeRevisions?: string[] }>()
  for (const { threadId, workspaceId, revision } of snapshot?.merges ?? []) {
    const merge = merges.get(threadId) ?? { workspaceId }
    merge.workspaceId = workspaceId
    if (revision) (merge.mergeRevisions ??= []).push(revision)
    merges.set(threadId, merge)
  }
  const jobs = new Map(snapshot?.jobs.map(job => [job.threadId, job]))
  const exhausted = new Map(snapshot?.exhausted.map(q => [q.threadId, q]))
  const seen = new Set<string>()
  const items: AttentionItem[] = []
  for (const thread of input.threads) {
    const threadId = thread.id.trim()
    if (!threadId || seen.has(threadId)) continue
    seen.add(threadId)
    if (thread.archived === true) continue
    const activity = sidebarThreadActivity(thread, input.activityContext)
    const job = jobs.get(threadId)
    const kind = approvals.has(threadId) ? 'approval' : questions.has(threadId) ? 'question'
      : activity === 'awaiting-input' ? activity : merges.has(threadId) ? 'merge'
      : activity === 'running' ? undefined : job?.status ?? (exhausted.has(threadId) ? 'quota' : KIND_BY_ACTIVITY[activity])
    if (!kind || (kind === 'waiting' && !input.includeWaiting)) continue
    items.push({
      ...(kind === 'merge' ? merges.get(threadId) : {}),
      ...(['quota', 'ready', 'review', 'waiting'].includes(kind) ? { quota: job ?? exhausted.get(threadId) } : {}),
      threadId,
      kind,
      title: thread.title?.trim() ?? '',
      updatedAt: thread.updatedAt ?? ''
    })
  }
  return items.sort(
    (left, right) =>
      KIND_ORDER[left.kind] - KIND_ORDER[right.kind] ||
      Date.parse(right.updatedAt) - Date.parse(left.updatedAt)
  )
}

export function attentionItemCount(items: readonly AttentionItem[]): number {
  return items.length
}
