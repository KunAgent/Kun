import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import type { WatchCommand, WatchEntry } from '@shared/rooms-api'
import { canSupplement, defaultWatchUntil, isActiveWatch } from './session-watch'

export type Adjustment = Extract<WatchCommand, { action: 'adjust' }>
export const validUntil = (value: string, start = Date.now()) => Date.parse(value) > Date.now() && Date.parse(value) <= start + 86400000
function localTime(value: Date) {
  if (!Number.isFinite(value.getTime())) return ''
  return new Date(value.getTime() - value.getTimezoneOffset() * 60000).toISOString().slice(0, 16)
}

export function Deadline({ until, change, start }: { until: string; start?: number; change: (time: string) => void }) {
  const { t } = useTranslation('common')
  const valid = validUntil(until, start)
  return <div className="sw-row">
    <label>{t('watch.until')}<input type="datetime-local" value={localTime(new Date(until))} aria-invalid={!valid}
      onChange={e => change(e.target.value)} /></label>
    <button type="button" onClick={() => change(new Date(Date.now() + 3600000).toISOString())}>{t('watch.hour')}</button>
    <button type="button" onClick={() => change(defaultWatchUntil())}>{t('watch.morning')}</button>
    {!valid && <span role="alert">{start ? t('watch.deadlineLimit', { time: new Date(start + 86400000).toLocaleString() }) : t('watch.badTime')}</span>}
  </div>
}

export function SessionWatchSettings({ entry, onAdjust, cancel }: {
  entry: WatchEntry; onAdjust: (command: Adjustment) => void; cancel: () => void
}) {
  const { t } = useTranslation('common')
  const [until, setUntil] = useState(entry.until)
  const enabling = entry.target === 'notify'
  const [target, setTarget] = useState<Adjustment['target'] | undefined>(enabling ? undefined : entry.target === 'inspect' ? 'inspect' : 'auto')
  const [requireReview, setRequireReview] = useState(false)
  const original = entry.criteria?.map(item => item.text).join('\n') || entry.requirement
  const [text, setText] = useState(original)
  const criteria = text.split('\n').map(line => line.trim()).filter(Boolean)
  const edited = text !== original
  const valid = !edited || (criteria.length > 0 && criteria.length <= 12 && new Set(criteria).size === criteria.length && criteria.every(line => line.length <= 1200 && entry.requirement.includes(line)))
  const start = Date.parse(entry.started)
  const dirty = edited || (target !== undefined && target !== entry.target) || Date.parse(until) !== Date.parse(entry.until)
  const ready = !!target && (!enabling || entry.canEnableReview) && dirty && valid && validUntil(until, start) && isActiveWatch(entry)
  const save = () => {
    if (!ready || !target) return
    onAdjust({ action: 'adjust', id: entry.id, revision: entry.revision, target, until: new Date(until).toISOString(),
      ...(enabling && target === 'auto' && requireReview ? { requireReview: true } : {}), ...(edited ? { criteria } : {}) })
  }
  return <section className="sw-stack" data-unsaved={dirty}>
    <h3>{t(enabling ? 'watch.enableReview' : 'watch.adjust')}</h3>
    <p className="sw-note sw-text">{entry.requirement}</p>
    <label className="sw-stack">{t('watch.criteria')}
      <textarea rows={3} value={text} aria-invalid={!valid} onChange={e => setText(e.target.value)} />
    </label>
    <small role={valid ? undefined : 'alert'}>{t('watch.excerpts')}</small>
    <fieldset className="sw-card sw-padded sw-stack"><legend>{t('watch.ifMissing')}</legend>
      {(['auto', 'inspect'] as const).map(value => <label key={value}>
        <input type="radio" name="watch-scope" checked={target === value} onChange={() => setTarget(value)} />
        <span><b>{t(`watch.targets.${value}`)}</b><small>{t(`watch.rules.${value}`)}</small></span>
      </label>)}
    </fieldset>
    {target === 'auto' && enabling && <label className="sw-personal-review">
      <input type="checkbox" checked={requireReview} onChange={e => setRequireReview(e.target.checked)} />{t('watch.requireReview')}
    </label>}
    {target === 'auto' && entry.requireReview && <small>{t('watch.personalReview')}</small>}
    <Deadline start={start} until={until} change={setUntil} />
    <small>{t('watch.limits')}</small>
    <footer className="sw-row"><span>{t('watch.futureOnly')}</span>
      <button type="button" onClick={cancel}>{t('roomsCancel')}</button>
      <button type="button" className="sw-primary" disabled={!ready} onClick={save}>{t('watch.save')}</button>
    </footer>
  </section>
}

export type Supplement = Extract<WatchCommand, { action: 'supplement' }>
export function SessionWatchSupplement({ entry, send, cancel }: {
  entry: WatchEntry; send: (command: Supplement) => void; cancel: () => void
}) {
  const { t } = useTranslation('common')
  const [draft, setDraft] = useState('')
  const text = draft.trim()
  const ready = text.length > 0 && text.length <= 600 && canSupplement(entry)
  return <section className="sw-stack sw-note" data-unsaved={!!draft}>
    <label className="sw-stack"><b>{t('watch.supplement')}</b>
      <textarea autoFocus rows={3} maxLength={600} value={draft} onChange={e => setDraft(e.target.value)} />
    </label>
    <small>{t('watch.supplementHint')}</small>
    <div className="sw-row sw-between"><small>{draft.length} / 600</small>
      <div className="sw-row">
        <button type="button" onClick={cancel}>{t('roomsCancel')}</button>
        <button type="button" className="sw-primary" disabled={!ready} onClick={() => {
          if (ready && canSupplement(entry)) send({ action: 'supplement', id: entry.id, revision: entry.revision, text })
        }}>{t('watch.sendSupplement')}</button>
      </div>
    </div>
  </section>
}
