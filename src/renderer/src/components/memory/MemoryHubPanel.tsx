import { useEffect, useMemo, useRef, useState } from 'react'
import { ArrowDown, ArrowUp, ArrowUpRight, Check, RefreshCw, Search } from 'lucide-react'
import { defaultMemoryExportFileName } from '@shared/memory-import-export'
import type { CoreMemoryRecordJson as Memory, CoreMemoryDiagnosticsJson as Diagnostics } from '../../agent/kun-contract'
import { loadMemoryHistory } from '../../agent/kun-runtime-memory-lifecycle'
import { MemoryEvidence } from './MemoryEvidence'
import { MemoryHistory } from './MemoryHistory'
import { HubSources } from './HubSources'
import { memoryUseSignals } from '../../../../../kun/src/contracts/memory-patterns'
import { assessRuntimeMemory } from '../../agent/kun-runtime-memory-feedback'
import { getProvider } from '../../agent/registry'
import { entityKeys, hubScopes, indexMemories, isFollowUp, isLesson, lessonInput, matchesMemory,
  personal, portableSelection, scopeId, withinDates, type HubScope, type HubView, type HubIssue, type Lesson } from './hub-model'
import './memory-hub.css'

type Props = {
  t: (key: string) => string; enabled: boolean; workspace: string; records: Memory[]; diagnostics?: Diagnostics
  viewRecord: (record: Memory) => void; refresh: () => Promise<void>; openImport: () => void
  create: (input: NonNullable<ReturnType<typeof lessonInput>>) => Promise<boolean>
  update: (id: string, patch: { expectedRevision: number; tags?: string[]; importance?: number }) => Promise<boolean>
  confirm: (id: string) => Promise<boolean>
  openThread?: (id: string) => Promise<void>
}
const views: HubView[] = ['search', 'links', 'decisions', 'followUp', 'lessons', 'health', 'vault']
const issues: HubIssue[] = ['conflict', 'duplicate', 'noEvidence', 'aging', 'failed', 'missingLink']
const emptyLesson = { when: '', failed: '', solution: '', verify: '' }
const pad = (value: number) => Math.round(value * 100)

export function MemoryHubPanel(props: Props) {
  const { t, records, workspace, enabled } = props
  const scopes = useMemo(() => hubScopes(records, workspace), [records, workspace])
  const [selected, setSelected] = useState(scopeId(personal))
  const target = scopes.get(selected) ?? personal
  if (!enabled) return <p className="text-sm text-ds-muted">{t('memoryContextDisabled')}</p>
  return <div className="memory-hub">
    <div className="hub-row hub-heading">
      <label>{t('hubScope')} <select value={scopeId(target)} onChange={e => setSelected(e.target.value)}>
        {[...scopes].map(([id, scope]) => <option key={id} value={id}>{t('hub_' + scope.scope)}{scope.path ? ` · ${scope.path}` : ''}</option>)}
      </select></label>
      <button type="button" onClick={() => void props.refresh()}><RefreshCw size={14}/>{t('hubRefresh')}</button>
    </div>
    <HubScopePanel key={scopeId(target)} {...props} target={target}/>
  </div>
}

function HubScopePanel({ t, records, diagnostics, target, viewRecord, update, confirm, create, openImport, openThread, refresh }: Props & { target: HubScope }) {
  const [now, setNow] = useState(Date.now)
  const [view, setView] = useState<HubView>('search')
  const [query, setQuery] = useState('')
  const [dates, setDates] = useState({ from: '', to: '' })
  const [visible, setVisible] = useState(20)
  const [issue, setIssue] = useState<HubIssue | 'recent' | ''>('')
  const [entity, setEntity] = useState('')
  const [lesson, setLesson] = useState<Lesson>(emptyLesson)
  const [selected, setSelected] = useState(new Map<string, number>())
  const [busy, setBusy] = useState(false), [notice, setNotice] = useState('')
  const inFlight = useRef(false)
  useEffect(() => {
    const updateTime = () => setNow(Date.now())
    const clock = setInterval(updateTime, 30_000)
    window.addEventListener('focus', updateTime)
    return () => { clearInterval(clock); window.removeEventListener('focus', updateTime) }
  }, [])
  const index = useMemo(() => indexMemories(records, target, now), [records, target, now])
  const trace = diagnostics?.lastRetrieval, shadow = trace?.shadow
  const rankedIds = new Set(trace?.rankings.map(row => row.memoryId))
  const matches = index.active.filter(record => withinDates(record.observedAt ?? record.updatedAt, dates) && matchesMemory(record, query) && (
    view === 'decisions' ? record.type === 'decision' || record.supersedes || record.correctedFrom || record.timelineManaged :
    view === 'followUp' ? isFollowUp(record) :
    view === 'lessons' ? isLesson(record) :
    view === 'links' ? entity ? index.entities.get(entity)?.has(record.id) : entityKeys(record).length || index.related.has(record.id) :
    view === 'health' ? issue === 'recent' ? diagnostics?.lastInjectedIds?.includes(record.id) :
      issue ? index.issues.get(record.id)?.includes(issue) : index.issues.has(record.id) || rankedIds.has(record.id) || diagnostics?.lastInjectedIds?.includes(record.id) : true
  ))
  function changeView(next: HubView) {
    setView(next); setQuery(''); setDates({ from: '', to: '' }); setVisible(20); setEntity(''); setIssue(''); setNotice(''); setSelected(new Map())
  }
  async function perform(operation: () => Promise<boolean | undefined>) {
    if (inFlight.current) return
    inFlight.current = true; setBusy(true); setNotice('')
    try {
      const result = await operation()
      if (result !== undefined) setNotice(t(result ? 'hubDone' : 'hubFailed'))
    } catch { setNotice(t('hubFailed')) }
    finally { inFlight.current = false; setBusy(false) }
  }
  function patch(record: Memory, changes: Pick<Memory, 'importance' | 'tags'>) {
    void perform(() => update(record.id, { ...changes, expectedRevision: record.revision ?? 1 }))
  }
  function adjust(record: Memory, direction: number) {
    const importance = Math.min(100, Math.max(0, pad(record.importance ?? 0.5) + direction * 10)) / 100
    patch(record, { importance })
  }
  function mark(record: Memory) {
    const tags = record.tags ?? []
    patch(record, { tags: isFollowUp(record) ? tags.filter(tag => !isFollowUp({ ...record, tags: [tag] })) : [...tags, 'follow-up'] })
  }
  const saveVault = async () => {
    // A second window or the background reviewer may have changed this selection.
    const fresh = await getProvider().listMemories?.({ all: true, includeDeleted: false })
    if (!fresh) return false
    const markdown = portableSelection(fresh, target, selected)
    if (!markdown || !window.kunGui?.exportMemoryMarkdown) return false
    const result = await window.kunGui.exportMemoryMarkdown({ markdown, defaultFileName: defaultMemoryExportFileName() })
    if (result.ok) setSelected(new Map())
    return result.ok ? true : result.canceled ? undefined : false
  }
  const input = lessonInput(target, lesson, key => t('hubLesson_' + key))
  const existingLesson = input && index.active.some(record => record.content === input.content)
  return <>
    <nav aria-label={t('hubTitle')} className="hub-row hub-nav">
      {views.map(key => <button key={key} type="button" aria-pressed={key === view} onClick={() => changeView(key)}>
        {t('hub_' + key)}{key === 'followUp' && index.active.some(isFollowUp) ? ` · ${index.active.filter(isFollowUp).length}` : ''}
      </button>)}
    </nav>
    <div className="hub-row">
      <label className="hub-search"><Search size={16} aria-hidden="true"/><input type="search" value={query} maxLength={256}
        placeholder={t('hubFind')} aria-label={t('hubFind')} onChange={e => { setQuery(e.target.value); setVisible(20) }}/></label>
      <small>{t('hubRecords')} · {matches.length}/{index.active.length}</small>
    </div>
    <details className="hub-dates" key={view}>
      <summary>{t('hubDates')} {dates.from || dates.to ? ` · ${dates.from} – ${dates.to}` : ''}</summary>
      <div className="hub-row">
        {(['from', 'to'] as const).map(field => <label key={field}>{t(field === 'from' ? 'hubFrom' : 'hubTo')}
          <input type="date" value={dates[field]} onChange={e => { setDates({ ...dates, [field]: e.target.value }); setVisible(20) }}/>
        </label>)}
        <button type="button" onClick={() => setDates({ from: '', to: '' })}>{t('hubResetDates')}</button>
      </div>
      {dates.to && dates.from > dates.to && <p role="alert">{t('hubInvalidDates')}</p>}
    </details>
    {(view === 'search' || view === 'followUp') && <HubSources workspace={target.path} dates={dates} openThread={openThread} query={query} t={t} followUp={view === 'followUp'} />}
    {view === 'links' && <section>
      <p>{t('hubLinksHint')}</p>
      <select value={entity} aria-label={t('hub_links')} onChange={event => { setEntity(event.target.value); setVisible(20) }}>
        <option value="">{t('hubAllLinks')}</option>
        {[...index.entities].map(([name, ids]) => <option key={name} value={name}>{name} · {ids.size}</option>)}
      </select>
    </section>}
    {view === 'decisions' && <p>{t('hubDecisionsHint')}</p>}
    {view === 'followUp' && <p>{t('hubFollowUpHint')}</p>}
    {view === 'lessons' && <details className="hub-box">
      <summary>{t('hubNewLesson')}</summary><p>{t('hubLessonHint')}</p>
      <form onSubmit={event => {
        event.preventDefault()
        if (!input || existingLesson) return
        void perform(async () => {
          const ok = await create(input)
          if (ok) { setLesson(emptyLesson); setQuery('') }
          return ok
        })
      }}>
        {(Object.keys(emptyLesson) as (keyof Lesson)[]).map(field => <label key={field}>
          {t('hubLesson_' + field)}<textarea value={lesson[field]} disabled={busy} maxLength={1000} rows={2} required={field !== 'failed'}
            onChange={e => setLesson({ ...lesson, [field]: e.target.value })} />
        </label>)}
        <button type="submit" className="hub-primary" disabled={busy || !input || existingLesson}>{existingLesson ? t('hub_duplicate') : t('hubSaveLesson')}</button>
      </form>
    </details>}
    {view === 'health' && <section className="hub-box">
      <p>{t('hubHealthHint')} · {t('hubInactive')} {index.inactive}</p>
      <div className="hub-row">
        {issues.map(key => <button key={key} type="button" aria-pressed={issue === key}
          onClick={() => { setIssue(issue === key ? '' : key); setVisible(20) }}>
          {t('hub_' + key)} · {[...index.issues.values()].filter(flags => flags.includes(key)).length}
        </button>)}
        <button type="button" aria-pressed={issue === 'recent'} onClick={() => setIssue(issue === 'recent' ? '' : 'recent')}>{t('hubRecent')}</button>
      </div>
      {trace && <div className="hub-stats">
        <b>{t('hubLastTurn')} · {new Date(trace.timestamp).toLocaleString()}</b>
        <p>{trace.mode} · {trace.selectedIds.length}/{trace.candidateCount} {t('hubChosen')} · {trace.selectedCharacters}/{trace.promptCharacterBudget} {t('hubChars')} · {t('hubTruncated')} {trace.truncatedIds.length}</p>
        <p>{t('hubFiltered')} · {trace.filtered.scope} / {trace.filtered.lifecycle} / {trace.filtered.irrelevant} / {trace.filtered.conflicting ?? 0}</p>
        {shadow && <p>{t('hubShadow')} · {shadow.compared} → {shadow.selected} · {t('hubOverlap')} {shadow.overlap} · {t('hubAdditional')} {shadow.additional ?? 0} · {t(shadow.topChanged ? 'hubFirstChanged' : 'hubFirstSame')} · {shadow.characters} {t('hubChars')} · {shadow.elapsedMs} ms</p>}
      </div>}
    </section>}
    {view === 'vault' && <section className="hub-box">
      <p>{t('hubVaultHint')}</p>
      <div className="hub-row">
        <button type="button" onClick={openImport}>{t('memoryImport')}</button>
        <button type="button" disabled={busy || !selected.size} onClick={() => setSelected(new Map())}>{t('hubClear')}</button>
        <button type="button" className="hub-primary" disabled={busy || !selected.size} onClick={() => void perform(saveVault)}>{t('hubSaveVault')} · {selected.size}</button>
      </div>
    </section>}
    {notice && <p role="status">{notice}</p>}
    {!matches.length && <p className="hub-empty">{t('hubEmpty')}</p>}
    <div className={view === 'decisions' ? 'hub-timeline' : ''}>
      {matches.slice(0, visible).map(record => {
        const flags = index.issues.get(record.id)
        const entities = entityKeys(record)
        const ranking = trace?.rankings.find(r => r.memoryId === record.id)
        const events = diagnostics?.recentFeedback?.find(row => row.memoryId === record.id)
        const date = record.observedAt ?? record.updatedAt
        const previous = view === 'decisions' ? index.predecessors(record) : []
        return <article key={`${record.id}:${record.revision}:${view}`}>
          <div className="hub-row">
            {view === 'vault' && <label><input type="checkbox" disabled={busy} checked={selected.get(record.id) === (record.revision ?? 1)} onChange={event => {
              const next = new Map(selected)
              if (event.target.checked) next.set(record.id, record.revision ?? 1); else next.delete(record.id)
              setSelected(next)
            }}/>{t('hubSelect')}</label>}
            <small><time dateTime={date}>{new Date(date).toLocaleDateString()}</time> · {record.type ?? 'fact'} · v{record.revision ?? 1}</small>
            {isFollowUp(record) && <span className="hub-tag">{t('hub_followUp')}</span>}
            {flags?.filter(f => view === 'health' || f === 'conflict' || f === 'failed').map(f => <span key={f} className="hub-tag">{t('hub_' + f)}</span>)}
          </div>
          <p className="hub-content">{record.content}</p>
          {!!entities.length && <div className="hub-row">{entities.map(name => <button type="button" key={name}
            onClick={() => { changeView('links'); setEntity(name) }}>{name} · {index.entities.get(name)?.size}</button>)}</div>}
          {view === 'links' && [...index.related.get(record.id) ?? []].map(id => <button type="button" key={id}
            onClick={() => viewRecord(index.byId.get(id)!)}>{t('hubRelated')} · {index.byId.get(id)?.content.slice(0, 60)}</button>)}
          {!!previous.length && <details><summary>{t('hubPrevious')} · {previous.length}</summary>
            {previous.map(prior => <div key={prior.id}>
              <small>{new Date(prior.observedAt ?? prior.updatedAt).toLocaleDateString()}</small>
              <p>{prior.content}</p><MemoryEvidence sources={prior.sources} consolidation={prior.consolidation}/>
            </div>)}
          </details>}
          {view === 'decisions' && <MemoryHistory content={record.content} busy={busy} loadHistory={() => loadMemoryHistory(record)} />}
          {view !== 'vault' && <MemoryEvidence sources={record.sources} consolidation={record.consolidation}/>}
          {view === 'health' && <div className="hub-stats">
            {ranking && <p>{t(ranking.selected ? 'hubRecent' : 'hubExcluded')} · {ranking.channel} · {t('hubScore')} {pad(ranking.features.lexical)} / {pad(ranking.features.concept ?? 0)} / {pad(ranking.features.finalScore)}</p>}
            {trace?.excludedByPromptBudget.includes(record.id) && <p>{t('hubBudget')}</p>}
            {events && <p>{t('hubEvents')} · {events.retrieved} / {events.confirmed} / {events.corrected}</p>}
            {diagnostics?.feedback?.enabled && diagnostics.feedback.state === 'ready' && trace && ranking?.selected &&
              ranking.revision === (record.revision ?? 1) && diagnostics.lastInjectedIds?.includes(record.id) &&
              <details><summary>{t('hubAssess')}</summary><p>{t('hubAssessHint')}</p>
                <div className="hub-row">{memoryUseSignals.map(signal => <button type="button" key={signal} disabled={busy}
                  onClick={() => void perform(async () => {
                    const ok = await assessRuntimeMemory(record, trace.timestamp, signal)
                    if (ok) await refresh()
                    return ok
                  })}>{t('hubSignal_' + signal)} · {events?.signals?.[signal] ?? 0}</button>)}</div>
              </details>}
            <div className="hub-row">
              <span>{t('hubPriority')} {pad(record.importance ?? 0.5)}%</span>
              <button type="button" disabled={busy || record.importance === 1} onClick={() => adjust(record, 1)}><ArrowUp size={14}/>{t('hubHelpful')}</button>
              <button type="button" disabled={busy || record.importance === 0} onClick={() => adjust(record, -1)}><ArrowDown size={14}/>{t('hubLess')}</button>
              {diagnostics?.feedback?.enabled && <button type="button" disabled={busy} onClick={() => void perform(() => confirm(record.id))}><Check size={14}/>{t('hubConfirm')}</button>}
            </div>
          </div>}
          <div className="hub-row">
            <button type="button" onClick={() => viewRecord(record)}>{t('hubInspect')}<ArrowUpRight size={14}/></button>
            {view !== 'vault' && <button type="button" disabled={busy} onClick={() => mark(record)}>{t(isFollowUp(record) ? 'hubFinish' : 'hubMark')}</button>}
          </div>
        </article>
      })}
    </div>
    {matches.length > visible && <button type="button" onClick={() => setVisible(n => n + 20)}>{t('hubMore')}</button>}
  </>
}
