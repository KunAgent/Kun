import type { ActivityRow } from '@shared/activity-row'
import type { AdeDispatchRecord, AdeTeamOverview } from '@shared/ade-teams'
import { harnessDisplayName } from '../../lib/harness-display-name'
import { dispatchProgress, type WorkerProgress } from '../chat/agent-dispatch-card-model'
import type { TimelineTarget } from './timeline-focus'

export type Lane = {
  id: string
  agent: string
  task: string
  progress: WorkerProgress
  session?: { kind: 'worker' | 'child'; id: string; label: string }
  reviewOf?: string
}
export type TimelineRun = { id: string; title: string; created: number; lanes: Lane[] }
export type DispatchTarget = Extract<TimelineTarget, { kind: 'dispatch' }>

export function isLiveLane({ progress }: Lane): boolean {
  return !progress.finishedAt && (progress.executionState === 'working' || progress.executionState === 'waiting')
}

export function matchesTarget(record: AdeDispatchRecord, target: DispatchTarget): boolean {
  return (!record.dispatchIntentId || record.dispatchIntentId === target.intentId) &&
    target.members.some(m => m.dispatchId === record.dispatchId && m.workerId === record.workerId)
}

/** Only the dispatch identity establishes a batch. Equal titles, overlapping times and
 * the same parent turn are not dependencies. A review is linked by its source ID. */
export function dispatchRuns(overview: AdeTeamOverview, activity: Readonly<Record<string, ActivityRow>>,
  target?: DispatchTarget, history?: AdeTeamOverview | null): TimelineRun[] {
  const { team } = overview
  const workers = new Map(team.workers.map(w => [w.workerId, w]))
  const records = new Map(overview.dispatches.filter(d => d.teamId === team.teamId).map(d => [d.dispatchId, d]))
  const focused = target?.threadId === team.managerThreadId ? target : undefined
  const scopedHistory = history?.team.managerThreadId === team.managerThreadId && history.team.teamId === team.teamId ? history : null
  if (focused && scopedHistory) {
    for (const d of scopedHistory.dispatches) {
      if (d.teamId === team.teamId && matchesTarget(d, focused) && !records.has(d.dispatchId)) records.set(d.dispatchId, d)
    }
  }
  const reviews = new Map<string, AdeDispatchRecord[]>()
  const groups = new Map<string, AdeDispatchRecord[]>()
  for (const d of records.values()) {
    const source = workers.get(d.workerId)?.reviewOf
    if (source && source !== d.dispatchId && records.has(source)) {
      reviews.set(source, [...(reviews.get(source) ?? []), d])
      continue
    }
    if (focused && matchesTarget(d, focused)) continue
    const key = d.dispatchIntentId ? `intent:${d.dispatchIntentId}` : `single:${d.dispatchId}`
    groups.set(key, [...(groups.get(key) ?? []), d])
  }
  function lane(d: AdeDispatchRecord, label?: string, reviewOf?: string): Lane {
    const worker = workers.get(d.workerId)
    const progress = dispatchProgress(d, activity, overview.questions)
    return {
      id: d.dispatchId, task: label || d.title, progress, reviewOf,
      agent: worker?.route?.harnessId ? harnessDisplayName(worker.route.harnessId) : worker?.label ?? '',
      session: worker && progress.workerId ? { kind: 'worker', id: worker.workerId, label: worker.label } : undefined
    }
  }
  const children = (d: AdeDispatchRecord, label?: string) => [lane(d, label),
    ...(reviews.get(d.dispatchId) ?? []).map(r => lane(r, undefined, d.dispatchId))]
  const runs: TimelineRun[] = []
  for (const [id, batch] of groups) {
    if (focused && id === `intent:${focused.intentId}`) continue
    const lanes = batch.flatMap(d => children(d))
    if (lanes.length < 2) continue
    runs.push({ id, title: batch.map(d => workers.get(d.workerId)?.label || d.title).join(' / '),
      created: Date.parse(batch[0].createdAt) || 0, lanes })
  }
  if (focused) {
    const lanes = focused.members.flatMap(({ dispatchId, label }) => {
      const d = records.get(dispatchId)
      if (d && matchesTarget(d, focused)) return children(d, label)
      // Never silently shrink the denominator or route a missing row to a reused worker.
      return [{ id: dispatchId, agent: '', task: label, progress: { state: 'unknown', executionState: 'unknown' } } satisfies Lane]
    })
    runs.push({ id: `intent:${focused.intentId}`, title: focused.title, lanes,
      created: Date.parse(records.get(focused.members[0]?.dispatchId)?.createdAt ?? '') || 0 })
  }
  return runs
}

/** Position bars on a single wall clock, not the sum of overlapping durations. */
export function laneLayout(lanes: Lane[], now: number) {
  const intervals = lanes.map(lane => {
    const { progress } = lane
    if (['pending', 'skipped', 'refused', 'unknown'].includes(progress.executionState)) return null
    const start = Date.parse(progress.startedAt ?? '')
    const end = isLiveLane(lane) ? now : Date.parse(progress.finishedAt ?? '')
    return Number.isFinite(start) && Number.isFinite(end) && end >= start ? { start, end } : null
  })
  const known = intervals.filter(i => i !== null)
  if (!known.length) return { bars: intervals.map(() => null), duration: null, live: false, links: [] }
  const first = Math.min(...known.map(i => i.start))
  const duration = Math.max(...known.map(i => i.end)) - first
  const percent = (ms: number) => ms * 100 / Math.max(1, duration)
  const bars = intervals.map(i => i && ({ left: percent(i.start - first), width: percent(i.end - i.start), ms: i.end - i.start }))
  const links = lanes.flatMap(({ reviewOf }, to) => {
    if (!reviewOf) return []
    const from = lanes.findIndex(l => l.id === reviewOf)
    const a = intervals[from], b = intervals[to]
    if (!a || !b || isLiveLane(lanes[from]) || a.end > b.start) return []
    return [{ from, to, x1: percent(a.end - first), x2: percent(b.start - first) }]
  })
  const live = lanes.some((lane, i) => intervals[i] && isLiveLane(lane)) && first + duration === now
  return { bars, duration, live, links }
}
