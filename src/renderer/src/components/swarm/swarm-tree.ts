import { isAgentTreeGoal } from '../../../../../kun/src/shared/ultra-routing'
import { graphNodeLiveness } from '../../graph/graph-liveness'
import type {
  GraphArtifactReference, GraphChildRuntime, GraphNodeProjection, GraphPlanningDraftView, GraphRun
} from '../../graph/graph-types'
import {
  getComposerGraphProgress, graphNodeAgentName, isComposerGraphRunTerminal, isSwarmRun
} from '../chat/composer-graph-preview'
import type { TrayTranslate } from '../chat/composer-tray/tray-elapsed'
import { formatSubagentElapsed } from '../subagents/SubagentLiveness'

export type SwarmSource = { run: GraphRun; childRuns: Record<string, GraphChildRuntime> } | { draft: GraphPlanningDraftView }
export type SwarmTone = 'active' | 'success' | 'warning' | 'retry' | 'failure' | 'muted'
export type SwarmOutput = { id: string; label: string; text?: string; ref?: GraphArtifactReference }

export function currentSwarm(threadId: string, runs: GraphRun[], drafts: GraphPlanningDraftView[],
  childRuns: Record<string, GraphChildRuntime>): SwarmSource | undefined {
  // Runtime lists are ordered by last update. Cleanup on a previous run must
  // not displace the most recently started Swarm in the same conversation.
  const mine = runs.filter(run => run.threadId === threadId && isSwarmRun(run))
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
  const run = mine.find(item => !isComposerGraphRunTerminal(item)) ?? mine[0]
  const draft = drafts.filter(({ draft: d }) => d.threadId === threadId && isAgentTreeGoal(d.goal) &&
    d.status !== 'cancelled' && d.status !== 'committed' && !mine.some(item => item.id === d.reservedRunId))
    .sort((a, b) => b.draft.createdAt.localeCompare(a.draft.createdAt))[0]
  if (draft && (!run || draft.draft.createdAt > run.createdAt)) return { draft }
  return run ? { run, childRuns } : undefined
}

export function swarmId(source: SwarmSource): string {
  return 'run' in source ? source.run.id : source.draft.draft.reservedRunId
}

export function swarmLive(source: SwarmSource): boolean {
  return 'run' in source ? !isComposerGraphRunTerminal(source.run) : source.draft.draft.status !== 'host_error'
}

function planOf(run: GraphRun) {
  return run.plans.find(plan => plan.revision === run.currentRevision) ?? run.plans.at(-1)
}

export function swarmElapsed(ms: number): string {
  return Number.isFinite(ms) ? formatSubagentElapsed(ms).padStart(5, '0') : '—'
}

export function swarmDuration(source: SwarmSource, now: number): string {
  const item = 'run' in source ? source.run : source.draft.draft
  if ('run' in source && !swarmLive(source)) {
    const run = source.run
    return swarmElapsed(run.summary?.totalElapsedMs ?? (run.budget.elapsedMs || Date.parse(run.updatedAt) - Date.parse(run.createdAt)))
  }
  return swarmElapsed((swarmLive(source) ? now : Date.parse(item.updatedAt)) - Date.parse(item.createdAt))
}

/** Only the accepted/current attempt can contribute outputs. A retry must not inherit rejected work. */
export function swarmNode(run: GraphRun, projection: GraphNodeProjection, children: Record<string, GraphChildRuntime>,
  t: TrayTranslate, now = Date.now()) {
  const { node, status, attempts } = projection
  const attempt = attempts.find(a => a.id === projection.acceptedAttemptId) ?? attempts.at(-1)
  const child = attempt?.childThreadId ? children[attempt.childThreadId] : undefined
  const ownedChild = child?.parentThreadId === run.threadId && child.childId === attempt?.childThreadId ? child : undefined
  const live = graphNodeLiveness(projection, ownedChild ? { [ownedChild.childId]: ownedChild } : {}, now, run.supervision)
  const terminal = isComposerGraphRunTerminal(run)
  const settled = terminal || live.kind === 'done' || live.kind === 'failed'
  const review = run.reviews.filter(entry => entry.nodeId === node.id && entry.attemptId === attempt?.id).at(-1)
  const action = run.supervision?.pendingActions.find(item => item.nodeIds.includes(node.id) &&
    (item.liveness === 'needs_attention' || item.liveness === 'retry_scheduled'))
  const dependencies = [...new Set(planOf(run)?.edges.filter(edge => edge.to === node.id && edge.kind !== 'message')
    .map(edge => edge.from))].map(id => run.nodes[id]).filter((p): p is GraphNodeProjection => Boolean(p))
  const pending = dependencies.filter(dep => dep.status !== 'accepted').length
  const waiting = !settled && (status === 'pending' || status === 'blocked')
  const confirm = !settled && (live.kind === 'waiting_human' || live.kind === 'needs_attention' ||
    action?.liveness === 'needs_attention' || review?.outcome === 'needs_human' ||
    (run.status === 'awaiting_human' && status === 'reviewing' && node.completion?.review.kinds.includes('human')))
  const retry = !settled && (live.kind === 'retrying' || live.kind === 'retry_scheduled' || action?.liveness === 'retry_scheduled')
  const active = !settled && !confirm && !retry && live.kind === 'working'
  const tone: SwarmTone = status === 'accepted' ? 'success' : status === 'failed' ? 'failure'
    : confirm ? 'warning' : retry ? 'retry' : active ? 'active' : 'muted'
  const label = confirm ? t('swarmTree.confirm') : retry ? t('swarmTree.retry') : waiting ? t('swarmTree.waiting')
    : status === 'submitted' ? t('swarmTree.review') : t(`graphStatus_${status}`)
  const result = attempt?.result
  const outputs: SwarmOutput[] = []
  const refs = new Map<string, GraphArtifactReference>()
  for (const ref of run.artifacts) {
    if (ref.producerNodeId !== node.id && (!attempt || ref.producerAttemptId !== attempt.id)) continue
    if (ref.producerNodeId && ref.producerNodeId !== node.id) continue
    if (ref.producerAttemptId && ref.producerAttemptId !== attempt?.id) continue
    refs.set(ref.artifactId, ref)
  }
  for (const ref of result?.artifactRefs ?? []) {
    if ((!ref.producerNodeId || ref.producerNodeId === node.id) && (!ref.producerAttemptId || ref.producerAttemptId === attempt?.id)) {
      refs.set(ref.artifactId, ref)
    }
  }
  for (const ref of refs.values()) outputs.push({ id: `artifact:${ref.artifactId}`, label: ref.summary || ref.artifactId, ref })
  if (result?.summary.trim()) outputs.push({ id: 'result', label: t('swarmTree.report'), text: result.summary })
  const progress = projection.lastProgress
  const currentProgress = progress && (!progress.attemptId || progress.attemptId === attempt?.id) ? progress : undefined
  const percent = !settled && typeof currentProgress?.percent === 'number' && Number.isFinite(currentProgress.percent)
    ? Math.min(100, Math.max(0, currentProgress.percent)) : undefined
  const activity = live.activityLabel || live.activityToolName
  const detail = confirm ? action?.attentionReason || review?.summary || activity || node.completion?.review.humanReason
    : retry ? action?.lastError || activity || review?.repairInstructions || attempt?.normalizedFailure
      : status === 'failed' ? attempt?.normalizedFailure || projection.lastTransitionReason
        : waiting && pending ? t('swarmTree.waitingFor', { n: pending })
          : settled ? result?.summary || outputs[0]?.label || projection.lastTransitionReason
            : currentProgress?.summary || activity || result?.summary || projection.lastTransitionReason
  return {
    id: node.id, title: node.title, projection, attempt, agent: graphNodeAgentName(projection),
    live, settled, waiting, label, tone, detail: detail || node.objective, dependencies, outputs, percent, progress: currentProgress
  }
}

export type SwarmNode = ReturnType<typeof swarmNode>

export function describeSwarm(source: SwarmSource, t: TrayTranslate) {
  const id = swarmId(source)
  const childIds = new Set<string>()
  if ('draft' in source) {
    const { draft } = source.draft
    const tone: SwarmTone = draft.status === 'needs_correction' ? 'warning' : draft.status === 'host_error' ? 'failure'
      : draft.status === 'repairing' ? 'retry' : 'active'
    const label = tone === 'active' ? t('swarmTree.planning') : tone === 'warning' ? t('swarmTree.confirm')
      : tone === 'retry' ? t('swarmTree.retry') : t('graphStatus_failed')
    return { id, source, childIds, tone, label, compact: label, nodes: [], finished: !swarmLive(source), total: 0, accepted: 0 }
  }
  const { run, childRuns } = source
  for (const item of Object.values(run.nodes)) {
    for (const attempt of item.attempts) if (attempt.childThreadId) childIds.add(attempt.childThreadId)
  }
  const nodes = (planOf(run)?.nodes ?? []).flatMap(node => {
    const projection = run.nodes[node.id]
    return projection ? [swarmNode(run, projection, childRuns, t)] : []
  })
  const { completed: accepted, total } = getComposerGraphProgress(run, childRuns)
  const finished = !swarmLive(source)
  const count = (tone: SwarmTone) => nodes.filter(node => node.tone === tone).length
  const failed = count('failure') || Number(run.status === 'failed')
  const confirm = count('warning') || Number(!finished && (run.status === 'awaiting_human' || run.supervision?.liveness === 'needs_attention'))
  const retry = count('retry') || Number(!finished && run.supervision?.liveness === 'retry_scheduled')
  const running = count('active')
  const delivered = run.status === 'completed'
  const outputs = nodes.reduce((sum, item) => sum + item.outputs.length, 0) + Number(Boolean(run.summary?.finalAnswer.trim()))
  const tone: SwarmTone = confirm ? 'warning' : failed ? 'failure' : retry ? 'retry' : delivered ? 'success' : finished ? 'muted' : 'active'
  const label = confirm ? t('swarmTree.needsInput', { n: confirm }) : failed ? t('swarmTree.failed', { n: failed })
    : retry ? t('swarmTree.retrying', { n: retry }) : delivered ? t('swarmTree.delivered')
      : running ? t('swarmTree.running', { n: running }) : t(`graphStatus_${run.status}`)
  const progress = t('swarmTree.accepted', { accepted, total })
  const outputCount = t('swarmTree.outputCount', { n: outputs })
  const compact = tone === 'success' ? `${label} · ${outputCount}` : tone === 'active' ? `${label} · ${progress}` : label
  return { id, source, childIds, tone, label, compact, nodes, finished, accepted, total, outputCount, progress }
}

export type SwarmTree = ReturnType<typeof describeSwarm>
