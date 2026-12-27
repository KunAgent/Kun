import { PublishUltraWorkers, ultraWorkerSummary } from './ultra-worker-status'
import { useActivityStore } from '../../store/activity-store'
import { useTeamWorkers } from '../workers/use-team-workers'
import { useChatStore } from '../../store/chat-store'
import { useContext, useEffect, useId, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Check, ChevronDown, ShieldCheck, Timer } from 'lucide-react'
import { AgentTimelineButton } from './AgentGroup'
import { DispatchAssignmentDetails } from './AgentDispatchAssignmentList'
import { AgentDispatchRouteLabel } from './AgentDispatchRoutePicker'
import { KubaiColumns as Columns3, KubaiGitBranch as GitBranch } from '../icons/kubai-main-icons'
import { useConversationBoard } from '../../project-board/conversation-board-store'
import { requestOpenProjectBoardPanel } from '../../topic-brief/topic-brief-types'
import {
  AgentDispatchIntentPublicSchema,
  type AgentDispatchAssignmentRoute,
  type AgentDispatchIntentView
} from '@shared/agent-dispatch'
import type { ChatBlock, ToolBlock } from '../../agent/types'
import { useAgentDispatchIntent } from './use-agent-dispatch-intent'
import { AgentDispatchIntentControls } from './AgentDispatchIntentControls'
import { AgentDispatchStatusBadge } from './AgentDispatchStatusBadge'
import { UltraTurn } from './UltraRunStatus'
import { InlineWorkers } from './AgentDispatchWorkerGroup'
import { AgentDispatchWorkerGroup } from './AgentDispatchWorkerGroup'
import { assignmentRoute, dispatchAssignments, dispatchRoutesEditable, replaceAssignmentRoute,
  sameAssignmentRoute } from './agent-dispatch-card-model'
import { openWorkerSession } from '../workers/worker-view-store'
import { TaskSuggestionCard } from './TaskSuggestionCard'
import { AssistantMarkdown } from './AssistantMarkdown'
import { isTaskSuggestionBlock } from './task-suggestion-card-model'
import { useDispatchInteractionHold } from './use-dispatch-interaction-hold'

export function isAgentDispatchBlock(block: ChatBlock): block is ToolBlock & { meta: Record<string, unknown> & { dispatchIntentId: string } } {
  return block.kind === 'tool' && typeof block.meta?.dispatchIntentId === 'string'
}

/** Cards that are a turn's outcome and may need the user: dispatch and task-suggestion cards. */
export function isOutcomeCardBlock(block: ChatBlock): boolean {
  return isAgentDispatchBlock(block) || isTaskSuggestionBlock(block)
}

/**
 * Dispatch and suggestion cards of one process run. Folded turns render them
 * outside the fold too: a waiting card needs the user, and a running one is the turn's outcome.
 */
export function AgentDispatchGroup({ blocks, readOnly = false }: { blocks: readonly ChatBlock[]; readOnly?: boolean }) {
  const cards = blocks.filter((block): block is ToolBlock => isOutcomeCardBlock(block))
  if (!cards.length) return null
  return <div className="space-y-3">{cards.map((block) => isTaskSuggestionBlock(block)
    ? <TaskSuggestionCard key={block.id} block={block} readOnly={readOnly} />
    : <AgentDispatchCard key={block.id} block={block} readOnly={readOnly} />)}</div>
}

function AgentDispatchResult({ intent, count }: { intent: AgentDispatchIntentView; count: number }) {
  const { t } = useTranslation('common')
  const id = useId()
  const [expanded, setExpanded] = useState(false)
  const summary = intent.resultSummary?.replace(/\r\n?/g, '\n').trim() ?? ''
  if (!summary && intent.state !== 'completed') return null
  const preview = summary.split('\n').slice(0, 3).join('\n').slice(0, 260).trimEnd()
  const canExpand = preview.length < summary.length
  const text = canExpand && !expanded ? `${preview}\n…` : summary
  return <section className="min-w-0 space-y-1 border-t border-ds-border-muted bg-ds-subtle/40 px-4 py-2"
    data-dispatch-result data-result-state={expanded ? 'expanded' : 'preview'} aria-labelledby={`${id}-title`}>
    <h5 id={`${id}-title`} className={count > 1 ? 'text-[12px] font-medium text-ds-muted' : 'sr-only'}>
      {t(count > 1 ? 'dispatchIntent.resultBatch' : 'dispatchIntent.result')}
    </h5>
    <div id={`${id}-body`}>
      {summary ? <AssistantMarkdown text={text} streaming={false} safeMarkdown
        className="ds-markdown whitespace-pre-wrap break-words text-[13.5px] leading-6 text-ds-ink" />
        : <p className="text-[13px] leading-6 text-ds-muted">{t('dispatchIntent.resultMissing')}</p>}
    </div>
    {canExpand ? <button type="button" aria-expanded={expanded} aria-controls={`${id}-body`}
      onClick={() => setExpanded((value) => !value)}
      className="rounded-md px-2 py-1 text-[13px] font-medium text-ds-ink hover:bg-ds-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent">
      {t(expanded ? 'dispatchIntent.collapseResult' : 'dispatchIntent.expandResult')}
    </button> : null}
  </section>
}

type Draft = { title: string; task: string; routes: AgentDispatchAssignmentRoute[] }

const fieldClass = 'w-full rounded-lg border border-ds-border bg-ds-main px-2.5 py-2 text-ds-ink focus:border-accent focus:outline-none'

function AgentDispatchCard({ block, readOnly }: { block: ToolBlock; readOnly: boolean }) {
  const { t } = useTranslation('common')
  const ultra = useContext(UltraTurn)
  const activeThreadId = useChatStore((state) => state.activeThreadId)
  const id = block.meta!.dispatchIntentId as string
  const parsed = AgentDispatchIntentPublicSchema.safeParse(block.meta?.dispatchIntent)
  const { intent, act, busy, error, refresh, loadError } = useAgentDispatchIntent(id, parsed.success ? parsed.data : undefined)
  const { overview, loadFailed, reload } = useTeamWorkers(intent?.source.threadId ?? null,
    Boolean(intent?.target?.dispatchIds?.length), intent?.target?.dispatchIds)
  // The originating thread, never the active composer or the first worker.
  const parentHarness = useChatStore(state => state.threads?.find(thread => thread.id === intent?.source.threadId)?.harnessId)
  const bridge = block.meta?.bridgedHarnessId
  const [draft, setDraft] = useState<Draft>()
  const [detailsOpen, setDetailsOpen] = useState(false)
  const detailsId = useId()
  const [saveError, setSaveError] = useState('')
  const [routeFailed, setRouteFailed] = useState(false)
  const [submittingRoutes, setSubmittingRoutes] = useState<AgentDispatchAssignmentRoute[]>()
  const hold = useDispatchInteractionHold(intent, act, (ok) => setRouteFailed(!ok))
  const publish = useContext(PublishUltraWorkers)
  const rows = useActivityStore(state => publish ? state.rows : undefined)
  const summary = publish && rows && intent?.kind === 'worker' && intent.intentId === id && !loadFailed && !loadError
    ? ultraWorkerSummary(intent, overview, rows, (key, count) => t(key, { count })) : undefined
  useEffect(() => {
    if (!publish || !summary) return
    publish(id, summary)
    return () => publish(id)
  }, [id, publish, summary])
  const intentState = intent?.state
  // The editor belongs to a paused card; any other transition (resume elsewhere, cancel) closes it.
  useEffect(() => { if (intentState && intentState !== 'paused') setDraft(undefined) }, [intentState])
  const boardCard = useConversationBoard(state => {
    if (!intent || intent.source.threadId !== activeThreadId || state.scope?.threadId !== activeThreadId) return null
    return state.snapshot?.cards.find(card => card.source.dispatchIntentId === id) ?? null
  })
  if (!intent) return <section className="rounded-2xl border border-ds-border bg-ds-card p-4 text-[13px] text-ds-muted" role="status">
    {error || t('dispatchIntent.loading')}
  </section>
  const recommendation = intent.recommendation
  const assignments = dispatchAssignments(intent, overview?.dispatches)
  const batch = assignments.length > 1
  const locked = readOnly || activeThreadId !== intent.source.threadId
  // Older batch cards carry one shared route that Kun keeps fixed.
  const canEditRoutes = !locked && dispatchRoutesEditable(intent) && (Boolean(recommendation.assignments) || !batch)
  const localRoutes = draft?.routes ?? hold.routes ?? (intent.state === 'paused' ? submittingRoutes : undefined)
  const shown = localRoutes ? assignments.map((assignment, index) => ({ label: assignment.label, ...localRoutes[index],
    ...(sameAssignmentRoute(localRoutes[index], assignment) ? { workspaceIsolation: assignment.workspaceIsolation } : {}),
    ...(localRoutes[index].agentId === assignment.agentId && assignment.agentName ? { agentName: assignment.agentName } : {}) }))
    : assignments
  const workerIds = intent.target?.workerIds ?? (intent.target?.threadId ? [intent.target.threadId] : [])
  const timelineMembers = batch && intent.kind === 'worker' && activeThreadId === intent.source.threadId
    ? assignments.flatMap(({ label }, i) => {
        const dispatchId = intent.target?.dispatchIds?.[i]
        const workerId = intent.target?.workerIds?.[i]
        return dispatchId && workerId ? [{ dispatchId, workerId, label }] : []
      }) : []
  const openWorker = (workerId: string, label?: string) => openWorkerSession(workerId, label)
  const changeRoute = (index: number, route: AgentDispatchAssignmentRoute) => {
    setRouteFailed(false)
    if (draft) { setDraft({ ...draft, routes: replaceAssignmentRoute(draft.routes, index, route) }); return }
    // A counting-down card holds the pick until the user stops for a moment.
    if (hold.changeRoute(index, route)) return
    if (sameAssignmentRoute(assignments[index], route)) return
    void act('update', { recommendation: { assignments: replaceAssignmentRoute(assignments, index, route) } })
      .then((next) => setRouteFailed(!next))
  }
  const confirmPaused = async () => {
    if (busy || hold.picking || locked) return
    const held = hold.release()
    setRouteFailed(false)
    if (held?.some((route, index) => !sameAssignmentRoute(route, assignments[index]))) {
      setSubmittingRoutes(held)
      await act('update', { recommendation: { assignments: held } }, true)
      setSubmittingRoutes(undefined)
    } else {
      await act('resume', undefined, true)
    }
  }
  const startEdit = (paused: AgentDispatchIntentView) => {
    const held = hold.release()
    setDraft({ title: paused.recommendation.title, task: paused.recommendation.task,
      routes: held ?? dispatchAssignments(paused).map(assignmentRoute) })
  }
  const save = async () => {
    if (!draft?.title.trim() || !draft.task.trim()) return
    const routesChanged = draft.routes.some((route, index) => !sameAssignmentRoute(route, assignments[index]))
    const next = await act('update', { recommendation: { title: draft.title.trim(), task: draft.task.trim(),
      ...(routesChanged ? { assignments: draft.routes } : {}) } })
    if (next) { setDraft(undefined); setSaveError('') }
    else setSaveError(t('dispatchIntent.updateFailed'))
  }
  const workspaceName = recommendation.workspace?.split(/[\\/]/).filter(Boolean).pop()
  const autoStarted = intent.decision?.decision === 'allow' && intent.decision.reason.startsWith('Started automatically')
  const pending = dispatchRoutesEditable(intent)
  const isolated = shown.every((assignment) => assignment.workspaceIsolation === 'worktree')
  const board = <button type="button" data-dispatch-open-board disabled={activeThreadId !== intent.source.threadId}
    onClick={() => requestOpenProjectBoardPanel({
      threadId: intent.source.threadId,
      highlightCardId: `dispatch:${id}`,
      ...(boardCard?.source.seq !== undefined ? { highlightSeq: boardCard.source.seq } : {})
    })}
    className="inline-flex shrink-0 items-center gap-1 rounded bg-ds-subtle px-1.5 py-0.5 font-mono text-[11px] font-medium text-ds-muted hover:bg-ds-hover hover:text-accent"
    title={t('conversationBoardOpen')}>
    <Columns3 size={11} aria-hidden />
    {boardCard?.source.seq !== undefined ? `#${boardCard.source.seq}` : t('rightPanelBoard', { defaultValue: 'Tasks' })}
  </button>
  const controls = !draft ? <AgentDispatchIntentControls intentId={id} initial={intent} readOnly={locked} showStatus={false} pausable
    compact={!pending} saving={busy} picking={hold.picking} onStart={intent.state === 'paused' ? confirmPaused : undefined}
    onEdit={locked ? undefined : startEdit} onTakeover={() => { if (workerIds[0]) openWorker(workerIds[0]) }} /> : null
  const permission = <span className="inline-flex items-center gap-1" title={t('dispatchIntent.permissionLabel')}>
    <ShieldCheck size={12} aria-hidden />{t(`dispatchIntent.permission.${recommendation.effectivePermissionMode ?? recommendation.permissionMode}`)}
  </span>
  const card = <section className="min-w-0 overflow-hidden rounded-2xl border border-ds-border bg-ds-card"
    data-agent-dispatch-card data-intent-id={id} data-state={intent.state}>
    <AgentDispatchWorkerGroup key={`${id}:workers`} intent={intent} dispatches={overview?.dispatches} assignments={shown}
      lead={(typeof bridge === 'string' && bridge.trim()) || parentHarness || 'kun'} questions={overview?.questions} usage={overview?.usage}
      readOnly={locked} editable={canEditRoutes} busy={busy && !hold.holding} onRouteChange={changeRoute} onInteract={hold.touch}
      onPendingChange={hold.setPending} onOpenWorker={openWorker} board={board}
      status={<AgentDispatchStatusBadge intent={intent} />} />
    {batch && pending && intent.kind === 'worker' && recommendation.assignments && !isolated && !localRoutes ? (
      <div className="flex flex-wrap items-center gap-2 border-t border-ds-border-muted px-4 py-2 text-xs">
        <span className="flex-1 text-ds-status-warning">{t('dispatchIntent.sharedBatchWarning')}</span>
        {canEditRoutes && <button type="button" disabled={busy || hold.picking} className="rounded px-2 py-1 text-accent hover:bg-ds-hover disabled:opacity-50"
          onClick={() => void act('update', { recommendation: { isolateBatch: true } })}>
          {t('dispatchIntent.isolateBatch')}
        </button>}
      </div>
    ) : null}
    {loadFailed || loadError ? <div role="status" className="flex items-center gap-2 border-t border-ds-border-muted px-4 py-2 text-[12px] text-ds-status-warning">
      <span className="min-w-0 flex-1">{t('dispatchIntent.group.stale')}</span>
      <button type="button" className="shrink-0 rounded px-2 py-1 text-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
        onClick={() => { void refresh(); void reload() }}>{t('dispatchIntent.group.retry')}</button>
    </div> : null}
    {!recommendation.assignments?.length && (intent.target?.workerIds?.length ?? 0) > 1 &&
      recommendation.title.split(' / ').length !== intent.target?.workerIds?.length ?
      <p className="border-t border-ds-border-muted px-4 py-2 text-[12px] text-ds-muted">{t('dispatchIntent.group.legacy')}</p> : null}
    <AgentDispatchResult key={id} intent={intent} count={assignments.length} />
    {draft ? <div className="space-y-2 border-t border-ds-border-muted px-4 py-3 text-[13px]">
      {!batch ? <input value={draft.title} maxLength={512} aria-label={t('dispatchIntent.title')}
        onChange={(event) => setDraft({ ...draft, title: event.target.value })} className={fieldClass} /> : null}
      <textarea value={draft.task} aria-label={t('dispatchIntent.task')} rows={batch ? 4 : 5}
        placeholder={batch ? t('dispatchIntent.batchTaskHint') : undefined}
        onChange={(event) => setDraft({ ...draft, task: event.target.value })} className={`${fieldClass} text-[12.5px] leading-5`} />
    </div> : null}
    <footer className={`px-4 pb-2 text-[12px] text-ds-muted ${batch || pending ? 'border-t border-ds-border-muted pt-2' : ''}`}>
      {hold.holding ? <p className="mb-2" data-dispatch-hold role="status">
        {t('dispatchIntent.holdHint', { seconds: hold.secondsLeft })}</p>
        : canEditRoutes && !draft ? <p className="mb-2">{t('dispatchIntent.routeHint')}</p> : null}
      <div className={`flex flex-wrap items-center justify-between gap-x-3 gap-y-1 ${pending ? 'flex-col !items-stretch' : ''}`}>
        <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1">
          {batch && (recommendation.taskKind === 'research' || intent.policySnapshot.sandboxMode === 'read-only') ?
            <span className="inline-flex items-center gap-1"><ShieldCheck size={12} aria-hidden />{t('subagentPolicyReadOnly')}</span> : null}
          {batch ? board : !canEditRoutes ? <span className="flex min-w-0 max-w-full overflow-hidden">
            <AgentDispatchRouteLabel compact route={shown[0]} agentName={shown[0].agentName} />
          </span> : null}
          {(batch || pending) && workspaceName ? <span className="max-w-40 truncate" title={recommendation.workspace}>{workspaceName}</span> : null}
          {pending ? permission : isolated ? <span className="inline-flex items-center gap-1" title={t('dispatchIntent.isolatedWorkspaceHint')}>
            <GitBranch size={12} aria-hidden />{t('dispatchIntent.isolated')}</span> : null}
          <button type="button" aria-expanded={detailsOpen} aria-controls={detailsId} onClick={() => setDetailsOpen(!detailsOpen)}
            className="inline-flex h-7 items-center gap-1 rounded px-1 hover:bg-ds-hover hover:text-ds-ink focus-visible:ring-2 focus-visible:ring-accent">
            {t(pending ? 'dispatchIntent.details' : detailsOpen ? 'dispatchIntent.hideDetails' : 'dispatchIntent.showDetails')}
            <ChevronDown size={13} aria-hidden className={detailsOpen ? 'rotate-180' : ''} />
          </button>
        </div>
        {timelineMembers.length === assignments.length && batch ? <AgentTimelineButton target={{
          kind: 'dispatch', threadId: intent.source.threadId, intentId: intent.intentId,
          title: recommendation.title, members: timelineMembers
        }} /> : null}
        {controls}
      </div>
      <div id={detailsId} hidden={!detailsOpen} className="mt-2 border-t border-ds-border-muted py-2">
        <h5 className="font-medium text-ds-ink">{t('dispatchIntent.details')}</h5>
        <p className="mt-2 whitespace-pre-wrap break-words leading-5">{recommendation.task}</p>
        {recommendation.acceptanceCriteria?.length ? <ul className="mt-2 space-y-1">
          {recommendation.acceptanceCriteria.map((criterion, index) => <li key={index} className="flex gap-1.5">
            <Check size={12} className="mt-1 shrink-0 text-ds-faint" aria-hidden /><span className="break-words">{criterion}</span>
          </li>)}
        </ul> : null}
        <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1">
          {!pending && !batch && workspaceName ? <span className="truncate" title={recommendation.workspace}>{workspaceName}</span> : null}
          {!pending ? permission : null}
          {autoStarted ? <span className="inline-flex items-center gap-1"><Timer size={12} aria-hidden />{t('dispatchIntent.autoStarted')}</span> : null}
        </div>
        {detailsOpen && !pending ? shown.map((assignment, index) => <div key={index} className="mt-2 min-w-0 break-words">
          {batch ? <span className="mr-2 font-medium">{assignment.label}</span> : null}
          {batch || assignment.profileId ? <AgentDispatchRouteLabel route={assignment} agentName={assignment.agentName} /> : null}
          {assignment.workspaceIsolation === 'worktree' ? <p className="mt-1">{t('dispatchIntent.isolatedWorkspaceHint')}</p> : null}
          <DispatchAssignmentDetails intent={intent} dispatches={overview?.dispatches} index={index} readOnly={locked} />
        </div>) : null}
      </div>
      {draft ? <div className="flex flex-wrap items-center gap-2 text-[12.5px]">
        <button type="button" disabled={busy || !draft.title.trim() || !draft.task.trim()} onClick={() => void save()}
          className="inline-flex h-8 items-center rounded-lg bg-accent px-3 font-medium text-white transition hover:brightness-110 disabled:opacity-50">
          {t('dispatchIntent.save')}
        </button>
        <button type="button" disabled={busy} onClick={() => { setDraft(undefined); void act('resume') }}
          className="inline-flex h-8 items-center rounded-lg px-2.5 text-ds-muted hover:bg-ds-hover hover:text-ds-ink disabled:opacity-50">
          {t('dispatchIntent.keepRecommendation')}
        </button>
      </div> : null}
      {saveError || (!routeFailed && error && !loadError) ? <p role="alert" className="break-words text-xs text-red-600 dark:text-red-300">{saveError || error}</p> : null}
      {!draft && routeFailed && error ? <p role="alert" className="break-words text-xs text-red-600 dark:text-red-300">
        {t('dispatchIntent.routeUpdateFailed', { message: error })}</p> : null}
      {intent.replacementReason ? <p className="break-words text-xs text-ds-muted">{intent.replacementReason}</p> : null}
    </footer>
  </section>
  // Never put a pending decision, route editor or stale-data warning behind a toggle.
  if (!ultra || intent.kind !== 'worker' || pending || draft || loadFailed || loadError || error ||
      intent.state === 'reviewing' || !assignments.length) return card
  return <InlineWorkers intent={intent} assignments={assignments} dispatches={overview?.dispatches}
    questions={overview?.questions} onOpenWorker={openWorker}>{card}</InlineWorkers>
}
