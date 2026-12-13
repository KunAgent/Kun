import { useContext, useEffect, useId, useLayoutEffect, useRef, useState, type KeyboardEvent } from 'react'
import { createPortal } from 'react-dom'
import { useTranslation } from 'react-i18next'
import { ArrowRight, Check, ChevronDown, ChevronLeft, Layers, Search, SlidersHorizontal, Undo2, X } from 'lucide-react'
import { bodyZoom } from '../../lib/body-zoom'
import { ComposerPickerPortalContext } from './composer-picker-portal-context'
import { calculateComposerPopoverPlacement } from './floating-composer-popover-placement'
import { formatSourceQuota, useSourceQuota } from './composer-source-quota'
import { sourceQuotaTarget } from './composer-source-quota-target'
import { sourceChange, sourceMatches } from './composer-source-picker-logic'
import { QuotaLabel, QuotaRefresh, SourceDetail, SourceMark, SourceRow } from './composer-source-picker-quota'
import type { ComposerSource, ComposerSourcePickerProps } from './composer-source-types'
import './composer-source-picker.css'

type View = 'list' | 'direct' | 'details' | 'preview'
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
  const [fromDetails, setFromDetails] = useState(false)
  const [error, setError] = useState(false)
  const [tip, setTip] = useState(false)
  const timer = useRef<ReturnType<typeof globalThis.setTimeout> | undefined>(undefined)
  const current = sources.find((s) => s.id === currentId)
  const selected = view === 'direct' || view === 'list' || !view ? current : sources.find((s) => s.id === target)
  const matches = view ? sourceMatches(sources, query ?? '') : []
  const match = matches.find((item) => item.source === selected)?.match
  const change = selected && sourceChange(current, model, selected, match)
  const selectedModel = view === 'preview' ? candidate : view === 'details' ? change?.next : model
  const currentTarget = current && sourceQuotaTarget(current, model)
  const selectedTarget = selected && sourceQuotaTarget(selected, selectedModel || '')
  const reuseCurrent = selected === current && selectedModel === model
  const currentState = useSourceQuota(currentTarget)
  const otherState = useSourceQuota(reuseCurrent ? undefined : selectedTarget)
  const state = reuseCurrent ? currentState : otherState
  const currentQuota = currentTarget && formatSourceQuota(currentState, currentTarget, model, language)
  const quota = selectedTarget && formatSourceQuota(state, selectedTarget, selectedModel || '', language)
  const preview = view === 'preview'
  const search = query !== null
  const toast = !view && !tip && undo
  const layer = view || (tip && current ? 'tip' : toast ? 'undo' : null)
  const callbacks = useRef(props)
  callbacks.current = props

  function hideTip() { globalThis.clearTimeout(timer.current); setTip(false) }
  function showTip(delay: number) {
    if (view || !current) return
    globalThis.clearTimeout(timer.current)
    timer.current = globalThis.setTimeout(() => setTip(true), delay)
  }
  function navigate(next: View | null) {
    hideTip()
    setError(false)
    if (preview !== (next === 'preview')) callbacks.current.onConfirmingChange(next === 'preview')
    if (Boolean(view) !== Boolean(next)) callbacks.current.onOpenChange(Boolean(next))
    setView(next)
  }
  function close(restore = true) {
    if (restore) opener.current?.focus({ preventScroll: true })
    navigate(null)
    setQuery(null)
  }
  function toggle(button: HTMLButtonElement, next: 'list' | 'direct') {
    if (view && opener.current === button) { close(); return }
    opener.current = button
    remembered.current = { top: 0, id: currentId, detail: false }
    setQuery(null)
    navigate(next)
  }
  function back() {
    if (preview && fromDetails) navigate('details')
    else if (preview || view === 'details') navigate('list')
    else if (view === 'list' && search) {
      setQuery(query ? '' : null)
      panel.current?.querySelector('input')?.focus()
    } else close()
  }
  function saveRow(source: ComposerSource, detail: boolean) {
    remembered.current = { top: list.current?.scrollTop ?? 0, id: source.id, detail }
    setTarget(source.id)
  }
  function apply(source: ComposerSource, next: string) {
    if (disabled || source.disabledReason || !source.models.includes(next) || !props.onSelect(source, next)) {
      setError(true); return
    }
    close(false)
  }
  function choose(source: ComposerSource, hit?: string) {
    const { next, confirm } = sourceChange(current, model, source, hit)
    if (disabled || !next || source.disabledReason) return
    if (view === 'list') saveRow(source, false)
    if (source === current && next === model) { navigate('details'); return }
    if (!confirm) { apply(source, next); return }
    setFromDetails(view === 'details')
    setCandidate(next)
    navigate('preview')
  }

  useLayoutEffect(() => {
    if (!layer || !anchor.current || !panel.current) return
    const trigger = anchor.current
    const popup = panel.current
    const position = () => {
      const rect = trigger.getBoundingClientRect()
      const top = layer === 'tip' || layer === 'direct'
        ? rect.top
        : trigger.closest('[data-composer-stack]')?.getBoundingClientRect().top ?? rect.top
      const placement = calculateComposerPopoverPlacement({
        anchorRect: { left: rect.left, right: rect.right, top, bottom: rect.bottom },
        popoverHeight: popup.offsetHeight, coordinateScale: bodyZoom(), viewportWidth: window.innerWidth,
        viewportHeight: window.innerHeight, preferredWidth: layer === 'tip' ? 316 : 374, maximumHeight: 468,
        align: 'end', preferredSide: 'above'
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
  }, [layer])

  useLayoutEffect(() => {
    if (!view || !panel.current) return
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
      if (tip) hideTip(); else back()
    }
    window.addEventListener('pointerdown', outside, true)
    window.addEventListener('focusin', outside, true)
    window.addEventListener('keydown', escape, true)
    return () => {
      window.removeEventListener('pointerdown', outside, true)
      window.removeEventListener('focusin', outside, true)
      window.removeEventListener('keydown', escape, true)
    }
  }, [view, tip, query, fromDetails])

  function startSearch() {
    remembered.current = { id: '', top: 0, detail: false }
    setQuery('')
  }
  function keydown(e: KeyboardEvent<HTMLDivElement>) {
    e.stopPropagation()
    if (e.nativeEvent.isComposing || e.keyCode === 229 || e.metaKey || e.altKey || e.ctrlKey) return
    const node = e.target as HTMLElement
    const key = e.key
    if (key === 'Enter' && e.repeat) { e.preventDefault(); return }
    if (key === 'Tab') {
      const tabs = Array.from(e.currentTarget.querySelectorAll<HTMLElement>('button:not(:disabled),input')).filter((el) => el.tabIndex >= 0)
      if (node === (e.shiftKey ? tabs[0] : tabs.at(-1))) { e.preventDefault(); close() }
      return
    }
    if (view === 'list' && !search && key === '/') { e.preventDefault(); startSearch(); return }
    const input = node instanceof HTMLInputElement
    const row = node.closest('.ds-src-row')
    if (input && key === 'Enter') {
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
  const title = view === 'list' ? (zh ? '模型来源' : 'Model source') : !preview ? (zh ? '额度详情' : 'Quota details')
    : change?.agent ? (zh ? '切换来源与 Agent' : 'Switch source and agent') : (zh ? '确认切换' : 'Review change')
  const cancel = <button type="button" onClick={() => close()}>{zh ? '取消' : 'Cancel'}</button>
  const diff = (label: string, before?: string, after?: string) => before !== after && <div><small>{label}</small><span title={before}>{before || '—'}</span><ArrowRight size={13} /><strong>{after}</strong></div>
  const content = view && <div className="ds-src-popup ds-no-drag" id={id} ref={panel} role="dialog" aria-label={title} tabIndex={-1}
    data-source-view={view} onKeyDown={keydown}>
    <div className="ds-src-head">
      {view === 'list' && search ? <>
        <Search size={15} /><input type="search" value={query} onChange={(e) => setQuery(e.target.value)} aria-label={title}
          placeholder={zh ? '搜索账户、模型或 API' : 'Search account, model or API'} />
        <button type="button" onClick={() => setQuery(null)}>{zh ? '取消' : 'Cancel'}</button>
      </> : <>
        {(view === 'details' || preview) && <button type="button" data-source-back onClick={back} aria-label={zh ? '返回' : 'Back'}><ChevronLeft size={17} /></button>}
        <strong>{title}</strong>
        {view === 'list' && <button type="button" title={zh ? '搜索（/）' : 'Search (/)'} aria-label={zh ? '搜索' : 'Search'} onClick={startSearch}><Search size={15} /></button>}
        {!preview && selected && <QuotaRefresh key={selected.id} state={state} current={selected === current} zh={zh} />}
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
        {!matches.length && <div className="ds-src-empty">{query ? (zh ? '没有匹配的来源' : 'No matching sources') : (zh ? '尚无可用来源' : 'No sources available')}
          {query && <button type="button" onClick={() => { setQuery(''); panel.current?.querySelector('input')?.focus() }}>{zh ? '清空搜索' : 'Clear search'}</button>}
        </div>}
      </div>
      <div className="ds-src-foot"><small>{zh ? '点名称切换 · 点额度看详情' : 'Name to switch · Quota for details'}</small>{manage}</div>
    </> : selected && quota && change ? preview ? <>
      <div className="ds-src-body">
        <div className="ds-src-id"><SourceMark source={selected} /><strong>{selected.label}</strong><QuotaLabel quota={quota} state={state} /></div>
        <div className="ds-src-diff">
          {diff(zh ? '来源' : 'Source', current?.label, selected.label)}
          {diff('Agent', current?.agentLabel, selected.agentLabel)}
          {diff(zh ? '计费' : 'Billing', current && labels[current.billing], labels[selected.billing])}
          {diff(zh ? '模型' : 'Model', model, candidate)}
        </div>
        <small>{match ? (zh ? '已预选匹配的模型' : 'Matching model selected') : (zh ? '可用模型' : 'Available models')}</small>
        <div role="radiogroup" aria-label={zh ? '目标模型' : 'Target model'}>
          {selected.models.map((item) => <button key={item} type="button" role="radio" aria-checked={candidate === item}
            tabIndex={candidate === item ? 0 : -1} onClick={() => setCandidate(item)}><span>{item}</span>{candidate === item && <Check size={15} />}</button>)}
        </div>
        <p className="ds-src-note" data-warning={change.paid}>{change.paid ? (zh ? '下次发送将按 API 用量计费。' : 'Your next message will use API billing.')
          : change.agent ? (zh ? `下次发送交给 ${selected.agentLabel} 处理。` : `Your next message goes to ${selected.agentLabel}.`)
            : (zh ? '下次发送生效，不更改已有消息。' : 'Applies to the next message only.')}</p>
        {(state.failed || state.stale || selectedTarget?.kind === 'unknown' || selectedTarget?.kind === 'pool') && quota.note && <small>{quota.note}</small>}
      </div>
      <div className="ds-src-foot">{cancel}<button type="button" className="ds-src-primary" data-source-apply
        disabled={disabled || !!selected.disabledReason || !selected.models.includes(candidate) || (selected === current && candidate === model)}
        onClick={() => apply(selected, candidate)}>{change.paid ? (zh ? '切换至按量计费' : 'Switch to API billing') : (zh ? '确认切换' : 'Confirm switch')}</button></div>
    </> : <>
      <SourceDetail source={selected} state={state} quota={quota} language={language} model={selectedModel} />
      <div className="ds-src-foot">
        {view === 'direct' ? <button type="button" onClick={() => { opener.current = anchor.current?.querySelector('button') ?? null; navigate('list') }}>{zh ? '切换来源' : 'Change source'}</button>
          : <button type="button" onClick={back}>{zh ? '返回列表' : 'Back to list'}</button>}
        {selected.disabledReason || !change.next ? manage : selected === current && change.next === model
          ? <button type="button" data-source-done className="ds-src-primary" onClick={() => close()}>{zh ? '完成' : 'Done'}</button>
          : <button type="button" className="ds-src-primary" disabled={disabled} onClick={() => choose(selected, match)}>{change.confirm ? (zh ? '预览切换' : 'Review change') : (zh ? '切换到此来源' : 'Use this source')}</button>}
      </div>
    </> : <div className="ds-src-empty">{zh ? '来源已不可用' : 'Source unavailable'}{cancel}</div>}
    {error && <p className="ds-src-note" role="alert">{zh ? '无法切换，请检查连接与可用模型。' : 'Unable to switch. Check connection and available models.'}</p>}
  </div>
  return <>
    <div className="ds-src-trigger ds-no-drag" data-compact={compact} data-source-confirming={preview} ref={anchor}
      onPointerEnter={(e) => { if (e.pointerType !== 'touch') showTip(330) }} onPointerLeave={hideTip}
      onFocus={(e) => { if (e.target.matches(':focus-visible')) showTip(0) }} onBlur={hideTip}>
      <button type="button" data-source-trigger aria-haspopup="dialog" aria-controls={view ? id : undefined} aria-expanded={!!view && view !== 'direct'}
        aria-label={`${zh ? '切换模型来源' : 'Change model source'} · ${current?.label ?? ''}`} onClick={(e) => toggle(e.currentTarget, 'list')}
        onKeyDown={(e) => { if (!view && ['ArrowDown', 'ArrowUp'].includes(e.key)) { e.preventDefault(); toggle(e.currentTarget, 'list') } }}>
        <Layers size={14} /><span>{current?.label || (zh ? '模型来源' : 'Source')}</span><ChevronDown size={13} />
      </button>
      {current && currentQuota && <button type="button" data-source-quota-trigger aria-haspopup="dialog" aria-expanded={view === 'direct'}
        aria-label={`${current.label} · ${zh ? '额度详情' : 'Quota details'} · ${currentQuota.text}`} onClick={(e) => toggle(e.currentTarget, 'direct')}>
        <QuotaLabel state={currentState} quota={currentQuota} />
      </button>}
    </div>
    {layer && createPortal(content || (tip && current && currentQuota ? <div className="ds-src-popup ds-src-tip" role="tooltip" ref={panel}>
      <SourceDetail language={language} source={current} model={model} state={currentState} quota={currentQuota} />
    </div> : toast ? <div className="ds-src-popup ds-src-toast ds-no-drag" ref={panel} role="status"><Check size={15} />
      <span>{toast.label}</span><button type="button" disabled={disabled} onClick={toast.restore}><Undo2 size={14} />{zh ? '撤销' : 'Undo'}</button>
      <button type="button" aria-label={zh ? '关闭' : 'Dismiss'} onClick={toast.dismiss}><X size={14} /></button>
    </div> : null), portal ?? document.body)}
  </>
}
