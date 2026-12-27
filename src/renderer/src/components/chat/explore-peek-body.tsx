import type { ReactElement } from 'react'
import { Check, CircleAlert, Loader2, MessageSquare, Wrench } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import { stripThinkTags, type ExplorePeekStep } from './explore-peek-summary'

const clock = new Intl.DateTimeFormat(undefined, {
  hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23'
})

function StepRow({ step }: { step: ExplorePeekStep }): ReactElement {
  const { t } = useTranslation('common')
  const timestamp = step.createdAt ? Date.parse(step.createdAt) : NaN
  const running = step.status === 'running'
  const failed = step.status === 'error'
  const Icon = running ? Loader2 : failed ? CircleAlert : step.status === 'success'
    ? Check : step.kind === 'assistant' ? MessageSquare : Wrench
  const description = running ? t('toolStateRunning') : failed ? t('toolStateFailed')
    : step.status === 'success' ? t('subagentStatusDone')
      : step.kind === 'assistant' ? t('explorePeekStepReply') : t('explorePeekStepTool')
  return (
    <li className="relative flex items-start gap-2.5 pb-3 text-[12.5px] leading-5 text-ds-ink last:pb-0 before:absolute before:bottom-0 before:left-[9px] before:top-5 before:border-l before:border-ds-border last:before:hidden">
      <span className={`flex h-5 w-5 shrink-0 items-center justify-center rounded-full ${running ? 'bg-accent/10 text-accent' : failed ? 'text-ds-danger' : 'bg-ds-card-muted text-ds-muted'}`}>
        <Icon size={13} aria-hidden="true" className={running ? 'motion-safe:animate-spin' : undefined} />
        <span className="sr-only">{description}</span>
      </span>
      <span className="min-w-0 flex-1 [overflow-wrap:anywhere]">{step.label}</span>
      {Number.isFinite(timestamp) && (
        <time dateTime={step.createdAt} className="shrink-0 text-[11.5px] tabular-nums text-ds-muted">
          {clock.format(timestamp)}
        </time>
      )}
    </li>
  )
}

export function ExplorePeekBody({ loading, error, summary, assistantPreview, steps }: {
  loading: boolean
  error: string | null
  summary?: string
  reasoningPreview?: string
  assistantPreview?: string
  steps: ExplorePeekStep[]
}): ReactElement {
  const { t } = useTranslation('common')
  const rows = steps.filter((step) => step.kind !== 'reasoning')
  const result = stripThinkTags(summary?.trim() || (!rows.length && assistantPreview) || '')
  return (
    <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-3.5 py-3 text-[12.5px] text-ds-muted" tabIndex={0}>
      {error && <p role="alert" className="break-words text-ds-danger">{error}</p>}
      {!error && !result && !rows.length && (
        <div role="status" className="flex items-center gap-2">
          {loading && <Loader2 size={14} className="motion-safe:animate-spin" aria-hidden="true" />}
          {loading ? t('subagentProgressLoading') : t('subagentProgressEmpty')}
        </div>
      )}
      {result && (
        <div className="whitespace-pre-wrap rounded-[10px] bg-ds-card-muted/50 px-2.5 py-2 text-[13px] leading-5 text-ds-ink [overflow-wrap:anywhere]" data-testid="explore-peek-summary">
          {result}
        </div>
      )}
      {rows.length > 0 && (
        <ol className={result || error ? 'mt-3' : undefined} data-testid="explore-peek-steps">
          {rows.map((step) => <StepRow key={step.id} step={step} />)}
        </ol>
      )}
    </div>
  )
}
