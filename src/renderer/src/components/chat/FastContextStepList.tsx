import { useState, type ReactElement } from 'react'
import { AlertTriangle, CircleHelp, CircleX, Clock3 } from 'lucide-react'
import type { TFunction } from 'i18next'
import type { FastContextStep } from '../../agent/fast-context-steps'
import {
  buildFastContextBatchesFromSteps,
  ellipsizeMiddle,
  formatBytes,
  formatStepDuration,
  type FastContextBatchOp,
  type FastContextLiveBatchData
} from './fast-context-view-model'
import './fast-context-steps.css'

const HISTORY_LIMIT = 12
const LIVE_LIMIT = 3

const KIND_META = {
  grep: ['fastContextStepGrep', 'Grepping'],
  glob: ['fastContextStepGlob', 'Globbing'],
  read: ['fastContextStepRead', 'Reading'],
  list: ['fastContextStepListKind', 'Listing'],
  search: ['fastContextStepSearch', 'Searching']
} as const

const STATUS_LABELS = {
  pending: ['subagentStatusQueued', 'Queued'],
  running: ['subagentStatusRunning', 'Running'],
  done: ['subagentStatusDone', 'Done'],
  failed: ['subagentStatusFailed', 'Failed'],
  cancelled: ['fastContextStepCancelled', 'Cancelled'],
  unknown: ['fastContextStepUnknown', 'Outcome not recorded']
} as const

const BATCH_STATE_META = {
  running: ['fastContextBatchRunning', 'Searching'],
  done: ['fastContextBatchDone', 'Batch complete'],
  failed: ['fastContextBatchFailed', 'With errors']
} as const

// Reserve slots for running operations, then fill from the end without reordering the timeline.
function recentOps(ops: FastContextBatchOp[]): FastContextBatchOp[] {
  if (ops.length <= LIVE_LIMIT) return ops
  const running = ops.filter((op) => op.status === 'running')
  if (running.length >= LIVE_LIMIT) return running.slice(-LIVE_LIMIT)
  let skip = ops.length - LIVE_LIMIT
  return ops.filter((op) => op.status === 'running' || skip-- <= 0)
}

export function FastContextStepList({
  steps,
  batchData,
  active,
  mode = 'history',
  elapsed,
  multipleTasks,
  t
}: {
  steps?: readonly FastContextStep[]
  batchData?: FastContextLiveBatchData
  active: boolean
  mode?: 'live-batch' | 'history'
  elapsed?: string
  multipleTasks: boolean
  t: TFunction<'common'>
}): ReactElement | null {
  const [expandedRound, setExpandedRound] = useState<number>()
  const [showHistory, setShowHistory] = useState(false)
  const [showAllRounds, setShowAllRounds] = useState(false)
  const { batches, metrics } = batchData ?? buildFastContextBatchesFromSteps(steps ?? [], active)
  const latest = batches[batches.length - 1]
  if (!latest) return null

  const live = mode === 'live-batch'
  const expanded = live ? expandedRound === latest.round : showHistory
  const total = live ? latest.ops.length : batches.reduce((sum, batch) => sum + batch.ops.length, 0)
  const hidden = total - (live ? LIVE_LIMIT : HISTORY_LIMIT)
  const elapsedLabel = metrics.elapsedMs !== undefined ? formatStepDuration(metrics.elapsedMs) : elapsed
  const bytesLabel = metrics.bytesScanned && metrics.bytesScanned > 0 ? formatBytes(metrics.bytesScanned) : undefined
  const visibleBatches = live && !showAllRounds ? [latest] : batches
  const showRoundLabels = live ? showAllRounds : batches.length > 1
  let remaining = HISTORY_LIMIT

  return (
    <div className="ds-fc-steps" data-testid="fast-context-steps">
      {!live && (batches.length > 1 || bytesLabel) ? (
        <div className="ds-fc-steps-summary text-ds-faint">
          {batches.length > 1 ? (
            <span>{t('fastContextRoundTotal', { count: batches.length, defaultValue: '{{count}} rounds' })}</span>
          ) : null}
          {bytesLabel ? (
            <span data-testid="fast-context-bytes-scanned">
              {t('fastContextBytesScanned', { size: bytesLabel, defaultValue: 'Scanned {{size}}' })}
            </span>
          ) : null}
        </div>
      ) : null}
      {visibleBatches.map((batch) => {
        const current = live && batch === latest
        let ops = batch.ops
        if (live && !showAllRounds && !expanded) ops = recentOps(ops)
        if (!live && !expanded) {
          ops = ops.slice(0, remaining)
          remaining -= ops.length
          if (!ops.length) return null
        }
        const [stateKey, stateDefault] = BATCH_STATE_META[batch.state]
        return (
          <div key={batch.round} data-testid={current ? 'fast-context-live-batch' : undefined} data-round={batch.round}>
            <div
              className={showRoundLabels ? 'ds-fc-steps-summary text-ds-faint' : 'sr-only'}
              data-testid={live ? 'fast-context-batch-header' : undefined}
            >
              <span>{t('fastContextBatchRound', { round: batch.round, defaultValue: 'Round {{round}}' })}</span>
              {live ? (
                <>
                  <span>{t('fastContextBatchOpCount', { count: batch.ops.length, defaultValue: '{{count}} ops' })}</span>
                  <span>{t(stateKey, { defaultValue: stateDefault })}</span>
                  {current && bytesLabel ? <span data-testid="fast-context-bytes-scanned">{bytesLabel}</span> : null}
                  {current && elapsedLabel ? <span className="sr-only">{elapsedLabel}</span> : null}
                </>
              ) : null}
            </div>
            <ol aria-label={t('fastContextStepList', { defaultValue: 'Retrieval steps' })}>
              {ops.map((op) => <BatchOpRow key={op.id} op={op} multipleTasks={multipleTasks} t={t} />)}
            </ol>
          </div>
        )
      })}
      <div className="ds-fc-steps-controls">
        {hidden > 0 && !(live && showAllRounds) ? (
          <button
            type="button"
            aria-expanded={expanded}
            onClick={() => live ? setExpandedRound(expanded ? undefined : latest.round) : setShowHistory(!expanded)}
          >
            {expanded
              ? t('fastContextFewerSteps', { defaultValue: 'Show fewer steps' })
              : t('fastContextMoreSteps', { count: hidden, defaultValue: '{{count}} more steps' })}
          </button>
        ) : null}
        {live && batches.length > 1 ? (
          <button
            type="button"
            aria-expanded={showAllRounds}
            onClick={() => setShowAllRounds((value) => !value)}
            data-testid="fast-context-rounds-toggle"
          >
            {showAllRounds
              ? t('fastContextBatchShowLatest', { defaultValue: 'Latest round' })
              : t('fastContextBatchShowAll', { count: batches.length, defaultValue: 'All {{count}} rounds' })}
          </button>
        ) : null}
      </div>
    </div>
  )
}

function BatchOpRow({ op, multipleTasks, t }: {
  op: FastContextBatchOp
  multipleTasks: boolean
  t: TFunction<'common'>
}): ReactElement {
  const [verbKey, verbDefault] = KIND_META[op.kind]
  const [statusKey, statusDefault] = STATUS_LABELS[op.status]
  const statusText = t(statusKey, { defaultValue: statusDefault })
  const tone = op.status === 'failed' ? 'text-ds-danger dark:text-red-300'
    : op.status === 'running' ? 'text-ds-ink' : 'text-ds-muted'
  const linesLabel = op.lines
    ? (op.lines[0] === op.lines[1] ? `L${op.lines[0]}` : `L${op.lines[0]}–${op.lines[1]}`)
    : undefined
  const resultCount = op.status === 'done' && op.matchCount !== undefined
    ? op.kind === 'grep' || op.kind === 'search'
      ? t('fastContextOpHits', { count: op.matchCount, defaultValue: '{{count}} hits' })
      : op.kind === 'glob' || op.kind === 'list'
        ? t('fastContextOpFiles', { count: op.matchCount, defaultValue: '{{count}} files' })
        : undefined
    : undefined
  const details = [
    op.scope && `${t('fastContextStepPath', { defaultValue: 'Path:' })} ${op.scope}`,
    op.include,
    multipleTasks && op.taskIndexes.length ? t('fastContextStepTasks', {
      tasks: op.taskIndexes.map((index) => index + 1).join(', '), defaultValue: 'Tasks {{tasks}}'
    }) : undefined,
    resultCount,
    op.lines && `L${op.lines[0]}-${op.lines[1]}`,
    op.evidenceId
  ].filter(Boolean).join(' · ')

  return (
    <li data-step-status={op.status} className={`ds-fc-step ${tone}`} title={details || undefined}>
      <OpStatusGlyph status={op.status} label={statusText} />
      <span className="ds-fc-step-verb">{t(verbKey, { defaultValue: verbDefault })}</span>
      <code className="ds-fc-step-target ds-fc-path font-mono" title={op.fullTarget ?? op.target}>
        {ellipsizeMiddle(op.target, 64)}
      </code>
      {linesLabel ? <span className="ds-fc-step-lines ds-fc-path font-mono">{linesLabel}</span> : null}
      {details ? <span className="sr-only">{details}</span> : null}
      {op.truncated ? (
        <span className="ds-fc-step-info text-amber-800 dark:text-amber-300">
          {t('fastContextOpTruncated', { defaultValue: 'truncated' })}
        </span>
      ) : null}
      {op.errorCode ? (
        <code className="ds-fc-step-info ds-fc-path text-ds-danger dark:text-red-300" title={op.errorCode}>
          {op.errorCode}
        </code>
      ) : null}
      {op.durationMs !== undefined ? (
        <span className="ds-fc-step-time truncate" title={t('fastContextStepDuration', { defaultValue: 'Approximate step duration' })}>
          {formatStepDuration(op.durationMs)}
        </span>
      ) : null}
    </li>
  )
}

function OpStatusGlyph({ status, label }: { status: FastContextBatchOp['status']; label: string }): ReactElement {
  return (
    <span className="ds-fc-step-mark" title={label}>
      {status === 'running' ? (
        <svg className="ds-fc-step-spinner" width="15" height="15" viewBox="0 0 16 16" fill="currentColor" aria-hidden="true">
          <circle cx="8" cy="3" r="2.3" />
          <circle cx="12.33" cy="10.5" r="2.3" opacity="0.7" />
          <circle cx="3.67" cy="10.5" r="2.3" opacity="0.45" />
        </svg>
      ) : status === 'pending' ? (
        <Clock3 size={13} aria-hidden="true" />
      ) : status === 'failed' ? (
        <AlertTriangle size={13} aria-hidden="true" />
      ) : status === 'cancelled' ? (
        <CircleX size={13} aria-hidden="true" />
      ) : status === 'unknown' ? (
        <CircleHelp size={13} aria-hidden="true" />
      ) : <span className="ds-fc-step-dot" aria-hidden="true" />}
      <span className="sr-only">{label}</span>
    </span>
  )
}
