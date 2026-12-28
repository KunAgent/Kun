import { useId, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react'
import { Check, ChevronLeft, Search, SearchX, X } from 'lucide-react'
import { AgentIcon } from '../agent-icon'
import type { ComposerSource } from './composer-source-types'
import { eligible } from './quota-handoff-order'
import './quota-model-picker.css'

const normalize = (text: string) => text.toLowerCase().trim().replace(/[.\s_-]+/g, ' ')

// Groups are display-only. Keep the exact route model ID and the catalog's order within each group.
function family(id: string, zh: boolean) {
  if (/^(adaptive|auto)$/i.test(id)) return zh ? '自动' : 'Auto'
  const prefix = id.split('/').pop()?.split(/[-_.: ]/)[0] || id
  return prefix.length <= 3 ? prefix.toUpperCase() : prefix[0].toUpperCase() + prefix.slice(1)
}

type Props = {
  source?: ComposerSource
  label: string
  model: string
  zh: boolean
  back: () => void
  choose: (model: string) => void
}

export function QuotaModelPicker({ source, label, model, zh, back, choose }: Props) {
  const input = useRef<HTMLInputElement>(null)
  const list = useRef<HTMLDivElement>(null)
  const id = useId()
  const [query, setQuery] = useState('')
  const [tab, setTab] = useState('')
  const [cursor, setCursor] = useState(model)
  const groups = useMemo(() => {
    const catalog = new Map<string, { item: string; search: string }[]>()
    if (!source) return catalog
    for (const item of new Set(source.models)) {
      if (!eligible(source, item)) continue
      const key = family(item, zh)
      if (!catalog.has(key)) catalog.set(key, [])
      catalog.get(key)!.push({ item, search: normalize(item) })
    }
    return catalog
  }, [source, zh])
  const auto = zh ? '自动' : 'Auto'
  const families = Array.from(groups.keys()).filter(key => key !== auto)
  // A long catalog should not lose its most useful filters to one-off provider names.
  const popular = families.length <= 5 ? families : families.filter(key => groups.get(key)!.length > 1).slice(0, 4)
  const tabs = families.length > 1 && popular.length ? ['', ...popular] : []
  const activeTab = tabs.includes(tab) ? tab : ''
  const words = normalize(query).split(' ')
  const matches = Array.from(groups).flatMap(([key, models]) => {
    if (activeTab && key !== activeTab) return []
    const hits = models.filter(row => words.every(word => row.search.includes(word)))
    const heading = !activeTab && groups.size > 1 && groups.size <= 8 ? key : ''
    return hits.map(({ item }, index) => ({ item, heading: index === 0 ? heading : '' }))
  })
  const active = Math.max(0, matches.findIndex(row => row.item === cursor))
  const highlighted = matches[active]?.item
  const title = zh ? '选择模型' : 'Choose model'
  const search = zh ? '搜索模型名称或 ID' : 'Search model name or ID'
  useLayoutEffect(() => { input.current?.focus({ preventScroll: true }) }, [])
  useLayoutEffect(() => {
    if (!active && list.current) list.current.scrollTop = 0
    else list.current?.querySelector('[data-active=true]')?.scrollIntoView?.({ block: 'nearest' })
  }, [active, highlighted, activeTab, query])

  function filter(text: string, group: string) {
    setQuery(text); setTab(group); setCursor(text || group ? '' : model)
    input.current?.focus({ preventScroll: true })
  }
  function navigate(event: KeyboardEvent<HTMLInputElement>) {
    if (event.nativeEvent.isComposing || event.keyCode === 229 || event.altKey || event.ctrlKey || event.metaKey) return
    if (event.key === 'Enter') {
      event.preventDefault()
      if (!event.repeat && highlighted) choose(highlighted)
      return
    }
    const step = event.key === 'ArrowDown' ? 1 : event.key === 'ArrowUp' ? -1 : 0
    if (!step || !matches.length) return
    event.preventDefault()
    setCursor(matches[(active + step + matches.length) % matches.length].item)
  }
  return <>
    <header className="ds-src-head qh-header">
      <button type="button" data-handoff-back aria-label={zh ? '返回' : 'Back'} onClick={back}><ChevronLeft size={19} /></button>
      <strong>{title}</strong>
      <span className="qh-model-owner" title={label}>
        {source && <AgentIcon harnessId={source.harnessId} size={16} />}<span>{label}</span>
      </span>
    </header>
    <div data-order-page="models" className="qh-model-page">
      <div className="qh-search">
        <Search size={16} />
        <input type="text" ref={input} role="combobox" autoComplete="off" spellCheck={false} placeholder={search}
          aria-label={`${label} · ${search}`} aria-controls={id} aria-expanded={true} aria-autocomplete="list"
          aria-activedescendant={highlighted ? `${id}-${active}` : undefined} value={query}
          onChange={event => filter(event.target.value, activeTab)} onKeyDown={navigate} />
        {query && <button type="button" aria-label={zh ? '清空搜索' : 'Clear search'} onClick={() => filter('', activeTab)}><X size={15} /></button>}
      </div>
      <div className="qh-filters" role="group" aria-label={zh ? '模型系列' : 'Model family'}>
        {tabs.map(key => <button key={key} type="button" aria-pressed={key === activeTab}
          onClick={() => filter(query, key)}>{key || (zh ? '全部' : 'All')}</button>)}
        <small role="status">{zh ? `${matches.length} 个模型` : `${matches.length} ${matches.length === 1 ? 'model' : 'models'}`}</small>
      </div>
      <div ref={list} id={id} className="qh-results" role="listbox" aria-label={title}>
        {matches.map(({ item, heading }, i) => <div key={item} role="presentation">
          {heading && <small className="qh-family" aria-hidden="true">{heading}</small>}
          <button type="button" role="option" id={`${id}-${i}`} tabIndex={-1} aria-selected={item === model}
            data-active={active === i} onClick={() => choose(item)}>
            <span>{item}</span>{item === model && <><small>{zh ? '当前' : 'Current'}</small><Check size={15} /></>}
          </button>
        </div>)}
      </div>
      {!matches.length && <div className="ds-src-empty" role="status"><SearchX size={21} />
        {groups.size ? (zh ? '没有匹配的模型' : 'No matching models') : (zh ? '来源已变更，请返回检查。' : 'Source changed. Go back to check it.')}
        {groups.size > 0 && <button type="button" onClick={() => filter('', '')}>{zh ? '清空筛选' : 'Clear filters'}</button>}
      </div>}
    </div>
    <footer className="ds-src-foot qh-foot">
      <div className="qh-keys" aria-hidden="true">
        <span><kbd>↑</kbd> <kbd>↓</kbd> {zh ? '移动' : 'Move'}</span>
        <span><kbd>↵</kbd> {zh ? '选择' : 'Select'}</span><span><kbd>Esc</kbd> {zh ? '返回' : 'Back'}</span>
      </div>
      <button type="button" data-order-cancel onClick={back}>{zh ? '取消' : 'Cancel'}</button>
    </footer>
  </>
}
