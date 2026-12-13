import { useEffect, useId, useMemo, useRef, useState, type ReactElement } from 'react'
import {
  AlertTriangle,
  ArrowUpRight,
  ChevronDown,
  ChevronRight,
  CircleAlert,
  Glasses,
  ListChecks,
  Loader2,
  Lock
} from 'lucide-react'
import type { TFunction } from 'i18next'
import { AssistantMarkdown } from './AssistantMarkdown'
import { FastContextCompactCoverage, FastContextEvidenceDetail } from './FastContextEvidenceDetail'
import { FastContextStepList } from './FastContextStepList'
import { SubagentStopControl } from './SubagentStopControl'
import { firstUsefulLine, type FastContextInputTask } from './fast-context-card-copy'
import {
  buildFastContextBatchesFromSteps,
  formatBytes,
  parseFastContextLiveMetadata,
  parseFastContextOutput,
  type ParsedFastContextOutput
} from './fast-context-view-model'
import { isTerminal, subagentStatusText, useOnScreen, type CardStatus, type FastContextEvidencePack } from './subagent-call-card-support'
import { useFastContextSteps } from './use-fast-context-steps'
import './fast-context-card.css'

const control = 'min-h-8 shrink-0 rounded-lg px-2 text-[12px] font-medium text-ds-muted hover:bg-ds-hover hover:text-ds-ink focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent'
const genericTitle = /^fast\s*context(?: retrieval)?$/i

export type FastContextAcpView = {
  isWrapper?: boolean
  agentLabel?: string
  phase?: 'requesting' | 'retrieving' | 'returning'
  rawOutput?: string
  errorCode?: string
  stoppedByUser?: boolean
}

export function FastContextCallCard({
  childId, status, onOpenChild, inGroup, title, query, summary, error, activity, pack, rawDetail, rawMeta, inputTasks, acp, model, elapsed, stepCount, t
}: {
  childId?: string
  status: CardStatus
  onOpenChild: () => void
  inGroup: boolean
  title: string
  query?: string
  summary?: string
  error?: string
  activity?: string
  pack?: FastContextEvidencePack
  rawDetail?: string
  rawMeta?: Record<string, unknown>
  inputTasks?: readonly FastContextInputTask[]
  acp?: FastContextAcpView
  model?: string
  elapsed: string
  stepCount?: number
  t: TFunction<'common'>
}): ReactElement {
  const returning = Boolean(acp?.phase === 'returning' && status === 'done')
  const awaitingApproval = Boolean(acp && status === 'awaiting-permission')
  const active = !isTerminal(status) || returning

  const [cardOpen, setCardOpen] = useState(true)
  const [settledStepsOpen, setSettledStepsOpen] = useState<boolean>()
  const [rawOpenOverride, setRawOpenOverride] = useState<boolean>()
  const [copied, setCopied] = useState(false)
  const copyTimerRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  useEffect(() => () => { if (copyTimerRef.current !== undefined) clearTimeout(copyTimerRef.current) }, [])

  const parsed = useMemo(
    () => parseFastContextOutput({
      detail: rawDetail,
      pack,
      summary,
      error,
      rawFallback: acp?.rawOutput
    }),
    [rawDetail, pack, summary, error, acp?.rawOutput]
  )
  const liveMetaBatch = useMemo(
    () => (active ? parseFastContextLiveMetadata(rawMeta, !returning) : undefined),
    [active, rawMeta, returning]
  )

  const stepsOpen = settledStepsOpen ?? (status === 'failed' || Boolean(acp && status === 'stopped'))
  const shouldLoadSteps = Boolean(
    cardOpen &&
    !awaitingApproval &&
    (active ? !liveMetaBatch : stepsOpen)
  )
  const cardRef = useRef<HTMLElement>(null)
  const { steps, loading, failed, reload } = useFastContextSteps(
    childId,
    shouldLoadSteps,
    active && !returning && !awaitingApproval && !liveMetaBatch,
    useOnScreen(cardRef)
  )
  const polledBatchData = useMemo(
    () => buildFastContextBatchesFromSteps(steps, active && !returning),
    [steps, active, returning]
  )
  const activeBatchData = liveMetaBatch ?? polledBatchData

  const bodyId = useId()
  const stepListId = useId()
  const resultDetailsId = useId()
  const rawOutputId = useId()

  const tasks = parsed.tasks.length > 0
    ? parsed.tasks
    : (inputTasks && inputTasks.length > 0 ? inputTasks : undefined)
  const taskCount = tasks?.length ?? 0
  const taskTitles = tasks?.map((task) => task.title).filter((value) => value && !genericTitle.test(value)) ?? []
  const effectiveQuery = query?.trim() || parsed.query
  const taskTitle =
    taskTitles.join(' · ') ||
    (!genericTitle.test(title) ? firstUsefulLine(title, 96) ?? '' : '') ||
    firstUsefulLine(effectiveQuery ?? tasks?.[0]?.query, 96) ||
    ''
  const fullQueryTooltip = tasks && tasks.length > 1
    ? tasks.map((task) => `T${task.index + 1}: ${task.title ? `${task.title} — ${task.query}` : task.query}`).join('\n')
    : (effectiveQuery || tasks?.[0]?.query || taskTitle || undefined)
  const prompts = tasks ?? (effectiveQuery ? [{ index: 0, title: '', query: effectiveQuery }] : [])

  const topSummary = parsed.summary
  const compactResult = !active && status === 'done' && parsed.kind !== 'fallback'
  const isPartial = compactResult && parsed.quality === 'partial'
  const hasEvidence = parsed.evidence.length > 0
  const degraded = Boolean(acp && status === 'done' && !returning && parsed.kind === 'fallback')
  const wrapperDegraded = Boolean(degraded && acp?.isWrapper !== false)
  const canonicalEmpty = Boolean(degraded && acp?.isWrapper === false)
  const rejectedBeforeRetrieval = Boolean(acp && status === 'failed' && !childId)
  const isNativeFallback = Boolean(
    !acp &&
    !active &&
    parsed.kind === 'fallback' &&
    Boolean(parsed.rawFallback) &&
    (status === 'done' || !childId)
  )
  const showResult = !active && (
    parsed.kind === 'summary-only' ||
    (parsed.kind === 'structured' && (
      Boolean(topSummary) ||
      parsed.evidence.length > 0 ||
      parsed.tasks.some((task) => Boolean(task.conclusion))
    ))
  )

  const rawOutput = (acp ? acp.rawOutput?.trim() : parsed.rawFallback) || undefined
  const rawOpen = rawOpenOverride ?? (wrapperDegraded || isNativeFallback)
  const acpPhase: 'requesting' | 'retrieving' | 'returning' = returning ? 'returning' : childId ? 'retrieving' : 'requesting'
  const returnedToAgent = Boolean(acp && ((status === 'done' && !returning) || (status === 'failed' && childId)))
  const agentName = acp?.agentLabel?.trim() || ''
  const displayAgent = agentName || t('fastContextAcpDefaultAgent', { defaultValue: 'ACP' })
  const chipText = returnedToAgent
    ? (agentName
        ? t('fastContextAcpReturnedTo', { agent: agentName, defaultValue: 'Returned to {{agent}}' })
        : t('fastContextAcpReturned', { defaultValue: 'Returned' }))
    : displayAgent

  const statusLabel = awaitingApproval
    ? t('fastContextAcpAwaitingStatus', { defaultValue: 'Awaiting approval' })
    : returning
      ? t('fastContextAcpPhaseReturning', { defaultValue: 'Returning to agent' })
      : rejectedBeforeRetrieval
        ? t('fastContextAcpRejectedStatus', { defaultValue: 'Call rejected' })
        : acp && status === 'stopped'
          ? t('fastContextStepCancelled', { defaultValue: 'Cancelled' })
          : isPartial
            ? t('fastContextStatusPartial', { defaultValue: 'Partial' })
            : isNativeFallback
              ? t('fastContextStatusUnstructured', { defaultValue: 'Unstructured' })
              : subagentStatusText(status, t)

  const showStatusBadge =
    awaitingApproval ||
    rejectedBeforeRetrieval ||
    status === 'failed' ||
    status === 'stopped' ||
    isNativeFallback ||
    (!acp && (status === 'running' || status === 'queued'))
  const statusTone = awaitingApproval || isNativeFallback
    ? 'rounded-full bg-amber-500/10 dark:bg-amber-500/15 px-2 py-[1px] text-amber-800 dark:text-amber-300'
    : status === 'failed' || rejectedBeforeRetrieval
      ? 'rounded-full bg-ds-danger-soft px-2 py-[1px] text-ds-danger dark:text-red-300'
      : status === 'running'
        ? 'text-accent'
        : 'text-ds-muted'

  const count = stepCount ?? (activeBatchData.metrics.totalOps || steps.length)
  const stepsToggleText = stepsOpen
    ? t('fastContextHideSteps', { defaultValue: 'Hide steps' })
    : count > 0
      ? t('fastContextShowStepCount', { count, defaultValue: 'Show {{count}} steps' })
      : t('fastContextShowSteps', { defaultValue: 'Show steps' })
  const toggleSteps = (): void => setSettledStepsOpen(!stepsOpen)
  const cardToggleLabel = cardOpen
    ? t('fastContextCollapseCard', { defaultValue: 'Collapse Fast Context' })
    : t('fastContextExpandCard', { defaultValue: 'Expand Fast Context' })
  const CardChevron = cardOpen ? ChevronDown : ChevronRight

  const visibleError = status === 'failed' ? firstUsefulLine(error ?? parsed.error, 240) : undefined
  const nonFatalError = !active && status === 'done' ? firstUsefulLine(parsed.error, 240) : undefined
  const inlineErrorCode = acp?.errorCode && (!visibleError || !visibleError.includes(acp.errorCode)) ? acp.errorCode : undefined
  const showPendingTaskPills = Boolean(
    acp && active && !awaitingApproval && !childId && activeBatchData.batches.length === 0 && tasks && tasks.length > 0
  )
  const hasCoverageNotice = !active && parsed.kind === 'structured' && (
    parsed.droppedCount > 0 || parsed.truncated || parsed.missing.length > 0
  )
  const multipleTasks = taskCount > 1 || steps.some((step) => step.taskIndexes.some((index) => index > 0))
  const copyText = !active && !degraded && !isNativeFallback ? buildCopyableConclusion(parsed) : undefined
  const compactDetailsAvailable = Boolean(childId || (hasEvidence && copyText))
  const footerBytes = polledBatchData.metrics.bytesScanned ?? liveMetaBatch?.metrics.bytesScanned
  const showFooter = cardOpen && !awaitingApproval

  const copyConclusion = (): void => {
    if (!copyText || typeof navigator === 'undefined' || !navigator.clipboard?.writeText) return
    void navigator.clipboard.writeText(copyText).then(() => {
      setCopied(true)
      if (copyTimerRef.current !== undefined) clearTimeout(copyTimerRef.current)
      copyTimerRef.current = setTimeout(() => setCopied(false), 1800)
    }).catch(() => undefined)
  }

  const stepHistory = childId && !active && !awaitingApproval && stepsOpen ? (
    <div id={stepListId} className={`px-3 pb-2.5${acp && status === 'stopped' ? ' opacity-70' : ''}`}>
      {polledBatchData.batches.length > 0 ? (
        <FastContextStepList key={childId} batchData={polledBatchData} active={false}
          mode="history" multipleTasks={multipleTasks} t={t} />
      ) : failed ? (
        <div className="flex flex-wrap items-center gap-x-1.5 text-[12px] text-ds-muted">
          <span>{t('fastContextStepsUnavailable', { defaultValue: 'Could not load retrieval steps.' })}</span>
          <button type="button" className={control} onClick={reload}>
            {t('fastContextReloadSteps', { defaultValue: 'Reload steps' })}
          </button>
        </div>
      ) : (
        <p className="break-words text-[12px] leading-5 text-ds-muted" data-testid="subagent-activity-line">
          {loading ? t('explorePeekLoading') : t('fastContextStepsEmpty', { defaultValue: 'No retrieval steps recorded.' })}
        </p>
      )}
    </div>
  ) : <div id={stepListId} hidden />

  const openProcessButton = childId ? (
    <button type="button" className={`${control} inline-flex min-w-8 items-center justify-center gap-1`}
      onClick={onOpenChild} title={t('exploreViewProcess')} aria-label={t('exploreViewProcess')}
      data-testid="explore-open-process-button">
      {compactResult ? t('exploreViewProcessShort') : null}
      <ArrowUpRight size={14} aria-hidden="true" />
      {!compactResult && !active ? t('exploreViewProcessShort') : null}
    </button>
  ) : null

  return (
    <section
      ref={cardRef}
      className={`ds-fc-card${compactResult ? ' ds-fc-compact' : ''} ${inGroup ? 'border-t border-ds-border-muted first:border-t-0' : 'overflow-hidden rounded-xl border border-ds-border bg-ds-card'}`}
      aria-label={['Fast Context', taskTitle, acp ? chipText : '', statusLabel].filter(Boolean).join(' · ')}
      data-testid="subagent-call-card"
      data-explore="true"
      data-acp={acp ? 'true' : undefined}
      data-activity-label={activity ?? ''}
      data-conclusion-expanded={compactResult && cardOpen && hasEvidence && stepsOpen && copyText ? 'true' : 'false'}
    >
      {compactResult ? (
        <div className="ds-fc-compact-head" data-subagent-header>
          <button type="button" className="ds-fc-head-trigger focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent"
            aria-controls={bodyId} aria-expanded={cardOpen} aria-label={cardToggleLabel}
            onClick={() => setCardOpen((value) => !value)} data-testid="fast-context-card-toggle">
            <Glasses size={14} className="shrink-0 text-ds-muted" aria-hidden="true" />
            <span className="shrink-0 whitespace-nowrap font-semibold text-ds-ink">Fast Context</span>
            <span className="min-w-0 flex-1 truncate text-ds-muted" title={fullQueryTooltip} data-subagent-name>{taskTitle}</span>
            {elapsed ? <span className="shrink-0 whitespace-nowrap text-[12px] tabular-nums text-ds-muted" data-subagent-trailing>{elapsed}</span> : null}
            <CardChevron size={14} className="shrink-0 text-ds-muted" aria-hidden="true" />
          </button>
          <span className="sr-only" data-testid="fast-context-status">{statusLabel}</span>
          <span hidden data-testid="subagent-route-metadata" data-agent-id="explore" data-model={model ?? ''} />
        </div>
      ) : (
      <div className="ds-fc-head px-2.5 py-2" data-subagent-header>
        <button
          type="button"
          className="ds-fc-head-trigger focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent"
          aria-controls={bodyId}
          aria-expanded={cardOpen}
          aria-label={cardToggleLabel}
          onClick={() => setCardOpen((v) => !v)}
          data-testid="fast-context-card-toggle"
        >
          <HeaderGlyph
            active={active}
            awaitingApproval={awaitingApproval}
            status={status}
            degraded={wrapperDegraded || isNativeFallback}
          />
          <span className="shrink-0 text-[13px] font-semibold text-ds-muted">Fast Context</span>
          {taskTitle ? (
            <span
              className="min-w-0 truncate text-[13.5px] font-semibold text-ds-ink"
              title={fullQueryTooltip}
              data-subagent-name
            >
              {taskTitle}
            </span>
          ) : null}
          <CardChevron size={15} className="shrink-0 text-ds-faint" aria-hidden="true" />
        </button>

        <div className="ds-fc-head-tail">
          {acp ? (
            <span
              className="inline-flex h-[22px] max-w-[12rem] items-center gap-1.5 rounded-full border border-ds-border-muted bg-ds-card pl-1 pr-2 text-[11px] font-medium text-ds-muted"
              title={t('fastContextAcpSourceTitle', { agent: displayAgent, defaultValue: 'Started by {{agent}} via MCP kun-tools' })}
              data-testid="fast-context-acp-source"
            >
              <span className="h-3.5 w-3.5 shrink-0 rounded-full bg-gradient-to-br from-[#4f8cff] to-[#a46bff]" aria-hidden="true" />
              <span className="truncate">{chipText}</span>
            </span>
          ) : null}
          <span
            className={showStatusBadge ? `shrink-0 whitespace-nowrap text-[11px] font-medium ${statusTone}` : 'sr-only'}
            data-testid="fast-context-status"
          >
            {statusLabel}
          </span>
          {elapsed && !awaitingApproval && !rejectedBeforeRetrieval ? (
            <span className="shrink-0 px-1 text-[12px] font-medium tabular-nums text-ds-muted" data-subagent-trailing>
              {elapsed}
            </span>
          ) : null}
          {active && !returning && !awaitingApproval ? (
            <span className="[&_button]:min-h-8 [&_button]:min-w-8">
              <SubagentStopControl childId={childId} active t={t} />
            </span>
          ) : null}
          {(wrapperDegraded || isNativeFallback) && rawOutput ? (
            <button
              type="button"
              className={control}
              aria-controls={rawOutputId}
              aria-expanded={rawOpen}
              onClick={() => setRawOpenOverride(!rawOpen)}
              data-testid="fast-context-raw-toggle"
            >
              {t('fastContextAcpRawOutput', { defaultValue: 'Raw output' })}
            </button>
          ) : null}
          {openProcessButton}
          {childId && !active ? (
            <button
              type="button"
              className={`${control} grid min-w-8 place-items-center`}
              title={stepsToggleText}
              aria-label={stepsToggleText}
              aria-controls={stepListId}
              aria-expanded={stepsOpen}
              onClick={toggleSteps}
              data-testid="fast-context-step-toggle"
            >
              <ListChecks size={15} aria-hidden="true" />
            </button>
          ) : null}
        </div>
      </div>
      )}

      <div id={bodyId} hidden={!cardOpen}>
        {cardOpen && compactResult ? (
          <>
            {hasEvidence ? <FastContextEvidenceDetail parsed={parsed} compact t={t} /> : copyText ? (
              <AssistantMarkdown text={copyText} streaming={false} className="ds-markdown break-words px-1.5 py-2 text-[13px] leading-5 text-ds-ink" />
            ) : (
              <p className="px-1.5 py-2 text-[12px] text-ds-muted">{t('fastContextNoEvidence', { defaultValue: 'No file evidence was returned.' })}</p>
            )}
            {!hasEvidence && acp && copyText ? (
              <button type="button" className={control} onClick={copyConclusion} data-testid="fast-context-copy-conclusion">
                {copied ? t('fastContextCopied', { defaultValue: 'Copied' }) : t('fastContextCopyConclusion', { defaultValue: 'Copy conclusion' })}
              </button>
            ) : null}
            {nonFatalError ? (
              <p className="px-1.5 py-1 text-[12px] text-ds-muted [overflow-wrap:anywhere]" data-testid="fast-context-output-error">
                {nonFatalError}
              </p>
            ) : null}
            <CompactResultFooter parsed={parsed} showDetails={compactDetailsAvailable} detailsId={resultDetailsId}
              detailsOpen={stepsOpen} toggleDetails={toggleSteps} openProcessButton={openProcessButton} t={t} />
            <div id={resultDetailsId} hidden={!stepsOpen}>
              {stepsOpen ? (
                <div className="ds-fc-result-details">
                  {hasEvidence && copyText ? (
                    <div className="px-3 py-2">
                      <p className="mb-1 text-[11.5px] font-semibold text-ds-muted">{t('fastContextConclusion', { defaultValue: 'Conclusion' })}</p>
                      <AssistantMarkdown text={copyText} streaming={false} className="ds-markdown break-words text-[13px] leading-5 text-ds-ink" />
                      {topSummary ? parsed.tasks.map((task) => task.conclusion && task.conclusion !== topSummary ? (
                        <p key={task.index} className="mt-1 text-[12.5px] leading-5 text-ds-muted [overflow-wrap:anywhere]">
                          {parsed.tasks.length > 1 ? <strong>{task.title}: </strong> : null}{task.conclusion}
                        </p>
                      ) : null) : null}
                      {acp ? (
                        <button type="button" className={control} onClick={copyConclusion} data-testid="fast-context-copy-conclusion">
                          {copied ? t('fastContextCopied', { defaultValue: 'Copied' }) : t('fastContextCopyConclusion', { defaultValue: 'Copy conclusion' })}
                        </button>
                      ) : null}
                    </div>
                  ) : null}
                  {stepHistory}
                  <div className="flex flex-wrap items-center gap-x-2 px-3 pb-2 text-[11.5px] text-ds-muted">
                    {acp ? <span data-testid="fast-context-acp-source">{chipText}</span> : null}
                    {count > 0 ? <span>{t('subagentSteps', { count })}</span> : null}
                    {footerBytes && footerBytes > 0 ? <span>{formatBytes(footerBytes)}</span> : null}
                    <span>{t('subagentPolicyReadOnly')}</span>
                    {model ? <span className="max-w-full truncate font-mono" title={model}>{model}</span> : null}
                  </div>
                </div>
              ) : null}
            </div>
          </>
        ) : cardOpen ? (
          <>
            {acp && active && !awaitingApproval ? <AcpPhaseBar phase={acpPhase} t={t} /> : null}

            {awaitingApproval ? (
              <div
                className="mx-3 mb-2.5 rounded-lg bg-amber-500/10 dark:bg-amber-500/15 px-2.5 py-2 text-[12px] leading-5 text-amber-800 dark:text-amber-300"
                data-testid="fast-context-acp-awaiting"
              >
                {t('fastContextAcpAwaitingBody', {
                  agent: displayAgent,
                  defaultValue: '{{agent}} requested kun-tools / fast_context (read-only retrieval). Review it in the approval card below.'
                })}
              </div>
            ) : null}

            {active && !awaitingApproval && !showPendingTaskPills && prompts.length > 0 ? (
              <div className="space-y-1 px-3 pb-2 text-[12.5px] leading-5 text-ds-muted" data-testid="fast-context-intent">
                {prompts.map((prompt) => (
                  <p key={prompt.index} className="break-words">
                    {prompts.length > 1 ? <span className="mr-1.5 font-mono text-[11px] text-ds-faint">T{prompt.index + 1}</span> : null}
                    {prompt.query}
                  </p>
                ))}
              </div>
            ) : null}

            {showPendingTaskPills && tasks ? (
              <ul
                className="flex flex-col items-start gap-1.5 px-3 pb-3"
                data-testid="fast-context-pending-tasks"
                aria-label={t('fastContextStepList', { defaultValue: 'Retrieval steps' })}
              >
                {tasks.map((task) => (
                  <li key={task.index} className="flex max-w-full items-center gap-2 rounded-lg border border-dashed border-ds-border px-2.5 py-1 text-[12.5px] leading-[18px] text-ds-muted">
                    <span className="shrink-0 rounded bg-ds-subtle px-1 font-mono text-[10.5px] font-semibold text-ds-faint">T{task.index + 1}</span>
                    <span className="min-w-0 break-words">{task.title || task.query}</span>
                  </li>
                ))}
              </ul>
            ) : null}

            {active && !awaitingApproval ? (
              <div className="px-3 pb-2.5">
                {activeBatchData.batches.length > 0 ? (
                  <FastContextStepList
                    key={childId ?? 'live-meta'}
                    batchData={activeBatchData}
                    active={!returning}
                    mode="live-batch"
                    elapsed={elapsed}
                    multipleTasks={multipleTasks}
                    t={t}
                  />
                ) : failed && childId ? (
                  <div className="flex flex-wrap items-center gap-x-1.5 text-[12px] text-ds-muted">
                    <span>{t('fastContextStepsUnavailable', { defaultValue: 'Could not load retrieval steps.' })}</span>
                    <button type="button" className={control} onClick={reload}>
                      {t('fastContextReloadSteps', { defaultValue: 'Reload steps' })}
                    </button>
                  </div>
                ) : !showPendingTaskPills ? (
                  <p className="break-words rounded-lg border border-dashed border-ds-border-muted bg-ds-subtle px-2.5 py-2 text-[12px] leading-5 text-ds-muted" data-testid="subagent-activity-line">
                    {activity || (loading ? t('explorePeekLoading') : t('fastContextRetrievingPlaceholder', { defaultValue: 'Searching repository context…' }))}
                  </p>
                ) : null}
              </div>
            ) : null}

            {acp && status === 'stopped' ? (
              <div className="mx-3 mb-2 rounded-lg bg-ds-subtle px-2.5 py-2 text-[12px] leading-5 text-ds-muted" data-testid="fast-context-acp-cancelled">
                {acp.stoppedByUser
                  ? t('fastContextAcpStoppedByUser', { defaultValue: 'Stopped Kun retrieval; the agent will receive a cancelled result.' })
                  : t('fastContextAcpCancelledByAgent', { agent: displayAgent, defaultValue: '{{agent}} ended this call; Kun retrieval was stopped.' })}
              </div>
            ) : null}

            {childId && !active && !awaitingApproval ? stepHistory : null}

            {showResult ? (
              <div className="border-t border-ds-border-muted px-3 py-2.5">
                {topSummary ? (
                  <>
                    <p className="mb-1 text-[11.5px] font-semibold text-ds-muted">
                      {t('fastContextConclusion', { defaultValue: 'Conclusion' })}
                    </p>
                    <AssistantMarkdown text={topSummary} streaming={false} className="ds-markdown break-words text-[13px] leading-5 text-ds-ink" />
                  </>
                ) : null}
                <FastContextEvidenceDetail parsed={parsed} topSummary={topSummary} t={t} />
              </div>
            ) : null}

            {nonFatalError ? (
              <div className="mx-3 mb-2 flex items-start gap-2 rounded-lg bg-ds-danger-soft px-2.5 py-2 text-[12px] leading-5 text-ds-danger dark:text-red-300" data-testid="fast-context-output-error">
                <CircleAlert size={14} className="mt-0.5 shrink-0" aria-hidden="true" />
                <p className="min-w-0 break-words">{nonFatalError}</p>
              </div>
            ) : null}

            {hasCoverageNotice ? (
              <div className="mx-3 mb-2.5 space-y-1 rounded-lg bg-amber-500/10 dark:bg-amber-500/15 px-2.5 py-2 text-[12px] leading-5 text-amber-800 dark:text-amber-300" data-testid="fast-context-missing">
                {parsed.truncated || parsed.droppedCount > 0 ? (
                  <p className="flex items-center gap-1.5 font-medium">
                    <AlertTriangle size={13.5} className="shrink-0" aria-hidden="true" />
                    <span>
                      {[
                        parsed.truncated ? t('fastContextCoverageTruncated', { defaultValue: 'Coverage truncated; some matching files were not scanned.' }) : '',
                        parsed.droppedCount > 0 ? t('fastContextDroppedEvidence', { count: parsed.droppedCount, defaultValue: 'Skipped {{count}} invalid evidence items.' }) : ''
                      ].filter(Boolean).join(' ')}
                    </span>
                  </p>
                ) : null}
                {parsed.missing.length === 1 ? (
                  <p className="break-words">
                    <span className="font-medium">{t('fastContextUncertaintiesLabel', { defaultValue: 'Open questions' })}: </span>
                    {parsed.missing[0]}
                  </p>
                ) : parsed.missing.length > 1 ? (
                  <div>
                    <p className="font-medium">{t('fastContextUncertaintiesLabel', { defaultValue: 'Open questions' })}</p>
                    <ul className="mt-0.5 list-disc space-y-0.5 pl-4">
                      {parsed.missing.map((item) => <li key={item} className="break-words">{item}</li>)}
                    </ul>
                  </div>
                ) : null}
              </div>
            ) : null}

            {rejectedBeforeRetrieval ? (
              <div className="mx-3 mb-2 rounded-lg bg-ds-danger-soft px-2.5 py-2 text-[12px] leading-5 text-ds-danger dark:text-red-300" data-testid="fast-context-acp-rejected">
                <p className="min-w-0 break-words">
                  {visibleError ? <>{visibleError}{' '}</> : null}
                  {inlineErrorCode ? <><code className="ds-fc-path rounded bg-ds-card px-1 font-mono text-[11px]">{inlineErrorCode}</code>{' '}</> : null}
                  {t('fastContextAcpRetryByAgent', { agent: displayAgent, defaultValue: 'The error was returned to {{agent}}, which will decide whether to retry.' })}
                </p>
              </div>
            ) : (status === 'failed' || (status === 'stopped' && !acp)) ? (
              <div className="flex items-start gap-2 px-3 pb-2.5 text-[12px] leading-5 text-ds-muted">
                <CircleAlert className={`mt-0.5 shrink-0 ${status === 'failed' ? 'text-ds-danger dark:text-red-400' : 'text-ds-muted'}`} size={14} aria-hidden="true" />
                <p className="min-w-0 break-words">
                  {visibleError ? <>{visibleError}{' '}</> : null}
                  {inlineErrorCode ? <><code className="ds-fc-path rounded bg-ds-subtle px-1 font-mono text-[11px]">{inlineErrorCode}</code>{' '}</> : null}
                  {acp
                    ? t('fastContextAcpRetryByAgent', { agent: displayAgent, defaultValue: 'The error was returned to {{agent}}, which will decide whether to retry.' })
                    : t('fastContextRunAgain', { defaultValue: 'Start a new retrieval to try again.' })}
                </p>
              </div>
            ) : null}

            {wrapperDegraded ? (
              <div className="mx-3 mb-2 rounded-lg bg-amber-500/10 dark:bg-amber-500/15 px-2.5 py-2 text-[12px] leading-5 text-amber-800 dark:text-amber-300" data-testid="fast-context-acp-degraded">
                {rawOutput
                  ? t('fastContextAcpDegraded', { defaultValue: 'The evidence pack was not synced to Kun, so only the text returned to the agent is shown. File and line references may be incomplete.' })
                  : t('fastContextAcpDegradedEmpty', { defaultValue: 'The evidence pack was not synced to Kun, and the agent did not return readable output.' })}
              </div>
            ) : canonicalEmpty ? (
              <p className="px-3 pb-2.5 text-[12px] leading-5 text-ds-muted" data-testid="fast-context-canonical-empty">
                {t('fastContextCanonicalEmpty', { defaultValue: 'No structured evidence pack was recorded.' })}
              </p>
            ) : isNativeFallback ? (
              <div className="mx-3 mb-2 flex items-start gap-2 rounded-lg bg-amber-500/10 dark:bg-amber-500/15 px-2.5 py-2 text-[12px] leading-5 text-amber-800 dark:text-amber-300" data-testid="fast-context-fallback">
                <AlertTriangle size={14} className="mt-0.5 shrink-0" aria-hidden="true" />
                <p className="min-w-0 break-words">
                  {t('fastContextFallbackNotice', { defaultValue: 'Output did not match the structured Fast Context schema. Showing the raw text returned below.' })}
                </p>
              </div>
            ) : null}

            {(wrapperDegraded || rejectedBeforeRetrieval || isNativeFallback) && rawOutput && rawOpen ? (
              <pre id={rawOutputId} data-testid="fast-context-raw-output"
                className="ds-fc-code mx-3 mb-2.5 max-h-48 overflow-auto whitespace-pre-wrap break-words rounded-lg border border-ds-border-muted bg-ds-subtle px-3 py-2 font-mono text-[11.5px] leading-5 text-ds-muted"
              >{rawOutput}</pre>
            ) : null}
          </>
        ) : null}
      </div>

      {showFooter && !compactResult ? (
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1 border-t border-ds-border-muted px-3 py-1 text-[11.5px] text-ds-muted">
          {rejectedBeforeRetrieval ? (
            <>
              <span>{t('fastContextAcpWrapperErrorSource', { defaultValue: 'Source: wrapper error' })}</span>
              <span className="sr-only" data-testid="subagent-route-metadata" data-agent-id="explore" data-model={model ?? ''}>{model}</span>
              {rawOutput ? (
                <button type="button" className={`${control} ml-auto`} aria-controls={rawOutputId} aria-expanded={rawOpen}
                  onClick={() => setRawOpenOverride(!rawOpen)} data-testid="fast-context-raw-toggle"
                >{t('fastContextAcpRawOutput', { defaultValue: 'Raw output' })}</button>
              ) : null}
            </>
          ) : wrapperDegraded ? (
            <>
              <span>{t('fastContextAcpWrapperRetained', { defaultValue: 'Wrapper retained · MCP output' })}</span>
              <span className="sr-only" data-testid="subagent-route-metadata" data-agent-id="explore" data-model={model ?? ''}>{model}</span>
              {childId ? (
                <button type="button" className={`${control} ml-auto`} onClick={toggleSteps} aria-controls={stepListId} aria-expanded={stepsOpen}
                  data-testid="fast-context-footer-toggle"
                >{stepsToggleText}</button>
              ) : null}
            </>
          ) : (
            <>
              {count > 0 || stepCount === 0 ? <span>{t('subagentSteps', { count })}</span> : null}
              {taskCount > 1 ? <span>{t('fastContextTaskCount', { count: taskCount, defaultValue: '{{count}} tasks' })}</span> : null}
              {!active && parsed.evidenceCount > 0 ? (
                <span data-testid="fast-context-evidence-summary">
                  {acp && status === 'failed'
                    ? t('fastContextAcpPartialEvidence', { count: parsed.evidenceCount, defaultValue: '{{count}} evidence returned' })
                    : t('fastContextEvidenceCount', { count: parsed.evidenceCount, defaultValue: '{{count}} evidence' })}
                </span>
              ) : null}
              {!active && footerBytes && footerBytes > 0 ? <span className="tabular-nums">{formatBytes(footerBytes)}</span> : null}
              <span className={model ? 'max-w-full truncate font-mono' : 'sr-only'} title={model}
                data-testid="subagent-route-metadata" data-agent-id="explore" data-model={model ?? ''}>{model}</span>
              <span>{t('subagentPolicyReadOnly')}</span>
              {acp && active ? <span className="ml-auto text-ds-faint">{t('fastContextAcpViaMcp', { defaultValue: 'Via MCP · kun-tools' })}</span> : null}
              {(acp && copyText) || (childId && !active) ? (
                <span className="ml-auto flex items-center gap-1">
                  {acp && copyText ? (
                    <button type="button" className={control} onClick={copyConclusion} data-testid="fast-context-copy-conclusion">
                      {copied ? t('fastContextCopied', { defaultValue: 'Copied' }) : t('fastContextCopyConclusion', { defaultValue: 'Copy conclusion' })}
                    </button>
                  ) : null}
                  {childId && !active ? (
                    <button type="button" className={control} onClick={toggleSteps} aria-controls={stepListId} aria-expanded={stepsOpen}
                      data-testid="fast-context-footer-toggle"
                    >{stepsToggleText}</button>
                  ) : null}
                </span>
              ) : null}
            </>
          )}
        </div>
      ) : null}
    </section>
  )
}

function CompactResultFooter({ parsed, showDetails, detailsId, detailsOpen, toggleDetails, openProcessButton, t }: {
  parsed: ParsedFastContextOutput
  showDetails: boolean
  detailsId: string
  detailsOpen: boolean
  toggleDetails: () => void
  openProcessButton: ReactElement | null
  t: TFunction<'common'>
}): ReactElement | null {
  if (parsed.quality !== 'partial' && !showDetails && !openProcessButton) return null
  const detailsLabel = t('fastContextResultDetails', { defaultValue: 'Result details' })
  return (
    <footer className="ds-fc-compact-footer" data-testid="fast-context-compact-footer">
      <FastContextCompactCoverage parsed={parsed} t={t} />
      {showDetails || openProcessButton ? (
        <div className="ms-auto flex shrink-0 items-center gap-1">
          {showDetails ? (
            <button type="button" className={`${control} grid min-w-8 place-items-center`} onClick={toggleDetails}
              aria-label={detailsLabel} title={detailsLabel} aria-controls={detailsId} aria-expanded={detailsOpen}
              data-testid="fast-context-footer-toggle">
              <ListChecks size={14} aria-hidden="true" />
            </button>
          ) : null}
          {openProcessButton}
        </div>
      ) : null}
    </footer>
  )
}

function HeaderGlyph({ active, awaitingApproval, status, degraded }: {
  active: boolean; awaitingApproval: boolean; status: CardStatus; degraded: boolean
}): ReactElement {
  if (awaitingApproval) {
    return <span className="shrink-0 text-amber-600 dark:text-amber-400" aria-hidden="true"><Lock size={15} /></span>
  }
  if (active) {
    return <span className="shrink-0 text-accent" aria-hidden="true"><Loader2 size={16} className="motion-safe:animate-spin" /></span>
  }
  const tone = status === 'failed'
    ? 'text-ds-danger dark:text-red-400'
    : degraded ? 'text-amber-600 dark:text-amber-400' : 'text-ds-muted'
  return <span className={`shrink-0 ${tone}`} aria-hidden="true"><Glasses size={17} /></span>
}

function AcpPhaseBar({ phase, t }: {
  phase: 'requesting' | 'retrieving' | 'returning'
  t: TFunction<'common'>
}): ReactElement {
  const activeIndex = phase === 'requesting' ? 0 : phase === 'retrieving' ? 1 : 2
  const steps = [
    t('fastContextAcpPhaseRequested', { defaultValue: 'Agent requested' }),
    activeIndex === 1
      ? t('fastContextAcpPhaseRetrieving', { defaultValue: 'Kun retrieving' })
      : t('fastContextAcpPhaseRetrieval', { defaultValue: 'Kun retrieval' }),
    t('fastContextAcpPhaseReturning', { defaultValue: 'Return to agent' })
  ]
  return (
    <ol
      className="flex flex-wrap items-center gap-x-2 gap-y-1 px-3 pb-2 text-[11.5px] text-ds-faint"
      aria-label={t('fastContextAcpPhaseLabel', { defaultValue: 'Retrieval stage' })}
      data-testid="fast-context-acp-phase"
      data-acp-phase={phase}
    >
      {steps.map((label, index) => {
        const state = index < activeIndex ? 'done' : index === activeIndex ? 'active' : 'pending'
        return (
          <li key={index} className="inline-flex items-center gap-2" aria-current={state === 'active' ? 'step' : undefined}>
            {index > 0 ? <span className="h-px w-5 bg-ds-border-muted" aria-hidden="true" /> : null}
            <span className={`inline-flex items-center gap-1.5 ${state === 'active' ? 'font-semibold text-accent' : state === 'done' ? 'text-ds-muted' : 'text-ds-faint'}`}>
              <span className={`h-[7px] w-[7px] rounded-full ${state === 'active' ? 'bg-accent ring-[3px] ring-accent-soft' : state === 'done' ? 'bg-ds-success' : 'bg-ds-border'}`} aria-hidden="true" />
              <span>{label}</span>
            </span>
          </li>
        )
      })}
    </ol>
  )
}

function buildCopyableConclusion(parsed: ParsedFastContextOutput): string | undefined {
  if (parsed.summary?.trim()) return parsed.summary.trim()
  const lines = parsed.tasks
    .map((task) => {
      const value = task.conclusion?.trim()
      if (!value) return ''
      return parsed.tasks.length > 1 ? `${task.title}: ${value}` : value
    })
    .filter(Boolean)
  return lines.length > 0 ? lines.join('\n\n') : undefined
}
