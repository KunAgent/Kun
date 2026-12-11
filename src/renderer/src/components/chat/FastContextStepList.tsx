import { useState, type ReactElement } from 'react'
import {
  AlertTriangle,
  CircleHelp,
  CircleX,
  Clock3,
  FileText,
  FolderSearch,
  List,
  Loader2,
  Search
} from 'lucide-react'
import type { TFunction } from 'i18next'
import type { FastContextStep } from '../../agent/fast-context-steps'
import {
  buildFastContextBatchesFromSteps,
  ellipsizeMiddle,
  formatBytes,
  formatStepDuration,
  type FastContextBatch,
  type FastContextBatchOp,
  type FastContextLiveBatchData
} from './fast-context-view-model'

const STEP_LIMIT = 12

const KIND_META = {
  grep: [Search, 'fastContextStepGrep', 'Grepping'],
  glob: [FolderSearch, 'fastContextStepGlob', 'Globbing'],
  read: [FileText, 'fastContextStepRead', 'Reading'],
  list: [List, 'fastContextStepListKind', 'Listing'],
  search: [Search, 'fastContextStepSearch', 'Searching']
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
  running: ['fastContextBatchRunning', 'Searching', 'text-accent'],
  done: ['fastContextBatchDone', 'Batch complete', 'text-ds-success'],
  failed: ['fastContextBatchFailed', 'With errors', 'text-ds-danger dark:text-red-300']
} as const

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
  const [showAllSteps, setShowAllSteps] = useState(false)
  const [showAllRounds, setShowAllRounds] = useState(false)
  const resolved = batchData ?? buildFastContextBatchesFromSteps(steps ?? [], active)
  if (resolved.batches.length === 0) return null

  const totalRounds = resolved.batches.length
  const elapsedLabel = resolved.metrics.elapsedMs !== undefined
    ? formatStepDuration(resolved.metrics.elapsedMs)
    : (elapsed || undefined)
  const bytesLabel = resolved.metrics.bytesScanned !== undefined && resolved.metrics.bytesScanned > 0
    ? formatBytes(resolved.metrics.bytesScanned)
    : undefined

  if (mode === 'live-batch') {
    const currentBatch = resolved.batches[totalRounds - 1]!
    const batchesToRender = showAllRounds ? resolved.batches : [currentBatch]
    return (
      <div className="flex flex-col gap-1.5" data-testid="fast-context-steps">
        {batchesToRender.map((batch, index) => {
          const isLatest = index === batchesToRender.length - 1
          return (
            <div
              key={showAllRounds ? `round-${batch.round}` : `swap-${batch.round}`}
              className={`${!showAllRounds ? 'ds-fc-batch-swap ' : ''}overflow-hidden rounded-lg border border-ds-border-muted bg-ds-subtle`}
              data-testid={isLatest ? 'fast-context-live-batch' : undefined}
              data-round={batch.round}
            >
              <BatchHeader
                batch={batch}
                totalRounds={totalRounds}
                elapsedLabel={isLatest ? elapsedLabel : undefined}
                bytesLabel={isLatest ? bytesLabel : undefined}
                showAllRounds={showAllRounds}
                onToggleRounds={isLatest && totalRounds > 1 ? () => setShowAllRounds((v) => !v) : undefined}
                t={t}
              />
              <ol
                className="min-w-0"
                aria-label={t('fastContextStepList', { defaultValue: 'Retrieval steps' })}
              >
                {batch.ops.map((op) => (
                  <BatchOpRow key={op.id} op={op} multipleTasks={multipleTasks} t={t} />
                ))}
              </ol>
            </div>
          )
        })}
      </div>
    )
  }

  const flat = resolved.batches.flatMap((batch) => batch.ops.map((op) => ({ round: batch.round, op })))
  const hidden = Math.max(0, flat.length - STEP_LIMIT)
  const visible = showAllSteps ? flat : flat.slice(0, STEP_LIMIT)
  const grouped: Array<{ round: number; ops: FastContextBatchOp[] }> = []
  for (const entry of visible) {
    const tail = grouped[grouped.length - 1]
    if (tail && tail.round === entry.round) {
      tail.ops.push(entry.op)
    } else {
      grouped.push({ round: entry.round, ops: [entry.op] })
    }
  }

  return (
    <div className="flex flex-col items-start gap-1.5" data-testid="fast-context-steps">
      {totalRounds > 1 || bytesLabel ? (
        <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[11px] tabular-nums text-ds-faint">
          {totalRounds > 1 ? (
            <span>{t('fastContextRoundTotal', { count: totalRounds, defaultValue: '{{count}} rounds' })}</span>
          ) : null}
          {bytesLabel ? (
            <span data-testid="fast-context-bytes-scanned">
              {t('fastContextBytesScanned', { size: bytesLabel, defaultValue: 'Scanned {{size}}' })}
            </span>
          ) : null}
        </div>
      ) : null}
      <div className="w-full overflow-hidden rounded-lg border border-ds-border-muted bg-ds-subtle">
        {grouped.map((group) => (
          <div key={group.round} className="border-t border-ds-border-muted first:border-t-0">
            {totalRounds > 1 ? (
              <div className="border-b border-ds-border-muted bg-ds-card px-2.5 py-1 text-[11px] font-medium text-ds-faint">
                {t('fastContextBatchRound', { round: group.round, defaultValue: 'Round {{round}}' })}
              </div>
            ) : null}
            <ol
              className="min-w-0"
              aria-label={t('fastContextStepList', { defaultValue: 'Retrieval steps' })}
            >
              {group.ops.map((op) => (
                <BatchOpRow key={op.id} op={op} multipleTasks={multipleTasks} t={t} />
              ))}
            </ol>
          </div>
        ))}
      </div>
      {hidden > 0 ? (
        <button
          type="button"
          aria-expanded={showAllSteps}
          onClick={() => setShowAllSteps((v) => !v)}
          className="min-h-8 w-fit rounded-lg px-2 text-[12px] font-medium text-ds-muted hover:bg-ds-hover hover:text-ds-ink focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent"
        >
          {showAllSteps
            ? t('fastContextFewerSteps', { defaultValue: 'Show fewer steps' })
            : t('fastContextMoreSteps', { count: hidden, defaultValue: '{{count}} more steps' })}
        </button>
      ) : null}
    </div>
  )
}

function BatchHeader({
  batch,
  totalRounds,
  elapsedLabel,
  bytesLabel,
  showAllRounds,
  onToggleRounds,
  t
}: {
  batch: FastContextBatch
  totalRounds: number
  elapsedLabel?: string
  bytesLabel?: string
  showAllRounds: boolean
  onToggleRounds?: () => void
  t: TFunction<'common'>
}): ReactElement {
  const [stateKey, stateDefault, stateTone] = BATCH_STATE_META[batch.state]
  return (
    <div
      className="ds-fc-batch-head border-b border-ds-border-muted bg-ds-card px-2.5 py-1.5 text-[11.5px] text-ds-muted"
      data-testid="fast-context-batch-header"
    >
      <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-0.5">
        <span className="font-semibold text-ds-ink">
          {t('fastContextBatchRound', { round: batch.round, defaultValue: 'Round {{round}}' })}
          {!showAllRounds && totalRounds > 1 ? (
            <span className="font-normal text-ds-faint">/{totalRounds}</span>
          ) : null}
        </span>
        <span className="tabular-nums text-ds-faint">
          {t('fastContextBatchOpCount', { count: batch.ops.length, defaultValue: '{{count}} ops' })}
        </span>
        <span className={`font-medium ${stateTone}`}>
          {t(stateKey, { defaultValue: stateDefault })}
        </span>
      </div>
      <div className="ml-auto flex shrink-0 items-center gap-2 tabular-nums text-[11px] text-ds-faint">
        {bytesLabel ? <span data-testid="fast-context-bytes-scanned">{bytesLabel}</span> : null}
        {elapsedLabel ? <span>{elapsedLabel}</span> : null}
        {onToggleRounds ? (
          <button
            type="button"
            onClick={onToggleRounds}
            className="rounded px-1.5 py-0.5 text-[11px] font-medium text-ds-muted hover:bg-ds-hover hover:text-ds-ink focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent"
            data-testid="fast-context-rounds-toggle"
          >
            {showAllRounds
              ? t('fastContextBatchShowLatest', { defaultValue: 'Latest round' })
              : t('fastContextBatchShowAll', { count: totalRounds, defaultValue: 'All {{count}} rounds' })}
          </button>
        ) : null}
      </div>
    </div>
  )
}

function BatchOpRow({
  op,
  multipleTasks,
  t
}: {
  op: FastContextBatchOp
  multipleTasks: boolean
  t: TFunction<'common'>
}): ReactElement {
  const [KindIcon, verbKey, verbDefault] = KIND_META[op.kind]
  const [statusKey, statusDefault] = STATUS_LABELS[op.status]
  const statusText = t(statusKey, { defaultValue: statusDefault })
  const rowTone = op.status === 'failed'
    ? 'bg-ds-danger-soft'
    : op.status === 'running'
      ? 'bg-accent-soft'
      : op.status === 'cancelled' || op.status === 'pending'
        ? 'opacity-75'
        : ''
  const resultCount = op.status === 'done' && op.matchCount !== undefined
    ? op.kind === 'grep' || op.kind === 'search'
      ? t('fastContextOpHits', { count: op.matchCount, defaultValue: '{{count}} hits' })
      : op.kind === 'glob' || op.kind === 'list'
        ? t('fastContextOpFiles', { count: op.matchCount, defaultValue: '{{count}} files' })
        : undefined
    : undefined

  const inLabel = t('fastContextStepIn', { defaultValue: 'in' })
  return (
    <li
      data-step-status={op.status}
      className={`ds-fc-op-row border-t border-ds-border-muted px-2.5 py-1.5 text-[12.5px] leading-[18px] first:border-t-0 ${rowTone}`}
    >
      <span className="ds-fc-op-main">
        <KindIcon
          size={13.5}
          aria-hidden="true"
          className={`shrink-0 ${op.status === 'failed' ? 'text-ds-danger dark:text-red-400' : op.status === 'running' ? 'text-accent' : 'text-ds-muted'}`}
        />
        <span className="shrink-0 font-semibold text-ds-ink">
          {t(verbKey, { defaultValue: verbDefault })}
        </span>
        <code
          className="ds-fc-path min-w-0 truncate font-mono text-[12px] text-ds-ink"
          title={op.fullTarget ?? op.target}
        >
          {ellipsizeMiddle(op.target, 64)}
        </code>
        {op.scope ? (
          <span
            className="ds-fc-scope min-w-0 truncate text-[11.5px] text-ds-muted"
            title={op.scope}
          >
            <span aria-hidden="true" className={inLabel.endsWith('：') ? 'text-ds-faint' : 'mr-1 text-ds-faint'}>{inLabel}</span>
            <span className="sr-only">{t('fastContextStepPath', { defaultValue: 'Path:' })} </span>
            <span className="ds-fc-path">{ellipsizeMiddle(op.scope, 36)}</span>
          </span>
        ) : null}
        {op.include ? (
          <code
            className="ds-fc-scope ds-fc-path shrink-0 rounded bg-ds-card px-1 font-mono text-[10.5px] text-ds-muted"
            title={op.include}
          >
            {ellipsizeMiddle(op.include, 24)}
          </code>
        ) : null}
        {multipleTasks && op.taskIndexes.length > 0 ? (
          <span
            className="shrink-0 rounded bg-ds-card px-1 font-mono text-[10.5px] text-ds-muted"
            title={t('fastContextStepTasks', {
              tasks: op.taskIndexes.map((index) => index + 1).join(', '),
              defaultValue: 'Tasks {{tasks}}'
            })}
          >
            {op.taskIndexes.map((index) => `T${index + 1}`).join(' · ')}
          </span>
        ) : null}
      </span>
      <span className="ds-fc-op-meta text-[11px] tabular-nums text-ds-muted">
        {resultCount ? <span className="whitespace-nowrap">{resultCount}</span> : null}
        {op.status === 'done' && op.kind === 'read' && op.lines ? (
          <span className="ds-fc-path whitespace-nowrap font-mono">
            L{op.lines[0]}-{op.lines[1]}
          </span>
        ) : null}
        {op.status === 'done' && op.truncated ? (
          <span className="whitespace-nowrap rounded bg-amber-500/10 px-1 text-[10px] font-medium text-amber-800 dark:bg-amber-500/15 dark:text-amber-300">
            {t('fastContextOpTruncated', { defaultValue: 'truncated' })}
          </span>
        ) : null}
        {op.status === 'done' && op.evidenceId ? (
          <span className="ds-fc-path whitespace-nowrap rounded bg-ds-card px-1 font-mono text-[10.5px] text-ds-faint">
            {op.evidenceId}
          </span>
        ) : null}
        {op.status === 'done' && op.durationMs !== undefined ? (
          <span
            className="whitespace-nowrap text-ds-faint"
            title={t('fastContextStepDuration', { defaultValue: 'Approximate step duration' })}
          >
            {formatStepDuration(op.durationMs)}
          </span>
        ) : null}
        {op.errorCode ? (
          <code
            className="ds-fc-path max-w-[14rem] truncate rounded bg-ds-card px-1 font-mono text-[10.5px] text-ds-danger dark:text-red-300"
            title={op.errorCode}
          >
            {op.errorCode}
          </code>
        ) : null}
        <OpStatusGlyph status={op.status} label={statusText} />
      </span>
    </li>
  )
}

function OpStatusGlyph({
  status,
  label
}: {
  status: FastContextBatchOp['status']
  label: string
}): ReactElement {
  return (
    <span className="inline-flex shrink-0 items-center" title={label}>
      {status === 'running' ? (
        <Loader2 size={13.5} className="text-accent motion-safe:animate-spin" aria-hidden="true" />
      ) : status === 'pending' ? (
        <Clock3 size={13.5} className="text-ds-muted" aria-hidden="true" />
      ) : status === 'failed' ? (
        <AlertTriangle size={13.5} className="text-ds-danger dark:text-red-400" aria-hidden="true" />
      ) : status === 'cancelled' ? (
        <CircleX size={13.5} className="text-ds-muted" aria-hidden="true" />
      ) : status === 'unknown' ? (
        <CircleHelp size={13.5} className="text-ds-muted" aria-hidden="true" />
      ) : null}
      <span className="sr-only">{label}</span>
    </span>
  )
}
