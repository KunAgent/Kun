import { useEffect, useLayoutEffect, useRef, useState, type Dispatch, type ReactNode, type RefObject, type SetStateAction } from 'react'
import { Check, ChevronRight, RefreshCw, SlidersHorizontal } from 'lucide-react'
import { AgentIcon } from '../agent-icon'
import { ProviderIcon } from '../provider-icon'
import { formatPercent, type QuotaDisplayMode } from '../usage/quota-view-model'
import { formatSourceQuota, useSourceQuota } from './composer-source-quota'
import { quotaCandidates, useQuotaCapacity, useQuotaSelection, type QuotaCandidate } from './composer-quota-bar'
import type { ComposerSource, SourceQuotaState } from './composer-source-types'

type Readings = Map<string, SourceQuotaState>

/** One subscription per exact route. The shared quota hook owns polling, account
 * checks, invalidation and manual refresh; the bar only aggregates its results. */
function QuotaReader({ row, publish }: { row: QuotaCandidate; publish: Dispatch<SetStateAction<Readings>> }) {
  const { entry, loading, refreshing, stale, failed, refresh } = useSourceQuota(row.target)
  const key = row.readKey
  useLayoutEffect(() => {
    publish((prev) => new Map(prev).set(key, { entry, loading, refreshing, stale, failed, refresh }))
  }, [publish, key, entry, loading, refreshing, stale, failed, refresh])
  useLayoutEffect(() => () => {
    publish((prev) => {
      const next = new Map(prev)
      next.delete(key)
      return next
    })
  }, [publish, key])
  return null
}

function Brand({ row }: { row: QuotaCandidate }) {
  return row.target.kind === 'subscription'
    ? <AgentIcon harnessId={row.target.request.harnessId} size={17} />
    : <ProviderIcon providerId={row.target.providerId} presetId={row.source.presetId} size={17} />
}

export function useComposerQuotaBar({ sources, currentId, model, language, mode, setMode, anchor, settings }: {
  sources: readonly ComposerSource[]; currentId: string; model: string; language: string
  mode: QuotaDisplayMode; setMode: (mode: QuotaDisplayMode) => void
  anchor: RefObject<HTMLElement | null>; settings: boolean
}) {
  const { selection, save } = useQuotaSelection()
  const [readings, publish] = useState<Readings>(() => new Map())
  const zh = language.startsWith('zh')
  const units = { used: zh ? '已用' : 'Used', left: zh ? '剩余' : 'Left' }
  const current = zh ? '当前' : 'Current'
  const title = zh ? '额度栏设置' : 'Quota bar settings'
  const candidates = quotaCandidates(sources, currentId, model)
  const checked = (row: QuotaCandidate) => selection === null || selection.includes(row.id)
  const observed = candidates.filter((row) => settings || checked(row))
  const items = observed.flatMap((row) => {
    const state = readings.get(row.readKey)
    if (!state) return []
    const percent = !state.failed && !state.stale && state.entry?.status === 'available'
      ? formatSourceQuota(state, row.target, row.model, language, mode).percent : undefined
    const value = percent === undefined ? undefined : formatPercent(percent)
    return [{ ...row, state, value, active: currentId === row.source.id }]
  })
  const available = items.filter((item): item is typeof item & { value: string } => item.value !== undefined)
  const failed = items.filter(({ state }) => state.failed || state.stale)
  const chosen = available.filter(checked)
  const capacity = useQuotaCapacity(anchor, chosen.length)
  const shown = chosen.slice(0, capacity)
  const active = chosen.find((item) => item.active)
  if (active && shown.length && !shown.includes(active)) shown[shown.length - 1] = active
  const overflow = chosen.filter((item) => !shown.includes(item))
  const loading = observed.length !== items.length || items.some(({ state }) => state.loading)
  const refreshing = items.some(({ state }) => state.refreshing)
  const canRetry = items.some(({ state }) => !!state.refresh && !state.loading)
  const toggle = (id: string) => {
    const next = new Set(selection ?? available.map((row) => row.id))
    if (next.has(id)) next.delete(id)
    else next.add(id)
    save([...next])
  }
  const refresh = (all = false) => {
    for (const item of items) if (all || checked(item)) item.state.refresh?.()
  }
  return {
    title, units, current, zh, mode, setMode, selection, save, toggle, checked, available, chosen, shown, overflow,
    failed, loading, refreshing, refresh, canRetry,
    readers: observed.map((row) => <QuotaReader key={row.readKey} row={row} publish={publish} />)
  }
}

type Bar = ReturnType<typeof useComposerQuotaBar>
export type BarView = 'settings' | 'more' | 'direct' | 'list'

export function QuotaButtons({ bar, view, panelId, target, toggle, hint, hideHint }: {
  bar: Bar; view: string | null; panelId: string; target: string
  toggle: (button: HTMLButtonElement, view: BarView, sourceId?: string) => void
  hint: (sourceId: string, delay: number) => void; hideHint: () => void
}) {
  const { chosen, shown, overflow, mode, units, zh, title, refreshing } = bar
  const pending = useRef(false)
  const [updated, setUpdated] = useState(false)
  const hasFailure = bar.failed.some(bar.checked)
  useEffect(() => {
    if (refreshing) {
      pending.current = true
      setUpdated(false)
    } else if (pending.current) {
      pending.current = false
      if (!hasFailure) setUpdated(true)
    }
  }, [refreshing, hasFailure])
  useEffect(() => {
    if (!updated) return
    const timer = window.setTimeout(() => setUpdated(false), 1500)
    return () => window.clearTimeout(timer)
  }, [updated])
  const refresh = refreshing ? (zh ? '正在刷新额度' : 'Refreshing quotas')
    : updated ? (zh ? '额度已更新' : 'Quotas updated') : (zh ? '刷新额度' : 'Refresh quotas')
  return <>
    {bar.readers}
    {chosen.length > 0 && <>
      {shown.length > 0 && <span className="ds-quota-unit">{units[mode]}</span>}
      {shown.map((row) => <button type="button" key={row.id} data-source-quota-trigger={row.source.id}
        aria-current={row.active || undefined} data-mark={row.active && chosen.length > 1}
        aria-label={`${row.source.label} · ${units[mode]} ${row.value}${row.active ? ` · ${bar.current}` : ''}`}
        aria-haspopup="dialog" aria-expanded={view === 'direct' && target === row.source.id}
        onPointerEnter={(e) => { if (e.pointerType !== 'touch') hint(row.source.id, 300) }} onPointerLeave={hideHint}
        onFocus={(e) => { if (e.target.matches(':focus-visible')) hint(row.source.id, 0) }} onBlur={hideHint}
        onClick={(e) => toggle(e.currentTarget, 'direct', row.source.id)}>
        <Brand row={row} /><span>{row.value.slice(0, -1)}<small>%</small></span>
      </button>)}
      {overflow.length > 0 && <button type="button" data-quota-more aria-haspopup="dialog" aria-expanded={view === 'more'}
        aria-label={zh ? `查看另外 ${overflow.length} 个来源` : `Show ${overflow.length} more sources`}
        onClick={(e) => toggle(e.currentTarget, 'more')}>+{overflow.length}</button>}
      <button type="button" data-quota-refresh aria-label={refresh} title={refresh} aria-busy={refreshing}
        disabled={refreshing} onClick={() => bar.refresh()}>
        {updated ? <Check size={15} /> : <RefreshCw size={15} className={refreshing ? 'ds-src-spin' : ''} />}
      </button>
    </>}
    <button type="button" data-quota-settings aria-haspopup="dialog" aria-expanded={view === 'settings'}
      aria-controls={view === 'settings' ? panelId : undefined} aria-label={title} title={title}
      onClick={(e) => toggle(e.currentTarget, 'settings')}
      onKeyDown={(e) => {
        if (!view && ['ArrowDown', 'ArrowUp'].includes(e.key)) { e.preventDefault(); toggle(e.currentTarget, 'list') }
      }}><SlidersHorizontal size={16} /></button>
  </>
}

export function QuotaSettings({ bar, list, done, children }: { bar: Bar; list: () => void; done: () => void; children?: ReactNode }) {
  const { available, chosen, failed, selection, save, zh, units, mode, title, loading } = bar
  const ids = available.map((row) => row.id)
  const help = zh ? '开启后自动加入新增和恢复的来源。单独勾选时改为手动选择。'
    : 'Include new and recovered sources. Selecting individual sources switches to manual mode.'
  return <>
    <div className="ds-src-head"><strong>{title}</strong>
      <div className="ds-quota-mode" role="group" aria-label={zh ? '额度显示方式' : 'Display quota as'}>
        {(['used', 'left'] as const).map((key) => <button type="button" key={key} data-quota-mode={key}
          aria-pressed={mode === key} onClick={() => bar.setMode(key)}>{units[key]}</button>)}
      </div>
    </div>
    <div className="ds-src-body qh-settings">
    {children}
    <div className="ds-quota-subhead">
      <span aria-live="polite">{zh ? '显示来源' : 'Sources'} · {chosen.length} / {available.length}</span>
      {available.length > 0 && <>
        <button type="button" data-quota-all disabled={chosen.length === available.length}
          onClick={() => save([...new Set([...(selection ?? []), ...ids])])}>{zh ? '全选' : 'All'}</button>
        <button type="button" data-quota-none disabled={!chosen.length} onClick={() => save([])}>{zh ? '全不选' : 'None'}</button>
      </>}
    </div>
    {children && <small className="qh-display-hint">{zh ? '勾选只影响额度栏显示，不会授权切换。' : 'Display choices do not authorize switching.'}</small>}
    <div className="ds-quota-options ds-src-list">
      {available.map((row) => <label className="ds-quota-option" key={row.id}>
        <Brand row={row} /><span title={row.source.label}>{row.source.label}</span>
        {row.active && <small>{bar.current}</small>}<b>{row.value}</b>
        <input type="checkbox" aria-label={row.source.label} checked={bar.checked(row)} onChange={() => bar.toggle(row.id)} />
        <Check size={13} aria-hidden="true" />
      </label>)}
      {failed.map((row) => <div className="ds-quota-option" key={row.id}>
        <Brand row={row} /><span>{row.source.label}</span><small>{zh ? '暂不可用' : 'Unavailable'}</small>
        <button type="button" aria-label={`${zh ? '重试' : 'Retry'} ${row.source.label}`} disabled={row.state.refreshing}
          onClick={row.state.refresh}><RefreshCw size={14} className={row.state.refreshing ? 'ds-src-spin' : ''} /></button>
      </div>)}
      {!available.length && !failed.length && <div className="ds-src-empty" role="status">
        {loading ? (zh ? '正在读取额度…' : 'Checking quotas…') : <>
          {zh ? '暂无可显示的额度' : 'No displayable quotas'}
          <small>{zh ? '来源恢复后会沿用你的选择。' : 'Your selection is kept when sources recover.'}</small>
          {bar.canRetry && <button type="button" onClick={() => bar.refresh(true)} disabled={bar.refreshing}>
            <RefreshCw size={14} className={bar.refreshing ? 'ds-src-spin' : ''} />{zh ? '重新读取' : 'Retry'}
          </button>}
        </>}
      </div>}
    </div>
    </div>
    <div className="ds-src-foot ds-quota-foot">
      <button type="button" role="switch" disabled={!available.length} title={help} aria-description={help} aria-checked={selection === null}
        onClick={() => save(selection === null ? ids : null)}><i />{zh ? '自动显示全部可用来源' : 'Auto-show all'}</button>
      <button type="button" data-source-trigger onClick={list}>{zh ? '切换来源' : 'Sources'}</button>
      <button type="button" className="ds-src-primary" data-source-done onClick={done}>{zh ? '完成' : 'Done'}</button>
    </div>
  </>
}

export function QuotaOverflow({ bar, details, settings }: { bar: Bar; details: (id: string) => void; settings: () => void }) {
  const { overflow, zh, units, mode } = bar
  return <>
    <div className="ds-src-head"><strong>{zh ? '更多已选来源' : 'More selected sources'}</strong></div>
    <div className="ds-quota-options ds-src-list">
      {overflow.map((row) => <button type="button" key={row.id} className="ds-quota-option" onClick={() => details(row.source.id)}>
        <Brand row={row} /><span>{row.source.label}</span><b>{units[mode]} {row.value}</b><ChevronRight size={14} />
      </button>)}
    </div>
    <div className="ds-src-foot"><button type="button" onClick={settings}>{bar.title}</button></div>
  </>
}
