import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { ArrowLeft, ArrowUpRight, Check, CircleCheck, CircleHelp, CircleMinus, Clock, ListChecks, Pause, RotateCw, Settings2 } from 'lucide-react'
import type { WatchCommand, WatchEntry } from '@shared/rooms-api'
import { canSupplement, isActiveWatch, needsDecision, watchBudget, watchDecision, watchLabel, watchStateLabel, watchStatus } from './session-watch'
import { SessionWatchSettings, SessionWatchSupplement, type Adjustment, type Supplement } from './SessionWatchSettings'

const date = (value: string) => new Date(value).toLocaleString([], { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' })
const summary = (e: WatchEntry) => e.summary === e.state ? watchStateLabel(e.state) : e.summary
const groups = { needs: CircleHelp, running: ListChecks, paused: Pause, accepted: CircleCheck, expired: Clock, ended: CircleMinus }
function group(e: WatchEntry): keyof typeof groups {
  if (needsDecision(e)) return 'needs'
  if (isActiveWatch(e)) return e.status === 'paused' ? 'paused' : 'running'
  if (watchStatus(e) === 'expired') return 'expired'
  if (e.status === 'completed' && e.stage === 'accepted' && e.target !== 'notify') return 'accepted'
  return 'ended'
}
type Decision = Extract<WatchCommand, { action: 'decide' }>['decision']
type Actions = {
  onView: (entry: WatchEntry) => void
  decide: (entry: WatchEntry, decision: Decision, value?: string | number) => void
  onRenew: (id: string) => void
  onAdjust: (command: Adjustment | Supplement) => void
  leave: (go: () => void) => void
  onBack: () => void
}

function Status({ entry }: { entry: WatchEntry }) {
  const { t } = useTranslation('common')
  const criteria = entry.criteria ?? []
  return <span className="sw-status" data-group={group(entry)}>
    {watchLabel(entry)}{criteria.length > 0 && ` · ${criteria.filter(c => c.status === 'passed').length}/${criteria.length}`}
    {group(entry) === 'expired' && entry.stage === 'unverified' && ` · ${t('watch.unverified')}`}
    {group(entry) === 'expired' && entry.design && ` · ${t('watch.version', { version: entry.design.version })}`}
  </span>
}

function Evidence({ entry }: { entry: WatchEntry }) {
  const { t } = useTranslation('common')
  if (!entry.criteria?.length) return null
  return <ul className="sw-evidence">{entry.criteria.map((item, i) => {
    const Icon = { passed: Check, missing: CircleMinus, pending: Clock, unknown: CircleHelp }[item.status]
    return <li key={i} data-result={item.status}>
      <Icon size={17} aria-hidden="true" /><div><b>{item.text}</b>
        <small className="sw-text">{t(`watch.result.${item.status}`)} · {item.evidence || t('watch.noEvidence')}</small>
      </div>
    </li>
  })}</ul>
}

function Brief({ entry }: { entry: WatchEntry }) {
  const { t } = useTranslation('common')
  const { brief } = entry
  return <section className="sw-stack sw-brief">
    <div className="sw-row sw-between"><h4>{t('watch.goal')}</h4>
      {brief && <small>{t(`watch.mode.${brief.mode}`)}</small>}
    </div>
    <p className="sw-text">{brief?.goal || entry.requirement}</p>
    {!!brief?.constraints.length && <div><b>{t('watch.constraints')}</b>
      <ul>{brief.constraints.map((item, i) => <li key={i} className="sw-text">{item}</li>)}</ul></div>}
    {brief && <details><summary>{t('watch.requirement')}</summary><p className="sw-text">{entry.requirement}</p></details>}
    {!!brief?.context.length && <details><summary>{t('watch.context')} · {brief.context.length}</summary>
      <ul>{brief.context.map((item, i) => <li key={i} className="sw-text">{item}</li>)}</ul></details>}
    {entry.target === 'auto' && <small>{t(entry.requireReview ? 'watch.personalReview' : 'watch.rules.auto')}</small>}
  </section>
}

const isDecision = (item: WatchEntry['log'][number]) => ['reply', 'review', 'continue'].includes(item.kind)
function Log({ entry, decisions = false }: { entry: WatchEntry; decisions?: boolean }) {
  const { t } = useTranslation('common')
  const log = decisions ? entry.log.filter(isDecision) : entry.log
  return <ol className="sw-log">{[...log].reverse().map((item, i) => <li key={i}>
    <small>{date(item.at)} · {t(`watch.log.${item.kind}`)}</small><span className="sw-text">{item.text}</span>
  </li>)}</ol>
}

function Details({ entry, leave, onView, decide, onRenew, onAdjust, onBack }: Actions & { entry: WatchEntry }) {
  const { t } = useTranslation('common')
  const [feedback, setFeedback] = useState('')
  const [option, setOption] = useState<number>()
  const [pending, setPending] = useState<'approve' | 'deliver' | 'stop' | 'adjust' | 'supplement'>()
  const { design, input } = entry
  const active = isActiveWatch(entry)
  const budget = watchBudget(entry)
  const atLimit = entry.rounds >= budget.rounds || entry.revisions >= budget.revisions
  const managed = entry.target === 'auto' || !!entry.brief
  const recovering = active && entry.status === 'running' && entry.stage === 'recovering'
  const canReview = !!watchDecision(entry, 'deliver')
  const canAnswer = !!watchDecision(entry, 'answer', 0)
  const adjustable = active && !entry.scopeLocked && !entry.observeOnly &&
    (entry.target === 'auto' || entry.target === 'inspect' || entry.target === 'notify' && entry.canEnableReview)
  const permission = entry.permissionPending && entry.status === 'waiting' && active
  const changes = design?.changes
  const desktopRevision = design?.screens.some(s => s.relativePath.startsWith('.kun-design/') && !s.relativePath.endsWith('/v1.html'))
  const version = { version: design?.version }
  const edit = (next?: 'adjust' | 'supplement' | 'stop') => leave(() => { setFeedback(''); setPending(next) })
  const confirm = (kind: 'approve' | 'deliver' | 'stop') => pending === kind && watchDecision(entry, kind) &&
    <section className="sw-note sw-stack" role="group" aria-label={t(`watch.confirm.${kind}`, version)}>
      <b>{t(`watch.confirm.${kind}`, version)}</b>
      {kind !== 'deliver' && <p>{t(kind === 'approve' ? 'watch.scope' : 'watch.pauseHelp')}</p>}
      <div className="sw-row">
        <button type="button" onClick={() => setPending(undefined)}>{t('roomsCancel')}</button>
        <button type="button" className="sw-primary" onClick={() => leave(() => { setPending(undefined); decide(entry, kind) })}>
          {t(`watch.proceed.${kind}`, version)}</button>
      </div>
    </section>
  return <article className="sw-stack">
    <div className="sw-row sw-between">
      <button type="button" className="sw-link" onClick={onBack}><ArrowLeft size={15} />{t('watch.progress')}</button>
      <button type="button" onClick={() => onView(entry)}>{t(design ? 'watch.viewDesign' : 'watch.view')}<ArrowUpRight size={15} /></button>
    </div>
    <div><div className="sw-row"><h3>{entry.title}</h3><Status entry={entry} /></div>
      <small>{entry.workspace} · {t(`watch.targets.${entry.target}`)} · {date(entry.started)} – {date(entry.until)}</small></div>
    {active && entry.target === 'notify' && entry.observeReason && <p className="sw-note">{t(`watch.restrictions.${entry.observeReason}`)}</p>}
    {active && entry.status === 'paused' && <p className="sw-note">{t('watch.pausedHint')}</p>}
    {permission && <div className="sw-note sw-stack">
      <b>{t('watch.permissionHint')}</b>
      <button type="button" className="sw-primary" onClick={() => onView(entry)}>{t('watch.permission')}<ArrowUpRight size={15} /></button>
    </div>}
    {recovering && <p className="sw-note" role="status">{entry.retryAt && Date.parse(entry.retryAt) > Date.now()
      ? t('watch.retryAt', { time: date(entry.retryAt) }) : t('watch.recovering')}</p>}
    {active && <div className="sw-row sw-actions">
      {pending !== 'supplement' && canSupplement(entry) && <button type="button" onClick={() => edit('supplement')}>{t('watch.supplement')}</button>}
      {pending !== 'adjust' && adjustable && <button type="button" className="sw-link" onClick={() => edit('adjust')}><Settings2 size={15} />{t(entry.target === 'notify' ? 'watch.enableReview' : 'watch.adjust')}</button>}
      {entry.status === 'paused'
        ? <button type="button" onClick={() => leave(() => decide(entry, 'resume'))}>{t('watch.resume')}</button>
        : <button type="button" onClick={() => leave(() => decide(entry, 'pause'))}>{t('watch.pause')}</button>}
      <button type="button" onClick={() => edit('stop')}>{t('watch.takeOver')}<ArrowUpRight size={15} /></button>
    </div>}
    {confirm('stop')}
    {pending === 'adjust' ? <SessionWatchSettings entry={entry} onAdjust={onAdjust} cancel={() => edit()} />
      : pending === 'supplement' ? <SessionWatchSupplement entry={entry} send={onAdjust} cancel={() => edit()} /> : <>
      {managed && <Brief entry={entry} />}
      <section className="sw-card sw-padded sw-stack">
        <b>{t('watch.conclusion')}</b>
        <p className="sw-text">{summary(entry)}</p>
        {managed && <>
          <h4>{t('watch.decisions')}</h4>
          {entry.log.some(isDecision) ? <Log entry={entry} decisions /> : <small>{t('watch.noDecisions')}</small>}
        </>}
        {!!entry.criteria?.length && <h4>{t('watch.evidenceTitle')}</h4>}
        <Evidence entry={entry} />
        {!managed && <details><summary>{t('watch.requirement')}</summary><p className="sw-text">{entry.requirement}</p></details>}
        {watchDecision(entry, 'retry') && <div className="sw-row">
          <button type="button" className="sw-primary" onClick={() => decide(entry, 'retry')}><RotateCw size={15} />{t('watch.retry')}</button>
          <small>{t('watch.retryHelp')}</small>
        </div>}
      </section>
      {design && <section className="sw-card sw-padded sw-stack">
        <b>{t('watch.version', version)} · {design.title}</b>
        {changes && <div className="sw-note sw-stack">
          <b>{t('watch.compare', { from: changes.from })}</b>
          {(['added', 'modified', 'removed'] as const).map(key => changes[key].length > 0 &&
            <span key={key}>{t(`watch.${key}Boards`)} · {changes[key].join('、')}</span>)}
          {!changes.added.length && !changes.modified.length && !changes.removed.length && <small>{t('watch.sameBoards')}</small>}
        </div>}
        {design.screens.map((screen, index) => <div className="sw-row sw-between" key={index}>
          <span>{screen.name}</span><small>{screen.width} × {screen.height}</small>
        </div>)}
        <small title={design.digest}>{t('watch.fingerprint')}: {design.digest.slice(0, 16)}</small>
        {canReview && <>
          <b>{t('watch.next')}</b><small>{design.approvalBlocked || t('watch.designHelp')}</small>
          {atLimit ? <small>{t('watch.limitHint')}</small> : desktopRevision ? <small>{t('watch.reviseHint')}</small> :
          <textarea data-unsaved={!!feedback} value={feedback} maxLength={1600} placeholder={t('watch.feedback')} aria-label={t('watch.feedback')}
            onChange={e => { setFeedback(e.target.value); setPending(undefined) }} />}
          <div className="sw-row">
            <button type="button" onClick={() => setPending('deliver')}>{t('watch.deliver')}</button>
            {!desktopRevision && !atLimit && <button type="button" disabled={!watchDecision(entry, 'revise', feedback)} onClick={() => decide(entry, 'revise', feedback)}>{t('watch.revise')}</button>}
            {watchDecision(entry, 'approve') && <button type="button" className="sw-primary" onClick={() => setPending('approve')}>
              {t('watch.approve', version)}</button>}
          </div>
          {confirm('approve')}{confirm('deliver')}
        </>}
      </section>}
      {input && active && entry.status === 'waiting' && !permission && <fieldset className="sw-card sw-padded sw-stack">
        <legend>{input.question}</legend>
        {canAnswer ? <>{input.options.map((text, index) => <label key={index}>
          <input type="radio" name="watch-answer" checked={option === index} onChange={() => setOption(index)} />
          {text}{input.descriptions?.[index] && <small>{input.descriptions[index]}</small>}{input.suggestion === index && <small>{t('watch.suggested')}</small>}
        </label>)}
          <button type="button" className="sw-primary" disabled={option === undefined} onClick={() => decide(entry, 'answer', option)}>{t('watch.answer')}</button>
        </> : <small>{t('watch.answerSource')}</small>}
      </fieldset>}
      <small>{t('watch.rounds', { rounds: entry.rounds, revisions: entry.revisions, maxRounds: budget.rounds, maxRevisions: budget.revisions })}</small>
      <details open={!managed}><summary>{t('watch.record')}</summary>
        {entry.log.length ? <Log entry={entry} /> : <small>{t('watch.noLog')}</small>}
      </details>
      <footer className="sw-row">
        <span>{t(active ? 'watch.pauseHelp' : 'watch.ended')}</span>
        {!active && <button type="button" onClick={() => onRenew(entry.threadId)}>{t('watch.renew')}</button>}
      </footer>
    </>}
  </article>
}

export function SessionWatchProgress({ entries, selectedId, select, pauseAll, ...actions }: Actions & {
  entries: WatchEntry[]; selectedId?: string; select: (id: string) => void; pauseAll: () => void
}) {
  const { t } = useTranslation('common')
  const selected = entries.find(item => item.id === selectedId)
  if (selected) return <Details key={JSON.stringify([selected.id, selected.revision, selected.input?.id, selected.design?.version, selected.design?.digest])} entry={selected} {...actions} />
  const needs = entries.filter(needsDecision).length
  return <section className="sw-stack">
    {selectedId && <p role="status">{t('watch.changed')}</p>}
    <div className="sw-row sw-between">
      <h3>{t(needs ? 'watch.needs' : 'watch.active', { count: needs || entries.filter(isActiveWatch).length })}</h3>
      {entries.some(item => watchDecision(item, 'pause')) && <button type="button" onClick={pauseAll}>{t('watch.pauseAll')}</button>}
    </div>
    {(Object.keys(groups) as Array<keyof typeof groups>).map(key => {
      const items = entries.filter(item => group(item) === key)
      const Icon = groups[key]
      return items.length > 0 && <section className="sw-stack sw-group" data-group={key} key={key}>
        <h4>{t(`watch.groups.${key}`)} <span>{items.length}</span></h4>
        {items.map(item => <article key={item.id} className="sw-card sw-result sw-row">
          <span className="sw-symbol"><Icon size={21} aria-hidden="true" /></span>
          <div><div className="sw-row"><b>{item.title}</b><Status entry={item} /></div>
            <p className="sw-text">{summary(item)}</p>
            <small>{item.workspace} · {t(`watch.targets.${item.target}`)} · {date(item.until)}</small>
          </div>
          {key === 'running' && <button type="button" onClick={() => actions.decide(item, 'pause')}>{t('watch.pause')}</button>}
          {key === 'paused' && <button type="button" onClick={() => actions.decide(item, 'resume')}>{t('watch.resume')}</button>}
          <button type="button" className={key === 'needs' ? 'sw-primary' : ''} onClick={() => select(item.id)}>
            {item.design && item.status === 'review' && needsDecision(item) ? t('watch.showVersion', { version: item.design.version }) : t('watch.details')}
          </button>
        </article>)}
      </section>
    })}
    <small>{t('watch.pauseHelp')}</small>
  </section>
}

export function SessionWatchHandoff({ entries, select, onView }: {
  entries: WatchEntry[]; select: (id: string) => void; onView: (entry: WatchEntry) => void
}) {
  const { t } = useTranslation('common')
  const batches = [...new Set(entries.map(item => item.batchId))]
  const [chosen, setBatch] = useState(batches[0])
  const batch = batches.includes(chosen) ? chosen : batches[0]
  const inBatch = entries.filter(item => item.batchId === batch)
  const unresolved = inBatch.flatMap(e => (e.criteria ?? []).filter(c => c.status !== 'passed').map(c => ({ title: e.title, ...c })))
  const decisions = inBatch.filter(item => item.log.some(isDecision))
  return <section className="sw-stack sw-handoff">
    <label>{t('watch.batch')}<select value={batch} onChange={e => setBatch(e.target.value)}>
      {batches.map((id, index) => <option value={id} key={id}>#{batches.length - index} · {date(entries.find(e => e.batchId === id)!.started)}</option>)}
    </select></label>
    <h3>{t('watch.totals', { done: inBatch.filter(item => group(item) === 'accepted').length, needs: inBatch.filter(needsDecision).length,
      expired: inBatch.filter(item => group(item) === 'expired').length })}</h3>
    {!inBatch.some(isActiveWatch) && <p className="sw-note">{t('watch.ended')}</p>}
    {!!unresolved.length && <details className="sw-note" open={!inBatch.some(isActiveWatch)}>
      <summary>{t('watch.openItems')} · {unresolved.length}</summary>
      {unresolved.map((item, i) => <p key={i}>{item.title} · {t(`watch.result.${item.status}`)} · {item.text}</p>)}
    </details>}
    <div className="sw-card">{inBatch.map(item => <div className="sw-row sw-result" key={item.id}>
      <Status entry={item} /><div><b>{item.title}</b><small>{item.workspace} · {t(`watch.targets.${item.target}`)} · {date(item.until)}</small>
        <p className="sw-text">{summary(item)}</p>
        {!!item.criteria?.length && <details><summary>{t('watch.evidence')}</summary><Evidence entry={item} /></details>}</div>
      <button type="button" onClick={() => select(item.id)}>{t(needsDecision(item) ? 'watch.handle' : 'watch.record')}</button>
      <button type="button" onClick={() => onView(item)}>{t(item.design ? 'watch.viewDesign' : 'watch.view')} ↗</button>
    </div>)}</div>
    <h4>{t('watch.decisions')}</h4>
    {decisions.length ? decisions.map(item => <section className="sw-card sw-stack sw-padded" key={item.id}>
      <div className="sw-row sw-between"><b>{item.title}</b><button type="button" onClick={() => onView(item)}>{t('watch.view')} ↗</button></div>
      <Log entry={item} decisions />
    </section>) : <small>{t('watch.noLog')}</small>}
  </section>
}
