import { useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import type { WatchCandidate, WatchCommand, WatchTarget } from '@shared/rooms-api'
import { defaultManagedUntil, defaultWatchUntil, watchStateLabel, type WatchIntent } from './session-watch'
import { roomRequestId } from './rooms-client'
import { Deadline, validUntil } from './SessionWatchSettings'

type Selection = Extract<WatchCommand, { action: 'start' }>['selections'][number]
const targets: WatchTarget[] = ['auto', 'inspect', 'notify', 'design', 'review', 'verify']
// A batch has one deadline; don't silently extend a non-managed selection.
const managedOnly = (items: Selection[]) => items.every(item => item.target === 'auto')
const matches = (c: WatchCandidate, s: Selection) => c.threadId === s.threadId && c.turnId === s.turnId && (!c.observeOnly || s.target === 'notify')

export function SessionWatchSetup({ candidates, threadId, draft, limit, onStart, onCancel }: {
  candidates: WatchCandidate[]; limit: number; threadId?: string; draft?: WatchIntent['draft']
  onStart: (command: WatchCommand) => void; onCancel: () => void
}) {
  const { t } = useTranslation('common')
  const [until, setUntil] = useState(() => draft?.until ?? defaultManagedUntil())
  const explicitDeadline = useRef(!!draft)
  // Switching modes or filtering must not silently drop a personal review requirement.
  const reviewByTurn = useRef(new Map<string, boolean>())
  const [autoAnswer, setAnswer] = useState(false)
  const [autoRevise, setRevise] = useState(false)
  const [confirmed, setConfirmed] = useState(false)
  const last = useRef<{ fingerprint: string; id: string } | null>(null)
  const focus = candidates.find(c => c.threadId === threadId)
  const ambiguous = draft?.ambiguous || draft?.pick === 'one'
  // Keep the original turn even after refresh; a new turn needs a new selection.
  const [selected, setSelected] = useState<Selection[]>(() => {
    if (draft) return ambiguous || draft.pick ? [] : draft.selections
    if (!limit || !focus || focus.observeOnly) return []
    return [{ threadId: focus.threadId, turnId: focus.turnId, target: 'auto' }]
  })
  const snapshot = JSON.stringify([selected, until, autoAnswer, autoRevise, confirmed])
  const initial = useRef(snapshot)
  const [query, setQuery] = useState('')
  const stale = selected.filter(s => !candidates.some(c => matches(c, s)))
  const visible = draft ? draft.selections.flatMap(s => candidates.filter(c => matches(c, s))) : candidates
  const filtered = visible.filter(c => `${c.title} ${c.workspace} ${c.requirement}`.toLowerCase().includes(query.trim().toLowerCase()))
  const change = (id: string, selection?: Selection) => {
    const next = ambiguous ? [] : selected.filter(item => item.threadId !== id)
    if (selection) next.push(selection)
    if (!explicitDeadline.current && managedOnly(next) !== managedOnly(selected)) {
      setUntil(managedOnly(next) ? defaultManagedUntil() : defaultWatchUntil())
    }
    setSelected(next)
    setConfirmed(false)
    setAnswer(false)
    setRevise(false)
  }
  const canAnswer = !selected.some(s => s.target === 'auto' || s.target === 'inspect') && selected.some(s => s.target !== 'notify')
  const canRevise = selected.some(s => s.target === 'design' || s.target === 'review')
  const verify = selected.some(s => s.target === 'verify')
  const ready = !stale.length && validUntil(until) && selected.length > 0 && selected.length <= limit && (!verify || confirmed)
  const submit = () => {
    if (!ready || !validUntil(until)) return
    const plan = { until: new Date(until).toISOString(), selections: selected, autoAnswer: canAnswer && autoAnswer, autoRevise: canRevise && autoRevise }
    const fingerprint = JSON.stringify(plan)
    if (last.current?.fingerprint !== fingerprint) last.current = { fingerprint, id: roomRequestId() }
    onStart({ action: 'start', clientRequestId: last.current.id, ...plan })
  }
  return <section className="sw-setup sw-stack" data-unsaved={initial.current !== snapshot}>
    <h3>{t(draft && !draft.pick ? 'watch.confirmBatch' : 'watch.heading')}</h3>
    <p>{t(draft?.pick === 'one' ? 'watch.pickOne' : draft?.ambiguous ? 'watch.ambiguous' : 'watch.intro')}</p>
    {threadId && !focus && <p role="status">{t('watch.missing')}</p>}
    {focus?.observeOnly && <p className="sw-note">{t('watch.restricted')}</p>}
    {stale.map(s => <div key={s.threadId} className="sw-row sw-between" role="alert">
      <span>{candidates.find(c => c.threadId === s.threadId)?.title ?? s.threadId} · {t('watch.stale')}</span>
      <button type="button" onClick={() => change(s.threadId)}>{t('watch.remove')}</button>
    </div>)}
    {ambiguous && visible.length < draft.selections.length && <p role="status">{t('watch.stale')}</p>}
    {!limit ? <p className="sw-note">{t('watch.full')}</p> : !visible.length ? <p className="sw-note">{t('watch.none')}</p> : <>
      {(visible.length > 4 || query) && <input type="search" aria-label={t('watch.search')} placeholder={t('watch.search')}
        value={query} onChange={event => setQuery(event.target.value)} />}
      {!filtered.length && <small role="status">{t('watch.noMatch')}</small>}
      {query && selected.length > 0 && <small>{selected.map(s => candidates.find(c => matches(c, s))?.title ?? s.threadId).join(' · ')}</small>}
      <div className="sw-card sw-options">
        {filtered.map(c => {
          const current = selected.find(item => matches(c, item))
          const planned = draft?.selections.find(s => matches(c, s))
          const target = current?.target ?? planned?.target ?? (c.observeOnly ? 'notify' : 'auto')
          const turnKey = JSON.stringify([c.threadId, c.turnId])
          const select = (value?: WatchTarget) => {
            const review = reviewByTurn.current.get(turnKey) ?? planned?.requireReview
            change(c.threadId, value && { threadId: c.threadId, turnId: c.turnId, target: value,
              ...(value === 'auto' && review ? { requireReview: true } : {}) })
          }
          return <div className="sw-choice" key={c.threadId} data-selected={!!current}>
            <label><input type={ambiguous ? 'radio' : 'checkbox'} name="watch-session" checked={!!current}
              disabled={!current && !ambiguous && (selected.length >= limit || stale.some(s => s.threadId === c.threadId))}
              onChange={e => select(e.target.checked ? target : undefined)} />
              <span><b>{c.title}</b><small>{c.workspace} · {watchStateLabel(c.state)}</small><span className="sw-text">{c.requirement}</span></span>
            </label>
            <div><select aria-label={`${t('watch.target')}: ${c.title}`} value={target} disabled={!current || c.observeOnly}
              onChange={e => select(e.target.value as WatchTarget)}>
              {(c.observeOnly ? ['notify'] : targets).map(value => <option key={value} value={value}>{t(`watch.targets.${value}`)}</option>)}
            </select>{c.observeOnly && c.observeReason ? <small>{t(`watch.restrictions.${c.observeReason}`)}</small>
              : (current || c.observeOnly || draft) && <small>{t(`watch.rules.${target}`)}</small>}
              {current?.target === 'auto' && <label className="sw-personal-review">
                <input type="checkbox" checked={!!current.requireReview} aria-label={`${t('watch.requireReview')}: ${c.title}`}
                  onChange={e => {
                    const checked = e.target.checked
                    reviewByTurn.current.set(turnKey, checked)
                    setSelected(items => items.map(item => item === current ? {
                      threadId: c.threadId, turnId: c.turnId, target: 'auto', ...(checked ? { requireReview: true } : {})
                    } : item))
                  }} />{t('watch.requireReview')}
              </label>}
            </div>
          </div>
        })}
      </div>
      {(canAnswer || canRevise) && <div className="sw-stack sw-prefs">
        {canAnswer && <label><input type="checkbox" checked={autoAnswer} onChange={e => setAnswer(e.target.checked)} />{t('watch.autoAnswer')}</label>}
        {canRevise && <label><input type="checkbox" checked={autoRevise} onChange={e => setRevise(e.target.checked)} />{t('watch.autoRevise')}</label>}
      </div>}
      <Deadline until={until} change={time => { explicitDeadline.current = true; setUntil(time) }} />
      {verify && <label className="sw-note"><input type="checkbox" checked={confirmed} onChange={e => setConfirmed(e.target.checked)} />{t('watch.verifyConsent')}</label>}
      <small>{t('watch.limits')}</small>
    </>}
    <footer className="sw-row"><span>{t('watch.count', { count: selected.length, limit: ambiguous ? Math.min(1, limit) : limit })}</span>
      <button type="button" onClick={onCancel}>{t('roomsCancel')}</button>
      <button type="button" className="sw-primary" disabled={!ready} onClick={submit}>{t('watch.start', { count: selected.length })}</button>
    </footer>
  </section>
}
