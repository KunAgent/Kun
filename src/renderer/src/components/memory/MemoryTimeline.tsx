import { useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { diffLines } from 'diff'
import { allowsTimelineConsolidation, isHiddenProposal } from '../../../../../kun/src/memory/memory-timeline-policy'
import type { CoreMemoryRecordJson } from '../../agent/kun-contract'
import {
  availableTimelineEntries, requestMemoryTimeline, type MemoryChange, type MemoryTimelineEntry,
  type MemoryTimelineProposal, type MemoryTimelineResult
} from '../../agent/kun-runtime-memory-timeline'
import './memory-timeline.css'

type Request = Parameters<typeof requestMemoryTimeline>[1]
type Intent = { action: 'commit'; change: MemoryChange; reason: string } | { action: 'accept' | 'reject'; proposalId: string }
const dateTime = (value: string) => new Date(value).toLocaleString()
const zone = Intl.DateTimeFormat().resolvedOptions().timeZone
const localInput = (value: string) => {
  const date = new Date(value)
  return new Date(date.getTime() - date.getTimezoneOffset() * 60000).toISOString().slice(0, 23)
}
function instant(value: string) {
  if (!value) return undefined
  const date = new Date(value)
  // Do not silently move a nonexistent local time through a DST transition.
  if (!Number.isFinite(date.getTime()) || !localInput(value).startsWith(value)) throw new RangeError()
  return date.toISOString()
}

export function canUseTimeline(record: CoreMemoryRecordJson) {
  return !record.timelineBodyUnavailable && !record.deletedAt && !record.disabledAt && !record.supersededAt && record.authority !== 'directive' &&
    !('agentContext' in record && record.agentContext) && allowsTimelineConsolidation(record) &&
    !record.expiresAt && !record.validFrom && !record.validTo &&
    record.content.length <= 32000 && !!record.content.trim() && Number.isFinite(Date.parse(record.updatedAt))
}

function Proposal({ item, data, decide }: {
  item: MemoryTimelineProposal; data: MemoryTimelineResult; decide: (intent: Intent) => void
}) {
  const { t } = useTranslation('common')
  if (isHiddenProposal(item)) return <section className="memory-history-version">
    <strong>{t('mtHiddenProposal', { id: item.id })}</strong>
    <p className="rooms-run-note">{t('mtBase', { base: item.base, current: data.revision })} · {dateTime(item.recordedAt)}</p>
    <div className="agent-memory-actions">
      <button type="button" onClick={() => decide({ action: 'reject', proposalId: item.id })}>{t('mtReject')}</button>
    </div>
  </section>
  const change = item.change
  const target = 'target' in change ? data.entries.find(entry => entry.revision === change.target) : undefined
  const retired = 'target' in change && !availableTimelineEntries(data.entries).has(change.target)
  const from = 'effectiveFrom' in change ? change.effectiveFrom : undefined
  const to = 'effectiveTo' in change ? change.effectiveTo ?? target?.effectiveTo : undefined
  const content = 'content' in change ? change.content ?? target?.content : target?.content
  return <section className="memory-history-version">
    <strong>{t('mt_' + change.kind)}{target ? ` · #${target.revision}` : ''}</strong>
    <p className="rooms-run-note">{t('mtBase', { base: item.base, current: data.revision })} · {dateTime(item.recordedAt)}</p>
    {retired ? <p>{t('mtRetiredTarget')}</p> :
      item.source === 'stale' || data.entries.at(-1)!.revision > item.base ? <p>{t('mtStale')}</p> : null}
    <p>{item.reason}</p>
    <p>{from ? dateTime(from) : t('mtNow')}{to ? ` → ${dateTime(to)}` : ''}</p>
    {content && change.kind !== 'cancel' ? <pre className="memory-diff">{diffLines(data.content ?? '', content).map((part, i) =>
      <span key={i} className={part.added ? 'memory-diff-added' : part.removed ? 'memory-diff-removed' : undefined}>
        {part.added ? '+ ' : part.removed ? '− ' : '  '}{part.value}
      </span>)}</pre> : <pre className="memory-diff">{content}</pre>}
    <div className="agent-memory-actions">
      {!retired && <button type="button" onClick={() => decide({ action: 'accept', proposalId: item.id })}>{t('mtAccept')}</button>}
      <button type="button" onClick={() => decide({ action: 'reject', proposalId: item.id })}>{t('mtReject')}</button>
    </div>
  </section>
}

function ChangeEditor({ data, submit }: { data: MemoryTimelineResult; submit: (intent: Intent) => void }) {
  const { t } = useTranslation('common')
  const [kind, setKind] = useState<MemoryChange['kind']>('set')
  const [target, setTarget] = useState<MemoryTimelineEntry>()
  const [content, setContent] = useState(''), [reason, setReason] = useState('')
  const [from, setFrom] = useState(''), [to, setTo] = useState(''), [invalid, setInvalid] = useState(false)
  const active = availableTimelineEntries(data.entries)
  const targeted = kind === 'correct' || kind === 'cancel' || kind === 'revert'
  const editable = kind !== 'cancel' && kind !== 'revert'
  const range = kind === 'override' || (kind === 'correct' && !!target?.effectiveTo)
  // Withdrawing an existing plan needs its ID and dates, never a copy of its text.
  const candidates = data.entries.filter(e => kind === 'revert' ? !!e.content :
    e.kind !== 'base' && active.has(e.revision) && (kind === 'cancel' || !!e.content))
  const choose = (entry?: MemoryTimelineEntry) => {
    setTarget(entry); setInvalid(false); setContent(entry?.content ?? '')
    setFrom(entry ? localInput(entry.effectiveFrom) : ''); setTo(entry?.effectiveTo ? localInput(entry.effectiveTo) : '')
  }
  function save() {
    setInvalid(false)
    let change: MemoryChange
    if (kind === 'revert' || kind === 'cancel') {
      if (!target) return
      change = { kind, target: target.revision }
    } else {
      try {
        const start = kind === 'correct' && target && from === localInput(target.effectiveFrom) ? target.effectiveFrom : instant(from)
        const end = range ? (target?.effectiveTo && to === localInput(target.effectiveTo) ? target.effectiveTo : instant(to)) : undefined
        if ((kind !== 'set' && !start) || (range && (!end || !start || end <= start)) ||
          (start && start < data.entries[0].effectiveFrom)) return setInvalid(true)
        if (kind === 'correct') change = { kind, target: target!.revision, effectiveFrom: start!, effectiveTo: end,
          ...(content === target!.content ? {} : { content }) }
        else if (kind === 'override') change = { kind, content, effectiveFrom: start!, effectiveTo: end! }
        else change = { kind, content, effectiveFrom: start }
      } catch { return setInvalid(true) }
    }
    submit({ action: 'commit', change, reason: reason.trim() })
  }
  return <details className="memory-history-version"><summary>{t('mtEdit')}</summary>
    <p className="rooms-run-note">{t('mtEditHint', { date: dateTime(data.entries[0].effectiveFrom), zone })}</p>
    <label>{t('mtKind')}<select value={kind} onChange={e => { setKind(e.target.value as MemoryChange['kind']); choose() }}>
      {['set', 'override', 'correct', 'cancel', 'revert'].map(value => <option key={value} value={value}>{t('mt_' + value)}</option>)}
    </select></label>
    {targeted ? <label>{t('mtTarget')}<select value={target?.revision ?? ''} onChange={e => choose(candidates.find(item => item.revision === Number(e.target.value)))}>
      <option value="">{t(candidates.length ? 'mtChoose' : 'mtNoTargets')}</option>
      {candidates.map(item => <option key={item.revision} value={item.revision}>#{item.revision} · {dateTime(item.effectiveFrom)} · {item.content?.slice(0, 64) ?? t('mtHiddenEntry')}</option>)}
    </select></label> : null}
    {editable ? <>
      <div className="memory-time-fields">
        <label>{t(kind === 'set' ? 'mtStartOptional' : 'mtStart')}<input type="datetime-local" step="any" value={from} onChange={e => setFrom(e.target.value)} /></label>
        {range ? <label>{t('mtEnd')}<input type="datetime-local" step="any" value={to} onChange={e => setTo(e.target.value)} /></label> : null}
      </div>
      <label>{t('mtBody')}<textarea rows={3} value={content} maxLength={32000} onChange={e => setContent(e.target.value)} /></label>
    </> : target ? <pre className="memory-diff">{target.content}</pre> : null}
    <label>{t('mtReason')}<input value={reason} maxLength={512} onChange={e => setReason(e.target.value)} /></label>
    {invalid ? <p role="alert">{t('mtInvalid')}</p> : null}
    <div className="agent-memory-actions"><button type="button" onClick={save}
      disabled={!reason.trim() || (targeted && !target) || (editable && !content.trim())}>{t('mtCommit')}</button></div>
  </details>
}

export function MemoryTimeline({ record, busy, onChanged }: { record: CoreMemoryRecordJson; busy: boolean; onChanged: () => void }) {
  const { t } = useTranslation('common')
  const [data, setData] = useState<MemoryTimelineResult>()
  const [effective, setEffective] = useState(''), [known, setKnown] = useState('')
  const [loading, setLoading] = useState(false), [error, setError] = useState('')
  const [historical, setHistorical] = useState(false), [pending, setPending] = useState(false)
  const alive = useRef(true), lock = useRef(false)
  const retry = useRef<{ fingerprint: string; id: string } | null>(null)
  useEffect(() => { alive.current = true; return () => { alive.current = false } }, [])
  async function run(request: Request) {
    if (lock.current || busy) return
    lock.current = true; setLoading(true); setError('')
    try {
      const result = await requestMemoryTimeline(record, request)
      if (!alive.current) return
      retry.current = null
      setData(result)
      setHistorical(request.action === 'query' && !!(request.effectiveAt || request.knownAt))
      if (request.action !== 'query') {
        if (result.outcome === 'pending' || result.proposals.some(p => p.id === request.operationId)) setPending(true)
        else onChanged()
      }
    } catch {
      if (alive.current) { setError(t('mtError')); setData(undefined) }
    } finally { lock.current = false; if (alive.current) setLoading(false) }
  }
  function submit(intent: Intent) {
    if (!data || historical || pending) return
    const fingerprint = JSON.stringify([intent, data.revision])
    if (retry.current?.fingerprint !== fingerprint) retry.current = { fingerprint, id: crypto.randomUUID() }
    void run({ ...intent, expectedRevision: data.revision, operationId: retry.current.id })
  }
  function query() {
    try { void run({ action: 'query', effectiveAt: instant(effective), knownAt: instant(known) }) }
    catch { setError(t('mtInvalid')) }
  }
  return <details className="memory-history memory-timeline" onToggle={e => {
    if (e.currentTarget.open && !pending) query()
  }}>
    <summary>{t('mtTitle')}{record.timelinePending ? ` · ${t('mtPending')} (${record.timelinePending})` : ''}</summary>
    <p className="rooms-run-note">{t('mtHint', { zone })}</p>
    {loading ? <p role="status">{t('roomsLoading')}</p> : null}
    {error ? <p role="alert">{error}</p> : null}
    {pending ? <p role="status">{t('mtSavedPending')} <button type="button" onClick={onChanged}>{t('memoryReload')}</button></p> : null}
    <fieldset disabled={busy || loading || pending}>
      <div className="memory-time-fields">
        <label>{t('mtEffective')}<input type="datetime-local" step="any" value={effective} onChange={e => setEffective(e.target.value)} /></label>
        <label>{t('mtKnown')}<input type="datetime-local" step="any" value={known} onChange={e => setKnown(e.target.value)} /></label>
      </div>
      <div className="agent-memory-actions">
        <button type="button" onClick={query}>{t('mtQuery')}</button>
        <button type="button" onClick={() => { setEffective(''); setKnown(''); void run({ action: 'query' }) }}>{t('mtCurrent')}</button>
      </div>
      {data ? <>
        <section className="memory-history-version" aria-live="polite">
          <strong>{t('mt_' + data.status)}{data.selectedRevision ? ` · #${data.selectedRevision}` : ''}</strong>
          <p className="rooms-run-note">{t('mtEffective')}: {dateTime(data.effectiveAt)} · {t('mtKnown')}: {dateTime(data.knownAt)}</p>
          {data.content ? <pre className="memory-diff">{data.content}</pre> : null}
        </section>
        {historical || !data.entries.length ? <p className="rooms-run-note">{t('mtReadOnly')}</p> : <>
          {!data.managed ? <p className="rooms-run-note">{t('mtActivate')}</p> : null}
          {data.proposals.length ? <strong>{t('mtPending')} ({data.proposals.length})</strong> : null}
          {data.proposals.map(item => <Proposal key={item.id} item={item} data={data} decide={submit} />)}
          <ChangeEditor key={`${data.revision}:${data.entries.filter(e => !e.content).map(e => e.revision).join(',')}`}
            data={data} submit={submit} />
        </>}
        <strong>{t('mtEntries')} ({data.entries.length})</strong>
        {data.entries.slice().reverse().map(item => <details key={item.revision} className="memory-history-version">
          <summary>#{item.revision} · {t('mt_' + item.kind)} · {dateTime(item.effectiveFrom)}{item.effectiveTo ? ` → ${dateTime(item.effectiveTo)}` : ''}</summary>
          <p className="rooms-run-note">{t('mtRecorded')}: {dateTime(item.recordedAt)} · {t('mtSource_' + item.source)}
            {item.parent ? ` · ${t('mtParent')} #${item.parent}` : ''}{item.target ? ` · ${t('mtTarget')} #${item.target}` : ''}</p>
          {!item.content && item.kind !== 'cancel' ? <p>{t('mtHiddenEntry')}</p> :
            item.source === 'user' || item.source === 'approved-proposal' ? <p>{item.reason}</p> : null}
          {item.content ? <pre className="memory-diff">{item.content}</pre> : null}
        </details>)}
      </> : null}
    </fieldset>
  </details>
}
