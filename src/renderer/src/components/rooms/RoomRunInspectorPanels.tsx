import type { ReactElement } from 'react'
import { useTranslation } from 'react-i18next'
import type { RoomRunDetail, RoomRunRecord } from '@shared/rooms-api'
import { formatDuration } from '../chat/message-timeline-tools'
import { RoomMemoryReceipt } from './RoomMemoryReceipt'
import { RoomMessageBody } from './RoomMessageBody'

type RunUsage = NonNullable<RoomRunRecord['usage']>

export function formatCompactTokens(count: number): string {
  if (!Number.isFinite(count) || count < 0) return '0'
  if (count >= 1_000_000) return `${(count / 1_000_000).toFixed(1)}M`
  if (count >= 1_000) return `${(count / 1_000).toFixed(1)}k`
  return String(Math.round(count))
}

export function runCacheHitPercent(usage?: RunUsage): number | null {
  if (!usage) return null
  const rate = usage.cacheHitRate ?? usage.lastRequestCacheHitRate ?? usage.totalInputTokenHitRate
  if (typeof rate !== 'number' || !Number.isFinite(rate)) return null
  return Math.round(rate * 100)
}

export function RoomRunContextPanel({ detail }: { detail: RoomRunDetail }): ReactElement {
  const { t } = useTranslation('common')
  const { run } = detail
  const prompt = detail.context?.prompt ?? run.input
  const hasReceipt = Boolean(detail.context?.memoryReceipt)
  const hasDetails = Boolean(detail.workspaceRoot || prompt || hasReceipt || run.model || run.attempt > 1)

  return (
    <div className="rooms-run-panel">
      {hasReceipt ? <RoomMemoryReceipt context={detail.context} agentId={run.participantAgentId} /> : null}
      <dl className="rooms-run-kv">
        <div>
          <dt>{t('roomsRunDetails')}</dt>
          <dd>{t(`roomsRunPhase_${run.phase}`, { defaultValue: run.phase })}</dd>
        </div>
        {run.model ? (
          <div>
            <dt>{t('agentsTab_models')}</dt>
            <dd><code>{run.model}</code></dd>
          </div>
        ) : null}
        {detail.workspaceRoot ? (
          <div>
            <dt>{t('roomsRunWorkspace')}</dt>
            <dd><code title={detail.workspaceRoot}>{detail.workspaceRoot}</code></dd>
          </div>
        ) : null}
        {run.attempt > 1 ? (
          <div>
            <dt>{t('roomsRunDetails')}</dt>
            <dd>{t('roomsRunAttempt', { count: run.attempt })}</dd>
          </div>
        ) : null}
      </dl>
      {prompt ? (
        <section className="rooms-run-context-block" aria-label={t('roomsRunInput')}>
          <h4>{t('roomsRunInput')}</h4>
          <div className="rooms-run-context-body">
            <RoomMessageBody body={prompt} attachmentIds={run.attachmentIds} />
          </div>
        </section>
      ) : null}
      {!hasDetails ? <p className="rooms-run-note">{t('roomsRunContextEmpty')}</p> : null}
    </div>
  )
}

export function RoomRunUsagePanel({ run }: { run: RoomRunRecord }): ReactElement {
  const { t } = useTranslation('common')
  const usage = run.usage
  const cacheHit = runCacheHitPercent(usage)

  if (!usage) {
    return (
      <div className="rooms-run-panel">
        <p className="rooms-run-note">{t('roomsRunUsage')} · {t('roomsRunUsageUnavailable')}</p>
        {run.elapsedMs !== undefined || run.model ? (
          <dl className="rooms-run-kv">
            {run.model ? (
              <div>
                <dt>{t('agentsTab_models')}</dt>
                <dd><code>{run.model}</code></dd>
              </div>
            ) : null}
            {run.elapsedMs !== undefined ? (
              <div>
                <dt>{t('roomsRunElapsed')}</dt>
                <dd>{formatDuration(run.elapsedMs)}</dd>
              </div>
            ) : null}
          </dl>
        ) : null}
      </div>
    )
  }

  return (
    <div className="rooms-run-panel">
      <dl className="rooms-run-usage-grid">
        <div>
          <dt>{t('roomsRunUsageInput')}</dt>
          <dd>{formatCompactTokens(usage.promptTokens)}</dd>
        </div>
        <div>
          <dt>{t('roomsRunUsageOutput')}</dt>
          <dd>{formatCompactTokens(usage.completionTokens)}</dd>
        </div>
        {usage.reasoningTokens ? (
          <div>
            <dt>{t('roomsRunUsageReasoning')}</dt>
            <dd>{formatCompactTokens(usage.reasoningTokens)}</dd>
          </div>
        ) : null}
        <div>
          <dt>{t('roomsRunUsageTotal')}</dt>
          <dd>{formatCompactTokens(usage.totalTokens)}</dd>
        </div>
        {cacheHit !== null ? (
          <div className="is-accent">
            <dt>{t('roomsRunUsageCacheHit')}</dt>
            <dd>{cacheHit}%</dd>
          </div>
        ) : null}
        {run.elapsedMs !== undefined ? (
          <div>
            <dt>{t('roomsRunElapsed')}</dt>
            <dd>{formatDuration(run.elapsedMs)}</dd>
          </div>
        ) : null}
      </dl>
      {run.usageStatus === 'partial' ? (
        <p className="rooms-run-note">{t('roomsRunUsagePartial')}</p>
      ) : null}
      {run.model || run.providerId ? (
        <dl className="rooms-run-kv">
          {run.model ? (
            <div>
              <dt>{t('agentsTab_models')}</dt>
              <dd><code>{run.model}</code></dd>
            </div>
          ) : null}
        </dl>
      ) : null}
    </div>
  )
}

export function RoomRunFooterMetrics({
  run,
  stepCount
}: {
  run: RoomRunRecord
  stepCount: number
}): ReactElement | null {
  const { t } = useTranslation('common')
  const parts: string[] = []
  if (stepCount > 0) parts.push(t('directTurnStepsCount', { count: stepCount }))
  if (run.elapsedMs !== undefined) parts.push(formatDuration(run.elapsedMs))
  if (run.usage) {
    parts.push(`${t('roomsRunUsageInput')} ${formatCompactTokens(run.usage.promptTokens)} · ${t('roomsRunUsageOutput')} ${formatCompactTokens(run.usage.completionTokens)}`)
    const hit = runCacheHitPercent(run.usage)
    if (hit !== null) parts.push(`${t('roomsRunUsageCacheHit')} ${hit}%`)
  }
  if (!parts.length) return null
  return (
    <div className="rooms-run-footer-metrics">
      {parts.map((part, index) => (
        <span key={index}>{part}</span>
      ))}
    </div>
  )
}
