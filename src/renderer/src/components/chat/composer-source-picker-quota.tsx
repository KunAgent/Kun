import { useEffect, useRef, useState } from 'react'
import { AlertTriangle, Check, ChevronRight, Clock3, RefreshCw } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import { ComposerModelSourceIcon } from './ComposerModelSourceIcon'
import { formatSourceQuota, useSourceQuota } from './composer-source-quota'
import { sourceQuotaTarget } from './composer-source-quota-target'
import type { ComposerSource, SourceQuotaState } from './composer-source-types'
import { sourceChange } from './composer-source-picker-logic'

type Quota = ReturnType<typeof formatSourceQuota>

export function SourceMark({ source }: { source: ComposerSource }) {
  return <ComposerModelSourceIcon providerId={source.groupId} presetId={source.presetId} agentId={source.harnessId} size={19} className="ds-src-mark" />
}

function stamp(iso: string, language: string) {
  const time = new Date(iso)
  if (!Number.isFinite(time.getTime())) return ''
  return time.toLocaleString(language, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' })
}

export function QuotaLabel({ quota, state }: { quota: Quota; state: SourceQuotaState }) {
  return <span className="ds-src-figure" data-tone={quota.tone}>
    {state.refreshing || state.loading ? <RefreshCw size={12} className="ds-src-spin" /> : state.stale ? <Clock3 size={13} />
      : state.failed || quota.tone === 'danger' || quota.tone === 'low' ? <AlertTriangle size={13} /> : null}
    <span title={quota.text}>{quota.text}</span>
  </span>
}

export function QuotaRefresh({ state, current, zh }: { state: SourceQuotaState; current: boolean; zh: boolean }) {
  const [done, setDone] = useState(false)
  const pending = useRef(false)
  useEffect(() => {
    if (state.refreshing) { pending.current = true; setDone(false); return }
    if (!pending.current) return
    pending.current = false
    if (!state.failed && !state.stale && state.entry?.status === 'available') setDone(true)
  }, [state.refreshing, state.failed, state.stale, state.entry?.status])
  useEffect(() => {
    if (!done) return
    const timer = window.setTimeout(() => setDone(false), 2000)
    return () => window.clearTimeout(timer)
  }, [done])
  if (!state.refresh) return null
  const busy = state.loading || state.refreshing
  const retry = state.stale || state.failed
  const label = busy ? (zh ? '刷新中' : 'Refreshing') : retry ? (zh ? '重试' : 'Retry') : done ? (zh ? '已更新' : 'Updated')
    : current ? (zh ? '刷新当前' : 'Refresh current') : (zh ? '刷新额度' : 'Refresh')
  return <button type="button" data-source-refresh aria-disabled={busy || done} onClick={() => !busy && !done && state.refresh?.()}>
    {done ? <Check size={14} /> : <RefreshCw size={13} className={busy ? 'ds-src-spin' : ''} />}{label}
  </button>
}

export function SourceDetail({ source, quota, state, model, language, used }: {
  source: ComposerSource; quota: Quota; state: SourceQuotaState; model?: string; language: string; used?: boolean
}) {
  const zh = language.startsWith('zh')
  return <div className="ds-src-body">
    <div className="ds-src-id"><SourceMark source={source} /><div><strong>{source.label}</strong>
      <small>{source.agentLabel}{model && ` · ${model}`}</small></div><QuotaLabel quota={quota} state={state} /></div>
    {quota.metrics.map((metric, index) => <div key={index} className="ds-src-metric">
      <div><span>{metric.label}</span><strong>{metric.value}</strong></div>
      {metric.percent != null && <meter min={0} max={100} low={used ? 70 : 15} high={used ? 85 : 30} optimum={used ? 0 : 100} value={metric.percent} aria-label={metric.label} />}
      {metric.resetsAt && <small>{zh ? '重置时间：' : 'Resets '}{stamp(metric.resetsAt, language)}</small>}
    </div>)}
    {quota.note && <p className="ds-src-note" data-warning={state.failed || state.stale}>{quota.note}</p>}
    {source.disabledReason && <p className="ds-src-note">{source.disabledReason}</p>}
    {quota.updatedAt && <small className="ds-src-time"><Clock3 size={13} />{zh ? '上次更新：' : 'Updated '}{stamp(quota.updatedAt, language)}</small>}
  </div>
}

export function SourceRow({ source, current, model, match, disabled, choose, details }: {
  source: ComposerSource; current?: ComposerSource; model: string; match?: string; disabled: boolean
  choose: () => void; details: () => void
}) {
  const { i18n } = useTranslation('common')
  const language = i18n.language || 'en'
  const zh = language.startsWith('zh')
  const row = useRef<HTMLDivElement>(null)
  const [visible, setVisible] = useState(typeof IntersectionObserver === 'undefined')
  useEffect(() => {
    if (typeof IntersectionObserver === 'undefined' || !row.current) return
    const observer = new IntersectionObserver(([item]) => {
      setVisible(item.isIntersecting)
    })
    observer.observe(row.current)
    return () => observer.disconnect()
  }, [])
  const selected = source.id === current?.id
  const { next, agent, paid, confirm } = sourceChange(current, model, source, match)
  const quotaTarget = sourceQuotaTarget(source, next || model)
  const state = useSourceQuota(visible ? quotaTarget : undefined)
  const quota = formatSourceQuota(state, quotaTarget, next || model, language)
  const blocked = source.disabledReason || (!next && (zh ? '没有可用模型' : 'No available models'))
  const reset = quota.metrics.find((metric) => metric.resetsAt)?.resetsAt
  const hint = blocked || match || (agent ? `→ ${source.agentLabel}` : paid ? (zh ? '改为按量计费' : 'Pay per use')
    : next !== model ? (zh ? '需更换模型' : 'Change model') : state.stale || state.failed ? (zh ? '查看详情并重试' : 'View details to retry')
      : reset ? `${zh ? '重置 ' : 'Resets '}${stamp(reset, language)}` : source.agentLabel)
  const action = selected && next === model ? (zh ? '查看当前额度' : 'View current quota') : confirm ? (zh ? '预览切换' : 'Review change') : (zh ? '保留模型，直接切换' : 'Switch, keep model')
  return <div className="ds-src-row" ref={row} data-current={selected}>
    <button type="button" className="ds-src-choose" data-source-choose aria-current={selected || undefined}
      title={`${source.label} · ${blocked || action}`} aria-disabled={!!blocked || disabled} onClick={() => !blocked && !disabled && choose()}>
      <SourceMark source={source} />
      <span className="ds-src-name"><span>{source.label}{selected && <Check size={14} />}</span>
        <small>{hint}</small>{!blocked && !match && !selected && !confirm && <small className="ds-src-action">{action}</small>}
      </span>
    </button>
    <button type="button" className="ds-src-amount" data-source-details onClick={details}
      aria-label={`${source.label} · ${zh ? '额度详情' : 'Quota details'} · ${quota.text}`}>
      {visible ? <QuotaLabel quota={quota} state={state} /> : '…'}<ChevronRight size={13} />
    </button>
  </div>
}
