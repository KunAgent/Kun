import { useCallback, useEffect, useRef, useState } from 'react'
import { useCodexReferenceState } from '../../history-reference/codex-reference-state'
import { openDockedDailyNotes } from '../../daily-notes/dock-state'
import { searchHubSources, snapshotHits, sourceLabel, type HubSource, type HubHit } from './hub-sources'

import { withinDates, type HubDates } from './hub-model'

type Props = { workspace: string; query: string; dates: HubDates; followUp: boolean; t: (key: string) => string; openThread?: (id: string) => Promise<void> }

/** A changed provider grant unmounts the entire result set synchronously. Never retain hits in a store. */
export function HubSources(props: Props) {
  const { enabled, claudeEnabled, opencodeEnabled, revision } = useCodexReferenceState()
  if (typeof window === 'undefined' || !window.kunGui || window.kunGui.isRemoteWeb) return null
  const available: HubSource[] = []
  if (props.workspace) available.push('kun')
  if (props.workspace && !props.followUp) {
    if (enabled === true) available.push('codex')
    if (claudeEnabled) available.push('claude-code')
    if (opencodeEnabled) available.push('opencode')
  } else if (!props.workspace && window.kunGui.dailyNotes) available.push('notes')
  if (props.followUp && !available.length) return null
  return <SourcePane key={JSON.stringify([revision, available, props.workspace, props.followUp])} {...props} available={available} />
}

function SourcePane({ workspace, query, followUp, t, available, openThread, dates }: Props & { available: HubSource[] }) {
  const [checked, setChecked] = useState<HubSource[]>(followUp ? available : [])
  const [failedToOpen, setFailedToOpen] = useState(false)
  const [file, setFile] = useState<File>()
  const [result, setResult] = useState<{ query: string; hits: HubHit[]; partial: string[] }>()
  const [pending, setPending] = useState(false)
  const controller = useRef<AbortController | null>(null)
  const input = useRef<HTMLInputElement>(null)
  const clear = useCallback(() => {
    controller.current?.abort(); controller.current = null
    setResult(undefined); setPending(false); setFailedToOpen(false)
  }, [])
  useEffect(() => { clear(); return () => controller.current?.abort() }, [clear, query])
  useEffect(() => {
    if (!available.includes('notes')) return
    const bridge = window.kunGui.dailyNotes
    const removed = bridge?.onCloudScopeChanged?.(clear)
    const changed = bridge?.onExternalChange?.(clear)
    return () => { removed?.(); changed?.() }
  }, [clear, workspace])
  const label = (source: HubSource) => source === 'notes' ? t('hubNotes') : sourceLabel[source]
  async function run() {
    clear()
    const request = new AbortController()
    controller.current = request
    setPending(true)
    const hits: HubHit[] = [], partial: string[] = []
    try {
      const remote = await searchHubSources(checked, workspace, query, request.signal, followUp)
      hits.push(...remote.items); partial.push(...remote.incomplete.map(label))
      if (file) {
        if (file.size > 2_000_000) throw new Error('snapshot too large')
        hits.push(...snapshotHits(await file.text(), file.name, query))
      }
    } catch { partial.push(file?.name ?? t('hubSources')) }
    if (request.signal.aborted) return
    setResult({ query, hits: hits.sort((a, b) => b.date.localeCompare(a.date)), partial }); setPending(false); controller.current = null
  }
  const visible = result?.query === query ? { ...result, hits: result.hits.filter(hit => withinDates(hit.date, dates)) } : undefined
  return <section className="hub-sources" aria-label={t('hubSources')}>
    <strong>{followUp ? (workspace ? 'Kun' : t('hubNotes')) : t('hubSources')}</strong>
    <p>{workspace ? t(followUp ? 'hubThreadHint' : 'hubScopeSearch') : t('hubNotesHint')}</p>
    {!followUp && <div className="hub-row">
      {available.map(source => <label key={source}><input type="checkbox" checked={checked.includes(source)}
        onChange={event => { clear(); setChecked(event.target.checked ? [...checked, source] : checked.filter(s => s !== source)) }} /> {label(source)}</label>)}
      <label className="hub-file">{t('hubSnapshot')}<input type="file" ref={input} accept=".txt,.md,.jsonl"
        onChange={event => { clear(); setFile(event.currentTarget.files?.[0]) }} /></label>
      {file && <button type="button" onClick={() => { clear(); setFile(undefined); if (input.current) input.current.value = '' }}>{t('hubRemove')}</button>}
    </div>}
    {!followUp && <small>{t('hubSnapshotHint')}</small>}
    <div className="hub-row">
      <button type="button" className="hub-primary" disabled={pending || !followUp && (!query.trim() || !checked.length && !file)}
        onClick={() => void run()}>{pending ? t('hubLoading') : followUp ? t('hubReadTasks') : t('hubSearchSources')}</button>
      {(pending || visible) && <button type="button" onClick={clear}>{t('hubClear')}</button>}
      {visible && <span role="status">{t('hubHits')} · {visible.hits.length}</span>}
    </div>
    {!!visible?.partial.length && <p role="alert">{t('hubPartial')} {visible.partial.join(', ')}</p>}
    {failedToOpen && <p role="alert">{t('hubOpenFailed')}</p>}
    {!!visible?.hits.length && <div className="hub-hit-list">{visible.hits.map((hit, i) => <article key={i}>
      <small>{hit.day ? t('hubNotes') : hit.source} · {hit.title} · {hit.locator}</small>
      <p>{hit.kind && <b>{t('hubItem_' + hit.kind)} · </b>}{hit.text}</p>
      {hit.threadId && openThread && <button type="button" onClick={() => {
        setFailedToOpen(false)
        void openThread(hit.threadId!).catch(() => setFailedToOpen(true))
      }}>{t('hubOpenThread')}</button>}
      {hit.day ? <button type="button" onClick={() => openDockedDailyNotes({ day: hit.day, viewMode: 'page' })}>{t('hubOpenDay')}</button> : <small>{hit.date}</small>}
    </article>)}</div>}
  </section>
}
