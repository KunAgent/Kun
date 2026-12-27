import type { AgentDispatchIntent } from '../contracts/agent-dispatch-intents.js'
import type { ManagerRuntimeDeps } from './manager-runtime-deps.js'
import type { WorkerCreateInput } from './manager-worker-inputs.js'
import type { WorkerCreateResult } from './manager-runtime.js'
import { assignmentFallbacks, workerDispatchIds } from './worker-dispatch-ids.js'
import { PARENT_OWNED, UltraBatchSchema, ultraHandoff, type UltraHandoff } from './ultra-worker-admission.js'

/** Reconstruct batch progress from durable assignments, never from the card's first target. */
export async function workerBatchResult(
  deps: ManagerRuntimeDeps, result: WorkerCreateResult & { handoff?: UltraHandoff[] },
  intent: AgentDispatchIntent | null | undefined, inputs: WorkerCreateInput[]
) {
  const { workerId: _worker, dispatchId: _dispatch, dispatched: _dispatched, handoff, ...summary } = result
  const ultra = UltraBatchSchema.optional().parse(intent?.payload.ultra)
  let pending = 0, created = 0, failed = 0, skipped = 0, dispatched = 0
  const fallbacks = intent ? assignmentFallbacks(intent) : []
  const items = []
  const parentItem = (index: number, task: UltraHandoff) => ({ index, ...task, state: 'parent_owned', result: 'parent_owned' as const })
  for (const [index, input] of inputs.entries()) {
    const ids = intent ? workerDispatchIds(intent, index, fallbacks[index] ?? 0) : undefined
    const record = ids && intent ? await deps.dispatches.get(intent.source.threadId, ids.dispatchId) : null
    const worker = ids && intent ? await deps.teams.worker(intent.source.threadId, ids.workerId) : null
    // Only a host-marked capacity omission transfers ownership. Not denial, cancellation or a failed worker.
    if (ultra && !worker && record?.prelaunchDisposition === 'skipped' && record.failureReason?.startsWith(PARENT_OWNED)) {
      items.push(parentItem(index, ultraHandoff({ ...input, task: record.task, label: record.title })))
      skipped++
      continue
    }
    const isSkipped = record?.prelaunchDisposition === 'skipped' ||
      (!record?.prelaunchDisposition && record?.failureReason?.startsWith('Skipped after dispatch refusal:'))
    const wasDispatched = Boolean(record && (record.turnId || record.outcome || record.state === 'accepted' || record.state === 'completed'))
    const waiting = !record && intent && !['failed', 'cancelled', 'completed'].includes(intent.state)
    if (worker) created++
    else if (isSkipped) skipped++
    else if (waiting) pending++
    else failed++
    if (wasDispatched) dispatched++
    const itemResult: WorkerCreateResult | 'skipped' = isSkipped ? 'skipped' : {
      ok: worker ? !['failed', 'cancelled'].includes(record?.state ?? '') : Boolean(waiting),
      capacity: result.capacity, dispatchIntentId: result.dispatchIntentId,
      ...(!record && result.refusal ? { refusal: result.refusal } : {}),
      ...(worker ? { workerId: worker.workerId, route: worker.route } : {}),
      ...(record ? { dispatchId: record.dispatchId } : {}),
      dispatched: wasDispatched,
      userReport: record?.failureReason ?? (record ? `Dispatch ${record.state}.` : result.userReport)
    }
    items.push({ index, label: input.label, ...(record ? { dispatchId: record.dispatchId } : {}),
      state: isSkipped ? 'skipped' : record?.state ?? (waiting ? 'pending' : intent?.state ?? 'refused'), result: itemResult })
  }
  for (const task of handoff ?? ultra?.omitted ?? []) {
    items.push(parentItem(items.length, task))
    skipped++
  }
  for (const label of ultra?.skippedLabels ?? []) {
    items.push({ index: items.length, label, state: 'skipped', result: 'skipped' as const })
    skipped++
  }
  const parent = items.filter(item => item.state === 'parent_owned').map(item => item.label)
  const zh = deps.language?.()?.toLowerCase().startsWith('zh')
  if (parent.length) summary.userReport += zh
    ? ` 因 worker 名额有限，以下任务由主会话负责，未派发、不会自动重试：${parent.join('、')}。仅在已有授权范围内处理。`
    : ` Parent-owned due to worker capacity (not dispatched; no automatic retry): ${parent.join(', ')}. Handle only within existing authorization.`
  if (ultra && skipped > parent.length) {
    const labels = items.filter(item => item.result === 'skipped').map(item => item.label)
    summary.userReport += zh ? ` 已跳过：${labels.join('、')}。` : ` Skipped: ${labels.join(', ')}.`
  }
  return { ...summary, pending, requested: items.length, created, failed, refused: failed, skipped, dispatched,
    ...(ultra || handoff ? { parentOwned: parent.length } : {}), items }
}
