import type { ChatBlock } from '../../agent/types'
import { ultraActionKey } from './message-timeline-tool-action'
import { subagentMember } from './subagent-run'

type Member = ReturnType<typeof subagentMember>

export function ultraTurnProgress(blocks: readonly ChatBlock[]) {
  // Do not parse every tool's (potentially large) detail on each streamed update.
  return ultraProgress(blocks.flatMap(block =>
    block.kind === 'tool' && block.meta?.toolName === 'delegate_task' && ultraActionKey(block)
      ? [subagentMember(block)] : []))
}

/** Only native, identified children provide execution evidence. Never time a wrapper or queue. */
export function ultraProgress(members: readonly Member[]) {
  const children = new Map<string, Member>()
  for (const member of members) {
    const { childId, ultra, branchStatus, card: { child, detail } } = member
    if (!ultra || ultra === 'ultraVerify' || !childId || branchStatus === 'unrecorded' ||
      !(child.childStatus || detail.status)) continue
    const previous = children.get(childId)
    if (previous) {
      const attempt = child.resumeCount ?? detail.resumeCount ?? 0
      const prior = previous.card.child.resumeCount ?? previous.card.detail.resumeCount ?? 0
      if (attempt < prior) continue
      if (attempt === prior && previous.status !== 'queued' &&
        (previous.status !== 'running' || member.status === 'queued')) continue
    }
    children.set(childId, member)
  }

  const counts = { running: 0, queued: 0, done: 0, failed: 0, stopped: 0 }
  const edges: Array<[number, number]> = []
  for (const { status, card: { child, detail } } of children.values()) {
    if (status === 'awaiting-permission') continue
    counts[status]++
    if (status === 'queued') continue
    // A resumed attempt must not inherit the previous attempt's end time.
    const sameAttempt = (child.resumeCount ?? 0) === (detail.resumeCount ?? 0) &&
      (!child.attemptStartedAt || !detail.attemptStartedAt || child.attemptStartedAt === detail.attemptStartedAt)
    const fallback = !child.childStatus || sameAttempt ? detail : undefined
    const start = Date.parse(child.attemptStartedAt ?? fallback?.attemptStartedAt ?? '')
    if (!Number.isFinite(start)) continue
    if (status === 'running') {
      edges.push([start, 1])
    } else {
      const duration = child.attemptDurationMs ?? fallback?.attemptDurationMs
      if (duration !== undefined && Number.isFinite(duration) && duration > 0) {
        edges.push([start, 1], [start + duration, -1])
      }
    }
  }
  // Half-open intervals: when two attempts touch, the finish sorts before the start.
  let concurrent = 0
  let peak = counts.running
  for (const [, change] of edges.sort(([a, x], [b, y]) => a - b || x - y)) {
    concurrent += change
    peak = Math.max(peak, concurrent)
  }
  return { ...counts, peak }
}
