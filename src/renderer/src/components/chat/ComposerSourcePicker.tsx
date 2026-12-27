import { useContext, useEffect, useId, useLayoutEffect, useRef, useState, type KeyboardEvent } from 'react'
import { createPortal } from 'react-dom'
import { useTranslation } from 'react-i18next'
import { ArrowRight, Check, ChevronLeft, Search, SlidersHorizontal, Undo2, X } from 'lucide-react'
import { useQuotaDisplayMode } from '../usage/use-quota-display'
import { QuotaButtons, QuotaOverflow, QuotaSettings, useComposerQuotaBar, type BarView } from './ComposerQuotaBar'
import { QuotaOrderEntry, QuotaOrderPanel } from './QuotaOrderPanel'
import { sourceRevision } from './composer-handoff'
import { HandoffReviewEditor } from './HandoffReviewEditor'
import { openReview, reviewText, type HandoffReview } from './handoff-review'
import { accountLabel, eligible, orderKey } from './quota-handoff-order'
import { bodyZoom } from '../../lib/body-zoom'
import { ComposerPickerPortalContext } from './composer-picker-portal-context'
import { calculateComposerPopoverPlacement } from './floating-composer-popover-placement'
import { formatSourceQuota, useSourceQuota } from './composer-source-quota'
import { sourceQuotaTarget } from './composer-source-quota-target'
import { sourceChange, sourceMatches } from './composer-source-picker-logic'
import { QuotaLabel, QuotaRefresh, SourceDetail, SourceMark, SourceRow } from './composer-source-picker-quota'
import type { ComposerSource, ComposerSourcePickerProps } from './composer-source-types'
import './composer-source-picker.css'
import './composer-quota-bar.css'

type View = BarView | 'details' | 'preview' | 'order'
const kinds = ['subscription', 'api', 'other'] as const

export function ComposerSourcePicker(props: ComposerSourcePickerProps) {
  const { sources, currentId, model, disabled, compact, onManage, undo } = props
  const { i18n } = useTranslation('common')
  const language = i18n.language || 'en'
  const zh = language.startsWith('zh')
  const labels = { subscription: zh ? '订阅' : 'Subscription', api: 'API', other: zh ? '其他' : 'Other' }
  const portal = useContext(ComposerPickerPortalContext)
  const id = useId()
  const anchor = useRef<HTMLDivElement>(null)
  const panel = useRef<HTMLDivElement>(null)
  const opener = useRef<HTMLButtonElement | null>(null)
  const list = useRef<HTMLDivElement>(null)
  const remembered = useRef({ top: 0, id: '', detail: false })
  const [view, setView] = useState<View | null>(null)
  const [query, setQuery] = useState<string | null>(null)
  const [target, setTarget] = useState('')
  const [candidate, setCandidate] = useState('')
  const [beforePreview, setBeforePreview] = useState<View>('list')
  const [relay, setRelay] = useState(false)
  const [transfer, setTransfer] = useState<{ revision: string; include: boolean; draft: HandoffReview }>()
  const pending = useRef<AbortController | null>(null)
  const [creating, setCreating] = useState(false)
  const [error, setError] = useState(false)
  const [tip, setTip] = useState('')
  const timer = useRef<ReturnType<typeof globalThis.setTimeout> | undefined>(undefined)
  const [mode, setMode] = useQuotaDisplayMode()
  const bar = useComposerQuotaBar({ sources, currentId, model, language, mode, setMode, anchor, settings: view === 'settings' })
  const current = sources.find((s) => s.id === currentId)
  const selected = view === 'list' ? current : sources.find((s) => s.id === target)
  const recipients = relay ? sources.filter(source => current && source.harnessId !== current.harnessId) : sources
  const matches = view === 'list' || query ? sourceMatches(recipients, query ?? '') : []
  const match = matches.find((item) => item.source === selected)?.match
  const change = selected && sourceChange(current, model, selected, match)
  const selectedModel = view === 'preview' ? candidate : view === 'list' ? model : change?.next
  const selectedTarget = view && view !== 'settings' && view !== 'order' && view !== 'more' && selected
    ? sourceQuotaTarget(selected, selectedModel || '') : undefined
  const state = useSourceQuota(selectedTarget)
  const quota = selectedTarget && formatSourceQuota(state, selectedTarget, selectedModel || '', language,
    view === 'direct' ? mode : undefined)
  const preview = view === 'preview'
  const isolate = preview && change?.isolated && props.handoffSummary !== undefined
  const revisionFor = (source: ComposerSource, next: string) => JSON.stringify([
    current && sourceRevision(current), model, sourceRevision(source), next, typeof props.handoffSummary
  ])
  const stale = !selected || !transfer || transfer.revision !== revisionFor(selected, candidate) ||
    !selected.models.includes(candidate) || !!selected.disabledReason
  const summary = transfer?.include && !stale ? reviewText(transfer.draft, zh) : ''
  const unavailable = (isolate && (!props.handoffSummary || (transfer?.include && !summary))) ||
    (relay && (!isolate || !change?.agent || !summary))
  useLayoutEffect(() => {
    // Latch removal/replacement, including A → B → A, until a fresh selection.
    if (preview && stale && transfer) {
      pending.current?.abort()
      setTransfer(undefined)
    }
  }, [preview, stale, transfer])
  const search = query !== null
  const tipRow = tip && bar.shown.find((row) => row.source.id === tip)
  const toast = !view && !tipRow && undo
  const layer = view || (tipRow ? 'tip' : toast ? 'undo' : null)
  const callbacks = useRef(props)
  callbacks.current = props

  function hideTip() { globalThis.clearTimeout(timer.current); setTip('') }
  function showTip(sourceId: string, delay: number) {
    if (view) return
    globalThis.clearTimeout(timer.current)
    timer.current = globalThis.setTimeout(() => setTip(sourceId), delay)
  }
  function navigate(next: View | null) {
    hideTip()
    setError(false)
    pending.current?.abort()
    pending.current = null
    setCreating(false)
    if (next !== 'preview') setTransfer(undefined)
    if (next !== 'preview' && next !== 'list' && next !== 'details') setRelay(false)
    if (preview !== (next === 'preview')) callbacks.current.onConfirmingChange(next === 'preview')
    if (Boolean(view) !== Boolean(next)) callbacks.current.onOpenChange(Boolean(next))
    setView(next)
  }
  function close(restore = true) {
    if (restore) {
      const button = opener.current?.isConnected ? opener.current : anchor.current?.querySelector<HTMLButtonElement>('[data-quota-settings]')
      button?.focus({ preventScroll: true })
    }
    navigate(null)
    setQuery(null)
  }
  function toggle(button: HTMLButtonElement, next: BarView, sourceId = '') {
    if (view === next && (next !== 'direct' || target === sourceId)) { close(); return }
    setTarget(sourceId)
    opener.current = button
    remembered.current = { top: 0, id: currentId, detail: false }
    setQuery(null)
    navigate(next)
  }
  function back() {
    if (view === 'order') {
      // Escape is captured on window; dismiss the innermost menu before popping an order page.
      const menu = panel.current?.querySelector<HTMLButtonElement>('[aria-haspopup=menu][aria-expanded=true]')
      const action = menu ?? panel.current?.querySelector<HTMLButtonElement>('[data-handoff-back]')
      action?.click()
    } else if (preview) navigate(beforePreview)
    else if (view === 'details') navigate('list')
    else if (view === 'direct' && opener.current?.hasAttribute('data-quota-more') && bar.overflow.length) navigate('more')
    else if (view === 'list' && search) {
      setQuery(query ? '' : null)
      panel.current?.querySelector('input')?.focus()
    } else if (view === 'list' && relay) navigate('settings')
    else close()
  }
  function saveRow(source: ComposerSource, detail: boolean) {
    remembered.current = { top: list.current?.scrollTop ?? 0, id: source.id, detail }
    setTarget(source.id)
  }
  function apply(source: ComposerSource, next: string) {
    if (disabled || pending.current || source.disabledReason || !source.models.includes(next) ||
      (preview && (stale || unavailable))) { setError(true); return }
    if (isolate) {
      const request = new AbortController()
      pending.current = request
      setCreating(true)
      const done = (ok: boolean) => {
        if (pending.current !== request) return
        pending.current = null
        if (ok) close(false)
        else { setCreating(false); setError(true) }
      }
      void Promise.resolve(props.onSelect(source, next, {
        summary, signal: request.signal
      })).then(done, () => done(false))
    } else if (props.onSelect(source, next) === true) close(false)
    else setError(true)
  }
  function prepare(source: ComposerSource, next: string, include: boolean) {
    const { isolated } = sourceChange(current, model, source, next)
    const draft = openReview(isolated ? props.handoffSummary?.(zh) ?? '' : '')
    setTransfer({ revision: revisionFor(source, next), include, draft })
    setCandidate(next)
  }
  function choose(source: ComposerSource, hit?: string) {
    const { next, confirm, isolated, agent } = sourceChange(current, model, source, hit)
    if (disabled || !next || source.disabledReason || (relay && (!current || !agent || !isolated || !props.handoffSummary))) return
    if (view === 'list') saveRow(source, false)
    if (source === current && next === model) { navigate('details'); return }
    if (!confirm) { apply(source, next); return }
    prepare(source, next, relay)
    setBeforePreview(view ?? 'list')
    navigate('preview')
  }

  useLayoutEffect(() => {
    if (!layer || !anchor.current || !panel.current) return
    const trigger = anchor.current
    const popup = panel.current
    const position = () => {
      const chip = layer === 'tip' ? Array.from(trigger.querySelectorAll<HTMLElement>('[data-source-quota-trigger]'))
        .find((item) => item.dataset.sourceQuotaTrigger === tip) : layer === 'direct' ? opener.current : null
      const chipRect = chip?.getBoundingClientRect()
      const rect = chipRect?.width ? chipRect : trigger.getBoundingClientRect()
      const top = layer === 'tip' || layer === 'direct' || layer === 'settings' || layer === 'order' || layer === 'more'
        ? rect.top
        : trigger.closest('[data-composer-stack]')?.getBoundingClientRect().top ?? rect.top
      const placement = calculateComposerPopoverPlacement({
        anchorRect: { left: rect.left, right: rect.right, top, bottom: rect.bottom },
        popoverHeight: popup.offsetHeight, coordinateScale: bodyZoom(), viewportWidth: window.innerWidth,
        viewportHeight: window.innerHeight, preferredWidth: layer === 'tip' ? Math.min(310, popup.scrollWidth || 200)
          : layer === 'order' || layer === 'preview' ? 502 : layer === 'settings' ? 410 : layer === 'more' ? 286 : layer === 'direct' ? 324 : 374,
        maximumHeight: layer === 'order' || layer === 'preview' ? 680 : layer === 'settings' ? 540 : 468,
        align: chipRect?.width ? 'center' : 'end', preferredSide: 'above'
      })
      for (const [key, value] of Object.entries(placement)) popup.style.setProperty(key === 'maxHeight' ? 'max-height' : key, `${value}px`)
    }
    position()
    const observer = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(position) : null
    observer?.observe(trigger); observer?.observe(popup)
    window.addEventListener('resize', position)
    window.addEventListener('scroll', position, true)
    return () => {
      observer?.disconnect(); window.removeEventListener('resize', position); window.removeEventListener('scroll', position, true)
    }
  }, [layer, target, tip])

  useLayoutEffect(() => {
    if (!view || !panel.current || view === 'order') return
    if (view === 'settings' || view === 'direct') { panel.current.focus({ preventScroll: true }); return }
    const { id: rowId, top, detail } = remembered.current
    if (list.current) list.current.scrollTop = top
    const rows = panel.current.querySelectorAll<HTMLElement>('[data-source-row]')
    const row = Array.from(rows).find((item) => item.dataset.sourceRow === rowId)
    const focus = view === 'list' ? (search && !rowId ? panel.current.querySelector('input')
      : row?.querySelector<HTMLElement>(detail ? '[data-source-details]' : '[data-source-choose]'))
      : panel.current.querySelector<HTMLElement>('[aria-checked=true], [data-source-back], [data-source-done]')
    const node = focus ?? panel.current.querySelector<HTMLElement>('input, button') ?? panel.current
    node.focus({ preventScroll: true })
    node.scrollIntoView?.({ block: 'nearest' })
  }, [view, search])

  useEffect(() => () => {
    globalThis.clearTimeout(timer.current)
    callbacks.current.onConfirmingChange(false)
    callbacks.current.onOpenChange(false)
  }, [])
  useLayoutEffect(() => {
    if (!view && !tip) return
    if (view === 'order' && (!current || !eligible(current, model))) { navigate('settings'); return }
    const outside = (event: Event) => {
      const node = event.target
      if (!(node instanceof Element) || anchor.current?.contains(node) || panel.current?.contains(node)) return
      if (preview && node.closest('[data-composer-send]')) {
        event.preventDefault(); event.stopPropagation(); return
      }
      if (view) close(false)
      else hideTip()
    }
    const escape = (e: globalThis.KeyboardEvent) => {
      if (e.key !== 'Escape' || e.isComposing || e.keyCode === 229 || e.defaultPrevented) return
      e.preventDefault(); e.stopPropagation()
      if (tip) hideTip()
      else back()
    }
    window.addEventListener('pointerdown', outside, true)
    window.addEventListener('focusin', outside, true)
    window.addEventListener('keydown', escape, true)
    return () => {
      window.removeEventListener('pointerdown', outside, true)
      window.removeEventListener('focusin', outside, true)
      window.removeEventListener('keydown', escape, true)
    }
  })

  function startSearch() {
    remembered.current = { id: '', top: 0, detail: false }
    setQuery('')
  }
  function keydown(e: KeyboardEvent<HTMLDivElement>) {
    e.stopPropagation()
    if (e.nativeEvent.isComposing || e.keyCode === 229 || e.metaKey || e.altKey || e.ctrlKey) return
    const node = e.target as HTMLElement
    const key = e.key
    if (node instanceof HTMLTextAreaElement && key !== 'Tab') return
    if (key === 'Enter' && e.repeat) { e.preventDefault(); return }
    if (key === 'Tab') {
      const tabs = Array.from(e.currentTarget.querySelectorAll<HTMLElement>('button:not(:disabled),input:not(:disabled),textarea:not(:disabled),select:not(:disabled)')).filter((el) => el.tabIndex >= 0)
      if ((e.shiftKey && node === e.currentTarget) || node === (e.shiftKey ? tabs[0] : tabs.at(-1))) { e.preventDefault(); close() }
      return
    }
    if (view === 'list' && !search && key === '/') { e.preventDefault(); startSearch(); return }
    const input = node instanceof HTMLInputElement
    const row = node.closest('.ds-src-row')
    if (input && key === 'Enter' && view === 'list') {
      e.preventDefault()
      const first = list.current?.querySelector<HTMLButtonElement>('[data-source-choose]')
      if (matches.length === 1) first?.click(); else first?.focus()
      return
    }
    if (row && (key === 'ArrowLeft' || key === 'ArrowRight')) {
      e.preventDefault(); row.querySelector<HTMLElement>(key === 'ArrowLeft' ? '[data-source-choose]' : '[data-source-details]')?.focus(); return
    }
    const radio = node.matches('[role=radio]')
    if (!radio && view !== 'list') return
    if (!(key === 'ArrowUp' || key === 'ArrowDown' || (radio && ['ArrowLeft','ArrowRight'].includes(key)) || (!input && ['Home','End'].includes(key)))) return
    e.preventDefault()
    const selector = radio ? '[role=radio]' : node.matches('[data-source-details]') ? '[data-source-details]' : '[data-source-choose]'
    const items = Array.from(e.currentTarget.querySelectorAll<HTMLButtonElement>(selector))
    const index = items.findIndex((item) => item === node)
    const prev = key === 'ArrowUp' || key === 'ArrowLeft'
    if (search && view === 'list' && index === 0 && prev) { panel.current?.querySelector('input')?.focus(); return }
    const at = key === 'Home' ? 0 : key === 'End' ? items.length - 1 : index < 0 ? (prev ? items.length - 1 : 0)
      : (index + items.length + (prev ? -1 : 1)) % items.length
    items[at]?.focus()
    if (radio) items[at]?.click()
  }

  const manage = onManage && <button type="button" onClick={() => { close(false); onManage() }}><SlidersHorizontal size={14} />{zh ? '管理来源' : 'Manage'}</button>
  const title = view === 'order' ? (zh ? '自动切换' : 'Auto-switch') : view === 'settings' ? bar.title : view === 'more' ? (zh ? '更多已选来源' : 'More selected sources')
    : relay && view === 'list' ? (zh ? '选择接力 Agent' : 'Choose a receiving agent')
    : relay && preview ? (zh ? '审核接力成果' : 'Review handoff')
    : view === 'list' ? (zh ? '模型来源' : 'Model source') : !preview ? (zh ? '额度详情' : 'Quota details')
    : change?.agent ? (zh ? '切换来源与 Agent' : 'Switch source and agent') : (zh ? '确认切换' : 'Review change')
  const cancel = <button type="button" onClick={() => close()}>{zh ? '取消' : 'Cancel'}</button>
  const diff = (label: string, before?: string, after?: string) => before !== after && <div><small>{label}</small><span title={before}>{before || '—'}</span><ArrowRight size={13} /><strong>{after}</strong></div>
  const content = view && <div className="ds-src-popup ds-no-drag" id={id} ref={panel} role="dialog" aria-label={title} tabIndex={-1}
    data-source-view={view} onKeyDown={keydown}>
    {view === 'order' && current && eligible(current, model) ? <QuotaOrderPanel key={orderKey(current)}
      current={current} sources={sources} model={model} zh={zh} done={() => navigate('settings')} />
      : view === 'settings' || view === 'order' ? <QuotaSettings bar={bar} list={() => navigate('list')} done={() => close()}>
        {props.handoffSummary !== undefined && <section className="qh-summary">
          <div className="qh-heading"><strong>{zh ? '成果接力' : 'Hand off work'}</strong>
            <button type="button" data-source-relay disabled={disabled || !current || !props.handoffSummary}
              onClick={() => { setRelay(true); setQuery(null); navigate('list') }}>
              {zh ? '交给其他 Agent' : 'Choose another agent'}<ArrowRight size={14} /></button>
          </div>
          <small>{!props.handoffSummary || !current ? (zh ? '需在可安全交接的空闲会话中使用。' : 'Requires an idle chat with a known source.')
            : (zh ? '选择接收者，审核摘要和分工，仅创建新草稿。' : 'Review the summary and assignment. Creates a new draft only.')}</small>
        </section>}
        {props.allowQuotaOrder !== false && <QuotaOrderEntry current={current} sources={sources} model={model} zh={zh} open={() => navigate('order')} />}
      </QuotaSettings>
      : view === 'more' ? <QuotaOverflow bar={bar} details={(id) => { setTarget(id); navigate('direct') }}
        settings={() => navigate('settings')} /> : <>
    <div className="ds-src-head">
      {view === 'list' && search ? <>
        <Search size={15} /><input type="search" value={query} onChange={(e) => setQuery(e.target.value)} aria-label={title}
          placeholder={zh ? '搜索账户、模型或 API' : 'Search account, model or API'} />
        <button type="button" onClick={() => setQuery(null)}>{zh ? '取消' : 'Cancel'}</button>
      </> : <>
        {(view === 'details' || preview || (relay && view === 'list')) && <button type="button" data-source-back onClick={back} aria-label={zh ? '返回' : 'Back'}><ChevronLeft size={17} /></button>}
        <strong>{title}</strong>
        {view === 'list' && <button type="button" title={zh ? '搜索（/）' : 'Search (/)'} aria-label={zh ? '搜索' : 'Search'} onClick={startSearch}><Search size={15} /></button>}
        {!preview && !relay && selected && <QuotaRefresh key={selected.id} state={state} current={selected === current} zh={zh} />}
      {view === 'direct' && <button type="button" aria-label={zh ? '关闭' : 'Close'} onClick={() => close()}><X size={15} /></button>}
      </>}
    </div>
    {view === 'list' ? <>
      <div ref={list} className="ds-src-list" data-filtering={search}>
        {kinds.map((kind) => {
          const group = matches.filter(({ source }) => source.billing === kind)
          return group.length ? <section key={kind}>
            <div className="ds-src-group"><span>{labels[kind]}</span><span>{zh ? '剩余额度' : 'Remaining'}</span></div>
            {group.map(({ source, match: hit }) => <div key={source.id} data-source-row={source.id}>
              <SourceRow source={source} current={current} model={model} match={hit} disabled={disabled}
                choose={() => choose(source, hit)} details={() => { saveRow(source, true); navigate('details') }} />
            </div>)}
          </section> : null
        })}
        {!matches.length && <div className="ds-src-empty">{query ? (zh ? '没有匹配的来源' : 'No matching sources') : relay ? (zh ? '尚无其他 Agent，请先管理来源。' : 'No other agents. Configure a source first.') : (zh ? '尚无可用来源' : 'No sources available')}
          {query && <button type="button" onClick={() => { setQuery(''); panel.current?.querySelector('input')?.focus() }}>{zh ? '清空搜索' : 'Clear search'}</button>}
        </div>}
      </div>
      <div className="ds-src-foot"><small>{relay ? (zh ? '点名称预览接力 · 不发送' : 'Choose to preview · No sending') : (zh ? '点名称切换 · 点额度看详情' : 'Name to switch · Quota for details')}</small>{manage}</div>
    </> : selected && quota && change ? preview ? <>
      <div className="ds-src-body">
        <div className="ds-src-id"><SourceMark source={selected} /><strong>{selected.label}</strong><QuotaLabel quota={quota} state={state} /></div>
        <div className="ds-src-diff">
          {diff(zh ? '来源' : 'Source', current && accountLabel(current, sources), accountLabel(selected, sources))}
          {diff('Agent', current?.agentLabel, selected.agentLabel)}
          {diff(zh ? '计费' : 'Billing', current && labels[current.billing], labels[selected.billing])}
          {diff(zh ? '模型' : 'Model', model, candidate)}
        </div>
        <small>{match ? (zh ? '已预选匹配的模型' : 'Matching model selected') : (zh ? '可用模型' : 'Available models')}</small>
        <div role="radiogroup" aria-label={zh ? '目标模型' : 'Target model'}>
          {selected.models.map((item) => <button key={item} type="button" role="radio" aria-checked={candidate === item}
            disabled={creating || stale} tabIndex={candidate === item ? 0 : -1} onClick={() => { if (item !== candidate) prepare(selected, item, false) }}><span>{item}</span>{candidate === item && <Check size={15} />}</button>)}
        </div>
        {isolate && <div className="ds-src-transfer">
          {!props.handoffSummary ? <p role="alert">{zh ? '当前任务无法安全切换。请先新建会话。' : 'This task cannot switch safely. Start a new chat first.'}</p> : <>
            <p>{zh ? '将在同一工作区新建空白会话。原对话、附件和草稿留在原会话。' : 'Start a new chat in this workspace. History, attachments and drafts stay in the original chat.'}</p>
            {!stale && transfer && <>
              <label><input type="checkbox" checked={transfer.include} disabled={creating} data-source-summary-toggle
                onChange={e => setTransfer({ ...transfer, include: e.target.checked })} />
                {zh ? '仅将下方摘要带入新草稿（不发送）' : 'Copy only this summary to the new draft (do not send)'}</label>
              {transfer.include && <HandoffReviewEditor draft={transfer.draft} disabled={creating} zh={zh}
                edit={draft => setTransfer({ ...transfer, draft })} />}
            </>}
          </>}
        </div>}
        {stale && <small role="alert">{zh ? '来源已变化，请重新选择。' : 'Source changed. Select it again.'}</small>}
        <p className="ds-src-note" data-warning={change.paid}>{change.paid ? (zh ? '下次发送将按 API 用量计费。' : 'Your next message will use API billing.')
          : change.agent ? (zh ? `下次发送交给 ${selected.agentLabel} 处理。` : `Your next message goes to ${selected.agentLabel}.`)
            : (zh ? '下次发送生效，不更改已有消息。' : 'Applies to the next message only.')}</p>
        {(state.failed || state.stale || selectedTarget?.kind === 'unknown' || selectedTarget?.kind === 'pool') && quota.note && <small>{quota.note}</small>}
      </div>
      <div className="ds-src-foot">
        {isolate && transfer?.include && <small className="ds-handoff-target">
          {labels[selected.billing]} · {accountLabel(selected, sources)} · {candidate}
        </small>}
        {cancel}<button type="button" className="ds-src-primary" data-source-apply
        disabled={creating || stale || unavailable || disabled || !!selected.disabledReason || !selected.models.includes(candidate) || (selected === current && candidate === model)}
        onClick={() => apply(selected, candidate)}>{creating ? (zh ? '正在新建…' : 'Starting…') : relay ? (zh ? '新建接力草稿' : 'Create handoff draft') : isolate ? (zh ? '新建会话' : 'Start new chat') : change.paid ? (zh ? '切换至按量计费' : 'Switch to API billing') : (zh ? '确认切换' : 'Confirm switch')}</button></div>
    </> : <>
      <SourceDetail source={selected} state={state} quota={quota} language={language} model={selectedModel}
        used={view === 'direct' && mode === 'used'} />
      <div className="ds-src-foot">
        {view === 'direct' ? <>
          <button type="button" onClick={() => navigate('settings')}>{zh ? '显示设置' : 'Display'}</button>
          {selected === current && <button type="button" data-source-trigger onClick={() => navigate('list')}>{zh ? '切换来源' : 'Change source'}</button>}
        </>
          : <button type="button" onClick={back}>{zh ? '返回列表' : 'Back to list'}</button>}
        {selected.disabledReason || !change.next ? manage : selected === current && change.next === model
          ? view !== 'direct' && <button type="button" data-source-done className="ds-src-primary" onClick={() => close()}>{zh ? '完成' : 'Done'}</button>
          : <button type="button" className="ds-src-primary" disabled={disabled} onClick={() => choose(selected, match)}>{change.confirm ? (zh ? '预览切换' : 'Review change') : (zh ? '切换到此来源' : 'Use this source')}</button>}
      </div>
    </> : <div className="ds-src-empty">{zh ? '来源已不可用' : 'Source unavailable'}{cancel}</div>}
    </>}
    {error && <p className="ds-src-note" role="alert">{zh ? '无法切换，请检查连接与可用模型。' : 'Unable to switch. Check connection and available models.'}</p>}
  </div>
  return <>
    <div className="ds-src-trigger ds-no-drag" data-compact={compact} data-source-confirming={preview} ref={anchor}>
      <QuotaButtons bar={bar} view={view} panelId={id} target={target} toggle={toggle} hint={showTip} hideHint={hideTip} />
    </div>
    {layer && createPortal(content || (tipRow ? <div className="ds-src-popup ds-src-tip" role="tooltip" ref={panel}>
      {tipRow.source.label} · {bar.units[mode]} {tipRow.value}{tipRow.active && ` · ${bar.current}`}
    </div> : toast ? <div className="ds-src-popup ds-src-toast ds-no-drag" ref={panel} role="status"><Check size={15} />
      <span>{toast.label}</span><button type="button" disabled={disabled} onClick={toast.restore}><Undo2 size={14} />{zh ? '撤销' : 'Undo'}</button>
      <button type="button" aria-label={zh ? '关闭' : 'Dismiss'} onClick={toast.dismiss}><X size={14} /></button>
    </div> : null), portal ?? document.body)}
  </>
}
