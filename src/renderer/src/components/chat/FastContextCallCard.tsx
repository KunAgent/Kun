import {
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactElement
} from 'react'
import { createPortal } from 'react-dom'
import {
  AlertTriangle,
  ArrowUpRight,
  Check,
  ChevronRight,
  CircleAlert,
  Copy,
  Lock,
  Search
} from 'lucide-react'
import type { TFunction } from 'i18next'
import { AssistantMarkdown } from './AssistantMarkdown'
import { FastContextCompactCoverage, FastContextEvidenceDetail } from './FastContextEvidenceDetail'
import { FastContextStepList } from './FastContextStepList'
import { SubagentStopControl } from './SubagentStopControl'
import { firstUsefulLine, type FastContextInputTask } from './fast-context-card-copy'
import {
  buildFastContextBatchesFromSteps,
  countFastContextFiles,
  formatBytes,
  formatFastContextDurationParts,
  parseFastContextLiveMetadata,
  parseFastContextOutput,
  type ParsedFastContextOutput
} from './fast-context-view-model'
import { isTerminal, subagentStatusText, useOnScreen, type CardStatus, type FastContextEvidencePack } from './subagent-call-card-support'
import { useTimelineRowState } from './timeline-row-state'
import { useFastContextSteps } from './use-fast-context-steps'
import './fast-context-card.css'

const genericTitle = /^fast\s*context(?: retrieval)?$/i
const TOOLTIP_OPEN_DELAY_MS = 140
const TOOLTIP_MARGIN_PX = 8
const TOOLTIP_GAP_PX = 8
const TOOLTIP_POINTER_INSET_PX = 14

export type FastContextAcpView = {
  isWrapper?: boolean
  agentLabel?: string
  phase?: 'requesting' | 'retrieving' | 'returning'
  rawOutput?: string
  errorCode?: string
  stoppedByUser?: boolean
}

export function FastContextCallCard({
  childId, status, onOpenChild, inGroup, portrait, title, query, summary, error, activity, pack, rawDetail, rawMeta, inputTasks, acp, model, elapsed, durationMs, stepCount, t
}: {
  childId?: string
  status: CardStatus
  onOpenChild: () => void
  inGroup: boolean
  portrait?: ReactElement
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
  durationMs?: number
  stepCount?: number
  t: TFunction<'common'>
}): ReactElement {
  const returning = Boolean(acp?.phase === 'returning' && status === 'done')
  const awaitingApproval = Boolean(acp && status === 'awaiting-permission')
  const active = !isTerminal(status) || returning

  const [cardOpenOverride, setCardOpenOverride] = useTimelineRowState<boolean | undefined>(`fastContextOpen:${childId ?? title}`, undefined)
  const [settledStepsOpen, setSettledStepsOpen] = useState<boolean>()
  const [rawOpenOverride, setRawOpenOverride] = useState<boolean>()
  const [copyState, setCopyState] = useState<'idle' | 'copied' | 'failed'>('idle')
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
  // A settled retrieval folds to one line. Anything the user may need to act on
  // (failure, cancellation, unreadable output) stays open until they close it.
  const cardOpen = cardOpenOverride ?? (active || status !== 'done' || parsed.kind === 'fallback' || Boolean(parsed.error))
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
  const queryTipId = useId()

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
  const hasEvidence = parsed.evidence.length > 0
  const fileCount = useMemo(() => countFastContextFiles(parsed.evidence), [parsed.evidence])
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
  const isSettledDone = !active && status === 'done' && !wrapperDegraded && !isNativeFallback
  const isPartial = isSettledDone && parsed.kind !== 'fallback' && parsed.quality === 'partial'
  const copyText = !active && !degraded && !isNativeFallback ? buildCopyableConclusion(parsed) : undefined
  const isNoMatches = isSettledDone && !hasEvidence && !copyText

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
          : status === 'failed'
            ? t('fastContextStatusFailed', { defaultValue: subagentStatusText('failed', t) })
            : isPartial
              ? t('fastContextStatusPartial', { defaultValue: 'Partial' })
              : isNativeFallback
                ? t('fastContextStatusUnstructured', { defaultValue: 'Unstructured' })
                : subagentStatusText(status, t)

  const elapsedDisplay = useMemo(() => {
    if (awaitingApproval || rejectedBeforeRetrieval) return ''
    const ms = active
      ? liveMetaBatch?.metrics.elapsedMs
      : (typeof durationMs === 'number' && Number.isFinite(durationMs) ? durationMs : undefined)
    if (ms !== undefined) {
      const parts = formatFastContextDurationParts(ms, active)
      return parts.kind === 'seconds'
        ? t('fastContextDurationSeconds', { seconds: parts.seconds, defaultValue: '{{seconds}}s' })
        : parts.text
    }
    return elapsed
  }, [active, awaitingApproval, durationMs, elapsed, liveMetaBatch?.metrics.elapsedMs, rejectedBeforeRetrieval, t])

  const count = stepCount ?? (activeBatchData.metrics.totalOps || steps.length)
  const toggleSteps = (): void => setSettledStepsOpen(!stepsOpen)
  const cardToggleLabel = cardOpen
    ? t('fastContextCollapseCard', { defaultValue: 'Collapse Fast Context' })
    : t('fastContextExpandCard', { defaultValue: 'Expand Fast Context' })

  const visibleError = status === 'failed' ? firstUsefulLine(error ?? parsed.error, 240) : undefined
  const nonFatalError = !active && status === 'done' ? firstUsefulLine(parsed.error, 240) : undefined
  const inlineErrorCode = acp?.errorCode && (!visibleError || !visibleError.includes(acp.errorCode)) ? acp.errorCode : undefined
  const showPendingTaskPills = Boolean(
    acp && active && !awaitingApproval && !childId && activeBatchData.batches.length === 0 && tasks && tasks.length > 0
  )
  const multipleTasks = taskCount > 1 || steps.some((step) => step.taskIndexes.some((index) => index > 0))
  const footerBytes = polledBatchData.metrics.bytesScanned ?? liveMetaBatch?.metrics.bytesScanned
  const showRawToggle = Boolean((wrapperDegraded || rejectedBeforeRetrieval || isNativeFallback) && rawOutput)
  const detailsAvailable = Boolean(
    childId ||
    (hasEvidence && copyText) ||
    (acp && !rejectedBeforeRetrieval) ||
    wrapperDegraded ||
    rejectedBeforeRetrieval ||
    Boolean(model)
  )

  const { triggerRef, queryRef, tipRef, tipOpen, tipHandlers } = useQueryTooltip(fullQueryTooltip, taskTitle)

  const copyConclusion = (): void => {
    if (!copyText || typeof navigator === 'undefined' || !navigator.clipboard?.writeText) {
      setCopyState('failed')
      if (copyTimerRef.current !== undefined) clearTimeout(copyTimerRef.current)
      copyTimerRef.current = setTimeout(() => setCopyState('idle'), 1800)
      return
    }
    void navigator.clipboard.writeText(copyText).then(() => {
      setCopyState('copied')
      if (copyTimerRef.current !== undefined) clearTimeout(copyTimerRef.current)
      copyTimerRef.current = setTimeout(() => setCopyState('idle'), 1800)
    }).catch(() => {
      setCopyState('failed')
      if (copyTimerRef.current !== undefined) clearTimeout(copyTimerRef.current)
      copyTimerRef.current = setTimeout(() => setCopyState('idle'), 1800)
    })
  }

  const copyButtonLabel = copyState === 'copied'
    ? t('fastContextCopied', { defaultValue: 'Copied' })
    : copyState === 'failed'
      ? t('fastContextCopyFailed', { defaultValue: 'Copy failed' })
      : t('fastContextCopyConclusion', { defaultValue: 'Copy conclusion' })

  const openProcessButton = childId ? (
    <button
      type="button"
      className="ds-fc-inline-action"
      onClick={onOpenChild}
      title={t('exploreViewProcess')}
      aria-label={t('exploreViewProcess')}
      data-testid="explore-open-process-button"
    >
      <span className="ds-fc-action-label">{t('exploreViewProcessShort')}</span>
      <ArrowUpRight size={13} aria-hidden="true" />
    </button>
  ) : null

  const stepHistory = childId && !active && !awaitingApproval && stepsOpen ? (
    <div id={stepListId} className={`ds-fc-history-steps${acp && status === 'stopped' ? ' opacity-70' : ''}`}>
      {polledBatchData.batches.length > 0 ? (
        <FastContextStepList
          key={childId}
          batchData={polledBatchData}
          active={false}
          mode="history"
          multipleTasks={multipleTasks}
          t={t}
        />
      ) : failed ? (
        <div className="flex flex-wrap items-center gap-x-2 text-[12px] text-ds-muted">
          <span>{t('fastContextStepsUnavailable', { defaultValue: 'Could not load retrieval steps.' })}</span>
          <button type="button" className="ds-fc-inline-action" onClick={reload}>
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

  // Header metadata: one unified strip across running, completed, collapsed, partial, no-match, and failure states.
  let visiblePrimaryMeta: ReactElement | null = null
  let statusHiddenText: string | undefined

  if (awaitingApproval) {
    visiblePrimaryMeta = (
      <span className="ds-fc-meta-badge ds-fc-meta-warn" data-testid="fast-context-status">
        <Lock size={12.5} aria-hidden="true" />
        {statusLabel}
      </span>
    )
  } else if (rejectedBeforeRetrieval || status === 'failed') {
    visiblePrimaryMeta = (
      <span className="ds-fc-meta-badge ds-fc-meta-danger" data-testid="fast-context-status">
        <CircleAlert size={13} aria-hidden="true" />
        {statusLabel}
      </span>
    )
  } else if (status === 'stopped') {
    visiblePrimaryMeta = (
      <span className="ds-fc-meta-badge" data-testid="fast-context-status">{statusLabel}</span>
    )
  } else if (wrapperDegraded || isNativeFallback) {
    visiblePrimaryMeta = (
      <span className="ds-fc-meta-badge ds-fc-meta-warn" data-testid="fast-context-status">
        <AlertTriangle size={13} aria-hidden="true" />
        {statusLabel}
      </span>
    )
  } else if (active) {
    if (returning || status === 'queued') {
      visiblePrimaryMeta = (
        <span className="ds-fc-meta-badge" data-testid="fast-context-status">{statusLabel}</span>
      )
    } else if (!cardOpen) {
      visiblePrimaryMeta = (
        <span className="ds-fc-meta-badge" data-testid="fast-context-status">
          {t('fastContextStatusSearching', { defaultValue: 'Searching' })}
        </span>
      )
    } else {
      statusHiddenText = statusLabel
    }
  } else if (hasEvidence) {
    if (!isPartial || cardOpen) statusHiddenText = statusLabel
    visiblePrimaryMeta = (
      <>
        <span data-testid="fast-context-file-count">
          {t('fastContextOpFiles', {
            count: fileCount,
            defaultValue: fileCount === 1 ? '{{count}} file' : '{{count}} files'
          })}
        </span>
        {isPartial && !cardOpen ? (
          <span className="ds-fc-meta-badge ds-fc-meta-warn ds-fc-meta-partial" data-testid="fast-context-status">{statusLabel}</span>
        ) : null}
      </>
    )
  } else if (isNoMatches) {
    statusHiddenText = statusLabel
    visiblePrimaryMeta = (
      <span data-testid="fast-context-no-matches-badge">
        {t('fastContextStatusNoMatches', { defaultValue: 'No matches' })}
      </span>
    )
  } else {
    statusHiddenText = statusLabel
  }

  return (
    <section
      ref={cardRef}
      className={`ds-fc-card${inGroup ? ' ds-fc-in-group' : ''}`}
      aria-label={['Fast Context', taskTitle, acp ? chipText : '', statusLabel].filter(Boolean).join(' · ')}
      data-testid="subagent-call-card"
      data-explore="true"
      data-acp={acp ? 'true' : undefined}
      data-open={cardOpen ? 'true' : 'false'}
      data-activity-label={activity ?? ''}
      data-conclusion-expanded={!active && isSettledDone && cardOpen && hasEvidence && stepsOpen && copyText ? 'true' : 'false'}
    >
      <div className="ds-fc-head" data-subagent-header>
        <button
          ref={triggerRef}
          type="button"
          className="ds-fc-head-trigger"
          aria-controls={bodyId}
          aria-expanded={cardOpen}
          aria-label={cardToggleLabel}
          aria-describedby={tipOpen && fullQueryTooltip && typeof document !== 'undefined' ? queryTipId : undefined}
          onClick={() => setCardOpenOverride(!cardOpen)}
          onFocus={tipHandlers.onTriggerFocus}
          onBlur={tipHandlers.onTriggerBlur}
          data-testid="fast-context-card-toggle"
        >
          {portrait ?? <Search size={14} className="ds-fc-head-icon" aria-hidden="true" />}
          <span className={taskTitle ? 'sr-only' : 'ds-fc-brand'}>Fast Context</span>
          {taskTitle ? (
            <span
              ref={queryRef}
              className="ds-fc-query"
              title={tipOpen ? undefined : fullQueryTooltip}
              data-subagent-name
              onPointerEnter={tipHandlers.onQueryPointerEnter}
              onPointerLeave={tipHandlers.onQueryPointerLeave}
            >
              {taskTitle}
            </span>
          ) : null}
          <span className="ds-fc-meta">
            {visiblePrimaryMeta}
            {visiblePrimaryMeta && elapsedDisplay ? (
              <span className="ds-fc-meta-sep" aria-hidden="true">·</span>
            ) : null}
            {elapsedDisplay ? (
              <span className="ds-fc-elapsed" data-subagent-trailing>{elapsedDisplay}</span>
            ) : null}
          </span>
          <ChevronRight size={14} className="ds-fc-head-chevron" aria-hidden="true" />
        </button>

        {active && !returning && !awaitingApproval && childId ? (
          <SubagentStopControl
            childId={childId}
            active
            variant="icon"
            stopLabel={t('fastContextStopAction', { defaultValue: 'Stop retrieval' })}
            stoppingLabel={t('fastContextStoppingAction', { defaultValue: 'Stopping retrieval' })}
            t={t}
          />
        ) : null}

        {statusHiddenText ? (
          <span className="sr-only" data-testid="fast-context-status">{statusHiddenText}</span>
        ) : null}
        <span hidden data-testid="subagent-route-metadata" data-agent-id="explore" data-model={model ?? ''} />
      </div>

      {tipOpen && fullQueryTooltip && typeof document !== 'undefined'
        ? createPortal(
          <div ref={tipRef} id={queryTipId} role="tooltip" className="ds-fc-query-tip" data-testid="fast-context-query-tooltip">
            {fullQueryTooltip}
          </div>,
          document.body
        )
        : null}

      <div id={bodyId} hidden={!cardOpen}>
        {cardOpen ? (
          <div className="ds-fc-body">
            {active ? (
              <>
                {acp && !awaitingApproval ? <AcpPhaseBar phase={acpPhase} t={t} /> : null}

                {awaitingApproval ? (
                  <div className="ds-fc-notice ds-fc-notice-warn" data-testid="fast-context-acp-awaiting">
                    {t('fastContextAcpAwaitingBody', {
                      agent: displayAgent,
                      defaultValue: '{{agent}} requested kun-tools / fast_context (read-only retrieval). Review it in the approval card below.'
                    })}
                  </div>
                ) : null}

                {!awaitingApproval && !showPendingTaskPills && prompts.length > 0 ? (
                  <div className="sr-only" data-testid="fast-context-intent">
                    {prompts.map((prompt) => (
                      <p key={prompt.index}>
                        {prompts.length > 1 ? `T${prompt.index + 1} ` : null}
                        {prompt.query}
                      </p>
                    ))}
                  </div>
                ) : null}

                {showPendingTaskPills && tasks ? (
                  <ul
                    className="ds-fc-pending-tasks"
                    data-testid="fast-context-pending-tasks"
                    aria-label={t('fastContextStepList', { defaultValue: 'Retrieval steps' })}
                  >
                    {tasks.map((task) => (
                      <li key={task.index} className="ds-fc-pending-pill">
                        <span className="ds-fc-pending-index">T{task.index + 1}</span>
                        <span className="min-w-0 break-words">{task.title || task.query}</span>
                      </li>
                    ))}
                  </ul>
                ) : null}

                {!awaitingApproval ? (
                  <div className="ds-fc-live-rail">
                    {activeBatchData.batches.length > 0 ? (
                      <FastContextStepList
                        key={childId ?? 'live-meta'}
                        batchData={activeBatchData}
                        active={!returning}
                        mode="live-batch"
                        elapsed={elapsedDisplay}
                        multipleTasks={multipleTasks}
                        t={t}
                      />
                    ) : failed && childId ? (
                      <div className="flex flex-wrap items-center gap-x-2 text-[12px] text-ds-muted">
                        <span>{t('fastContextStepsUnavailable', { defaultValue: 'Could not load retrieval steps.' })}</span>
                        <button type="button" className="ds-fc-inline-action" onClick={reload}>
                          {t('fastContextReloadSteps', { defaultValue: 'Reload steps' })}
                        </button>
                      </div>
                    ) : !showPendingTaskPills ? (
                      <p className="ds-fc-live-placeholder" role="status" data-testid="subagent-activity-line">
                        <span className="ds-fc-live-mark" aria-hidden="true">
                          <svg className="ds-fc-live-spinner" width="15" height="15" viewBox="0 0 16 16" fill="currentColor">
                            <circle cx="8" cy="3" r="2.3" />
                            <circle cx="12.33" cy="10.5" r="2.3" opacity="0.7" />
                            <circle cx="3.67" cy="10.5" r="2.3" opacity="0.45" />
                          </svg>
                        </span>
                        <span className="min-w-0 break-words">
                          {activity || (loading ? t('explorePeekLoading') : t('fastContextRetrievingPlaceholder', { defaultValue: 'Searching repository context…' }))}
                        </span>
                      </p>
                    ) : null}
                  </div>
                ) : null}

                {!awaitingApproval && (openProcessButton || acp) ? (
                  <footer className="ds-fc-controls" data-testid="fast-context-live-footer">
                    {acp ? (
                      <span className="ds-fc-live-via" data-testid="fast-context-acp-source">
                        {t('fastContextAcpViaMcp', { defaultValue: 'Via MCP · kun-tools' })}
                      </span>
                    ) : null}
                    {openProcessButton ? <span className="ms-auto flex items-center">{openProcessButton}</span> : null}
                  </footer>
                ) : null}
              </>
            ) : (
              <>
                {hasEvidence && !wrapperDegraded && !isNativeFallback ? (
                  <FastContextEvidenceDetail parsed={parsed} compact t={t} />
                ) : null}

                {!hasEvidence && isSettledDone && !canonicalEmpty && copyText ? (
                  <div className="ds-fc-summary-only">
                    <AssistantMarkdown
                      text={copyText}
                      streaming={false}
                      className="ds-markdown break-words text-[13px] leading-5 text-ds-ink"
                    />
                    {acp ? (
                      <button
                        type="button"
                        className="ds-fc-copy-btn"
                        onClick={copyConclusion}
                        aria-label={copyButtonLabel}
                        title={copyButtonLabel}
                        data-testid="fast-context-copy-conclusion"
                      >
                        {copyState === 'copied' ? <Check size={14} aria-hidden="true" /> : <Copy size={14} aria-hidden="true" />}
                      </button>
                    ) : null}
                  </div>
                ) : null}

                {isNoMatches && !canonicalEmpty ? (
                  <p className="ds-fc-info" data-testid="fast-context-empty">
                    {t('fastContextNoEvidence', { defaultValue: 'No file evidence was returned.' })}
                  </p>
                ) : null}

                {acp && status === 'stopped' ? (
                  <p className="ds-fc-info" data-testid="fast-context-acp-cancelled">
                    {acp.stoppedByUser
                      ? t('fastContextAcpStoppedByUser', { defaultValue: 'Stopped Kun retrieval; the agent will receive a cancelled result.' })
                      : t('fastContextAcpCancelledByAgent', { agent: displayAgent, defaultValue: '{{agent}} ended this call; Kun retrieval was stopped.' })}
                  </p>
                ) : null}

                {rejectedBeforeRetrieval ? (
                  <div className="ds-fc-notice ds-fc-notice-danger" data-testid="fast-context-acp-rejected">
                    <p className="min-w-0 break-words">
                      {visibleError ? <>{visibleError}{' '}</> : null}
                      {inlineErrorCode ? <><code className="ds-fc-path rounded bg-ds-card px-1 font-mono text-[11px]">{inlineErrorCode}</code>{' '}</> : null}
                      {t('fastContextAcpRetryByAgent', { agent: displayAgent, defaultValue: 'The error was returned to {{agent}}, which will decide whether to retry.' })}
                    </p>
                  </div>
                ) : (status === 'failed' || (status === 'stopped' && !acp)) ? (
                  <p className="ds-fc-info" data-testid="fast-context-failure-info">
                    {visibleError ? <>{visibleError}{' '}</> : null}
                    {inlineErrorCode ? <><code className="ds-fc-path rounded bg-ds-subtle px-1 font-mono text-[11px]">{inlineErrorCode}</code>{' '}</> : null}
                    {acp
                      ? t('fastContextAcpRetryByAgent', { agent: displayAgent, defaultValue: 'The error was returned to {{agent}}, which will decide whether to retry.' })
                      : t('fastContextRunAgain', { defaultValue: 'Start a new retrieval to try again.' })}
                  </p>
                ) : null}

                {nonFatalError ? (
                  <p className="ds-fc-info ds-fc-info-warn" data-testid="fast-context-output-error">
                    {nonFatalError}
                  </p>
                ) : null}

                {parsed.kind === 'structured' && parsed.quality === 'partial' && !wrapperDegraded && !isNativeFallback ? (
                  <FastContextCompactCoverage parsed={parsed} t={t} />
                ) : null}

                {wrapperDegraded ? (
                  <div className="ds-fc-notice ds-fc-notice-warn" data-testid="fast-context-acp-degraded">
                    {rawOutput
                      ? t('fastContextAcpDegraded', { defaultValue: 'The evidence pack was not synced to Kun, so only the text returned to the agent is shown. File and line references may be incomplete.' })
                      : t('fastContextAcpDegradedEmpty', { defaultValue: 'The evidence pack was not synced to Kun, and the agent did not return readable output.' })}
                  </div>
                ) : canonicalEmpty ? (
                  <p className="ds-fc-info" data-testid="fast-context-canonical-empty">
                    {t('fastContextCanonicalEmpty', { defaultValue: 'No structured evidence pack was recorded.' })}
                  </p>
                ) : isNativeFallback ? (
                  <div className="ds-fc-notice ds-fc-notice-warn" data-testid="fast-context-fallback">
                    <AlertTriangle size={14} className="mt-0.5 shrink-0" aria-hidden="true" />
                    <p className="min-w-0 break-words">
                      {t('fastContextFallbackNotice', { defaultValue: 'Output did not match the structured Fast Context schema. Showing the raw text returned below.' })}
                    </p>
                  </div>
                ) : null}

                {(wrapperDegraded || rejectedBeforeRetrieval || isNativeFallback) && rawOutput && rawOpen ? (
                  <pre id={rawOutputId} data-testid="fast-context-raw-output" className="ds-fc-code ds-fc-raw-pre">
                    {rawOutput}
                  </pre>
                ) : null}

                {detailsAvailable || showRawToggle || openProcessButton ? (
                  <footer className="ds-fc-controls" data-testid="fast-context-compact-footer">
                    {detailsAvailable ? (
                      <button
                        type="button"
                        className="ds-fc-details-toggle"
                        onClick={toggleSteps}
                        aria-controls={resultDetailsId}
                        aria-expanded={stepsOpen}
                        data-testid="fast-context-footer-toggle"
                      >
                        <span>{t('fastContextResultDetails', { defaultValue: 'Result details' })}</span>
                        <ChevronRight size={13} className="ds-fc-details-chevron" aria-hidden="true" />
                      </button>
                    ) : null}
                    {showRawToggle ? (
                      <button
                        type="button"
                        className="ds-fc-inline-action"
                        aria-controls={rawOutputId}
                        aria-expanded={rawOpen}
                        onClick={() => setRawOpenOverride(!rawOpen)}
                        data-testid="fast-context-raw-toggle"
                      >
                        {t('fastContextAcpRawOutput', { defaultValue: 'Raw output' })}
                      </button>
                    ) : null}
                    {openProcessButton ? (
                      <span className="ms-auto flex items-center">{openProcessButton}</span>
                    ) : null}
                  </footer>
                ) : null}

                <div id={resultDetailsId} hidden={!stepsOpen}>
                  {stepsOpen ? (
                    <div className="ds-fc-result-details" data-testid="fast-context-details-panel">
                      {hasEvidence && copyText ? (
                        <div className="ds-fc-conclusion">
                          <div className="min-w-0 flex-1">
                            <AssistantMarkdown
                              text={copyText}
                              streaming={false}
                              className="ds-markdown break-words text-[13px] leading-5 text-ds-ink"
                            />
                            {topSummary ? parsed.tasks.map((task) => task.conclusion && task.conclusion !== topSummary ? (
                              <p key={task.index} className="mt-1 text-[12.5px] leading-5 text-ds-muted [overflow-wrap:anywhere]">
                                {parsed.tasks.length > 1 ? <strong>{task.title}: </strong> : null}{task.conclusion}
                              </p>
                            ) : null) : null}
                          </div>
                          <button
                            type="button"
                            className="ds-fc-copy-btn"
                            onClick={copyConclusion}
                            aria-label={copyButtonLabel}
                            title={copyButtonLabel}
                            data-testid="fast-context-copy-conclusion"
                          >
                            {copyState === 'copied' ? <Check size={14} aria-hidden="true" /> : <Copy size={14} aria-hidden="true" />}
                          </button>
                        </div>
                      ) : null}

                      {stepHistory}

                      <div className="ds-fc-details-meta">
                        {rejectedBeforeRetrieval ? (
                          <span>{t('fastContextAcpWrapperErrorSource', { defaultValue: 'Source: wrapper error' })}</span>
                        ) : wrapperDegraded ? (
                          <span>{t('fastContextAcpWrapperRetained', { defaultValue: 'Wrapper retained · MCP output' })}</span>
                        ) : (
                          <>
                            <span className="ds-fc-details-meta-readonly">
                              <Lock size={12} aria-hidden="true" />
                              {t('fastContextReadOnly', { defaultValue: 'Read-only' })}
                            </span>
                            {count > 0 || stepCount === 0 ? <span>{t('subagentSteps', { count })}</span> : null}
                            {taskCount > 1 ? <span>{t('fastContextTaskCount', { count: taskCount, defaultValue: '{{count}} tasks' })}</span> : null}
                            {footerBytes && footerBytes > 0 ? <span className="tabular-nums">{formatBytes(footerBytes)}</span> : null}
                            {acp ? <span data-testid="fast-context-acp-source">{chipText}</span> : null}
                            {model ? <span className="max-w-full truncate font-mono" title={model}>{model}</span> : null}
                          </>
                        )}
                      </div>
                    </div>
                  ) : null}
                </div>
              </>
            )}
          </div>
        ) : null}
      </div>
    </section>
  )
}

function isFocusVisible(element: HTMLElement | null): boolean {
  if (!element) return false
  try {
    return element.matches(':focus-visible')
  } catch {
    return typeof document !== 'undefined' && document.activeElement === element
  }
}

function useQueryTooltip(fullQuery: string | undefined, visibleTitle: string) {
  const triggerRef = useRef<HTMLButtonElement>(null)
  const queryRef = useRef<HTMLSpanElement>(null)
  const tipRef = useRef<HTMLDivElement>(null)
  const timerRef = useRef<ReturnType<typeof globalThis.setTimeout> | undefined>(undefined)
  const [tipOpen, setTipOpen] = useState(false)

  const clearTimer = useCallback((): void => {
    if (timerRef.current !== undefined) {
      globalThis.clearTimeout(timerRef.current)
      timerRef.current = undefined
    }
  }, [])

  const close = useCallback((): void => {
    clearTimer()
    setTipOpen(false)
  }, [clearTimer])

  const shouldShow = useCallback((): boolean => {
    if (!fullQuery) return false
    if (fullQuery !== visibleTitle) return true
    const el = queryRef.current
    if (!el) return false
    if (el.clientWidth === 0 && el.scrollWidth === 0) return true
    return el.scrollWidth > el.clientWidth + 1
  }, [fullQuery, visibleTitle])

  const locate = useCallback((): void => {
    const anchor = queryRef.current ?? triggerRef.current
    const tip = tipRef.current
    if (!anchor || !tip || typeof window === 'undefined') return
    const rect = anchor.getBoundingClientRect()
    const tipWidth = tip.offsetWidth
    const tipHeight = tip.offsetHeight
    const viewportWidth = window.innerWidth || 800
    const mid = rect.left + Math.min(rect.width, 280) / 2
    const maxLeft = Math.max(TOOLTIP_MARGIN_PX, viewportWidth - tipWidth - TOOLTIP_MARGIN_PX)
    const left = Math.max(TOOLTIP_MARGIN_PX, Math.min(maxLeft, mid - tipWidth / 2))
    const aboveTop = rect.top - tipHeight - TOOLTIP_GAP_PX
    const below = aboveTop < TOOLTIP_MARGIN_PX
    const top = below ? rect.bottom + TOOLTIP_GAP_PX : aboveTop
    const maxPointer = Math.max(TOOLTIP_POINTER_INSET_PX, tipWidth - TOOLTIP_POINTER_INSET_PX)
    const pointer = Math.max(TOOLTIP_POINTER_INSET_PX, Math.min(maxPointer, mid - left))
    tip.style.left = `${left}px`
    tip.style.top = `${top}px`
    tip.style.setProperty('--ds-fc-tip-pointer', `${pointer}px`)
    tip.dataset.placement = below ? 'bottom' : 'top'
    tip.dataset.ready = 'true'
  }, [])

  useEffect(() => clearTimer, [clearTimer])

  useLayoutEffect(() => {
    if (!tipOpen) return
    locate()
  }, [tipOpen, locate, fullQuery])

  useEffect(() => {
    if (!tipOpen || typeof document === 'undefined' || typeof window === 'undefined') return
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') close()
    }
    document.addEventListener('keydown', onKeyDown)
    window.addEventListener('scroll', close, true)
    window.addEventListener('resize', locate)
    return () => {
      document.removeEventListener('keydown', onKeyDown)
      window.removeEventListener('scroll', close, true)
      window.removeEventListener('resize', locate)
    }
  }, [tipOpen, close, locate])

  const onQueryPointerEnter = useCallback((event: React.PointerEvent<HTMLSpanElement>): void => {
    if (event.pointerType === 'touch' || !shouldShow()) return
    clearTimer()
    timerRef.current = globalThis.setTimeout(() => {
      timerRef.current = undefined
      if (shouldShow()) setTipOpen(true)
    }, TOOLTIP_OPEN_DELAY_MS)
  }, [clearTimer, shouldShow])

  const onQueryPointerLeave = useCallback((): void => {
    clearTimer()
    if (!isFocusVisible(triggerRef.current)) setTipOpen(false)
  }, [clearTimer])

  const onTriggerFocus = useCallback((): void => {
    if (isFocusVisible(triggerRef.current) && shouldShow()) setTipOpen(true)
  }, [shouldShow])

  const onTriggerBlur = useCallback((): void => {
    close()
  }, [close])

  return {
    triggerRef,
    queryRef,
    tipRef,
    tipOpen,
    tipHandlers: {
      onQueryPointerEnter,
      onQueryPointerLeave,
      onTriggerFocus,
      onTriggerBlur
    }
  }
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
      className="flex flex-wrap items-center gap-x-2 gap-y-1 pb-1.5 text-[11.5px] text-ds-faint"
      aria-label={t('fastContextAcpPhaseLabel', { defaultValue: 'Retrieval stage' })}
      data-testid="fast-context-acp-phase"
      data-acp-phase={phase}
    >
      {steps.map((label, index) => {
        const state = index < activeIndex ? 'done' : index === activeIndex ? 'active' : 'pending'
        return (
          <li key={index} className="inline-flex items-center gap-2" aria-current={state === 'active' ? 'step' : undefined}>
            {index > 0 ? <span className="h-px w-4 bg-ds-border-muted" aria-hidden="true" /> : null}
            <span className={`inline-flex items-center gap-1.5 ${state === 'active' ? 'font-semibold text-accent' : state === 'done' ? 'text-ds-muted' : 'text-ds-faint'}`}>
              <span className={`h-[6px] w-[6px] rounded-full ${state === 'active' ? 'bg-accent ring-[3px] ring-accent-soft' : state === 'done' ? 'bg-ds-success' : 'bg-ds-border'}`} aria-hidden="true" />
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
