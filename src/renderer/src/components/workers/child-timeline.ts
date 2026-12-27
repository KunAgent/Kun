import type { ChatBlock } from '../../agent/types'
import { harnessDisplayName } from '../../lib/harness-display-name'
import type { WorkerExecutionState } from '../chat/agent-dispatch-card-model'
import { isSubagentBlock, sameSubagentGroup } from '../chat/subagent-blocks'
import { subagentMember, type BranchStatus } from '../chat/subagent-run'
import type { Lane, TimelineRun } from './execution-timeline'

const execution: Record<BranchStatus, WorkerExecutionState> = {
  running: 'working', queued: 'pending', done: 'done', failed: 'failed', stopped: 'cancelled',
  'awaiting-permission': 'waiting', unrecorded: 'unknown'
}

function childLane({ block, card, childId, branchStatus, durationMs }: ReturnType<typeof subagentMember>): Lane {
  const { child, detail, external, harnessId } = card
  // A tool call's creation time can include the queue. Only use the recorded attempt.
  const startedAt = external ? external.startedAt : child.attemptStartedAt ?? detail.attemptStartedAt
  const start = Date.parse(startedAt ?? '')
  const duration = external ? external.durationMs : durationMs
  const state = execution[branchStatus]
  const end = duration != null && duration >= 0 && ['done', 'cancelled', 'failed'].includes(state)
    ? new Date(start + duration) : undefined
  const sessionId = external ? external.childThreadId : childId
  const agent = harnessId ? harnessDisplayName(harnessId) : child.childProfileName || detail.profileName || card.profileId || ''
  const task = external ? external.label || agent : child.childLabel || detail.title || agent
  return {
    id: block.id, task, agent,
    session: sessionId && state !== 'pending' ? { kind: 'child', id: sessionId, label: task } : undefined,
    progress: { state, executionState: state, startedAt,
      finishedAt: end && Number.isFinite(end.getTime()) ? end.toISOString() : undefined,
      waitingReason: state === 'waiting' ? 'approval' : undefined }
  }
}

/** Mirror the transcript's adjacent sibling groups, never pairing distant calls just
 * because they share a parent. Fast Context has its own independent presentation. */
export function childRuns(blocks: readonly ChatBlock[], managerId: string): TimelineRun[] {
  const batches: ChatBlock[][] = []
  let batch: ChatBlock[] | undefined
  for (const block of blocks) {
    if (block.kind !== 'tool' || block.meta?.dispatchIntentId || !isSubagentBlock(block)) {
      batch = undefined
      continue
    }
    if (!batch || !sameSubagentGroup(batch[0], block)) {
      batch = []
      batches.push(batch)
    }
    batch.push(block)
  }
  return batches.flatMap(group => {
    if (group.length < 2) return []
    const members = group.map(subagentMember).sort((a, b) => a.seq - b.seq)
    if (members.some(({ card, isFastContext }) => {
      const parent = card.child.parentThreadId || card.detail.parentThreadId
      return isFastContext || (parent && parent !== managerId)
    })) return []
    const lanes = members.map(childLane)
    return [{ id: `children:${group[0].id}`, created: Date.parse(group[0].createdAt ?? '') || 0,
      title: lanes.map(l => l.task).filter(Boolean).join(' / '), lanes }]
  })
}
