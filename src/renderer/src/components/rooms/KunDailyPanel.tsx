import { useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { CheckCircle2, ChevronLeft, ChevronRight, CircleDashed, PauseCircle, Radar, RotateCw, ShieldCheck } from 'lucide-react'
import type { DailyItem, DailyPolicy, DailyView } from '@shared/rooms-api'
import { roomPath } from './rooms-client'
import { useRoomResource } from './useRoomResource'
import './kun-daily.css'

const dailyPath = (roomId: string) => roomPath(roomId) + '/direct/daily'
const inProgress = (item: DailyItem) => ['working', 'checking', 'retry'].includes(item.phase)
const source = (item: DailyItem) => item.path + (item.line ? ':' + item.line : '')
const latest = (item: DailyItem) => item.events.at(-1)?.at

function Stamp({ at, day }: { at?: string; day?: string }) {
  const { i18n } = useTranslation('common')
  if (!at) return null
  const date = new Date(at)
  const otherDay = day && date.toDateString() !== new Date(day + 'T12:00:00').toDateString()
  return <time dateTime={at} title={date.toLocaleString(i18n.language)}>{date.toLocaleTimeString(i18n.language, {
    ...(otherDay ? { month: 'numeric', day: 'numeric' } : {}), hour: '2-digit', minute: '2-digit', hourCycle: 'h23'
  })}</time>
}

function DailyFocus({ data, current, open }: { data: DailyView; current?: DailyItem; open: (id: string) => void }) {
  const { t } = useTranslation('common')
  if (!current || data.mode === 'paused') {
    const busy = data.status === 'scanning' || data.status === 'pending'
    const waiting = data.items.filter(i => i.phase !== 'verified')
    const message = data.status !== 'ready' ? t(`kunDailyStatus_${data.status}`)
      : waiting.some(i => i.block === 'permission') ? t('kunDailyWaiting')
        : waiting.length ? t('kunDailyTracking') : data.items.length ? t('kunDailyComplete') : t('kunDailyClear')
    const Icon = data.mode === 'paused' ? PauseCircle : busy ? Radar : CircleDashed
    return <article className="kd-focus" aria-live="polite">
      <div className="kd-bar"><Icon size={16} />{data.scope ? t(`kunDailyMode_${data.mode}`) : t('kunDailyChecks')}</div>
      <h3>{message}</h3>
      {data.lastCheck && <p>{t('kunDailyInspected', { count: data.inspected })} · <Stamp at={data.lastCheck} day={data.day} /></p>}
    </article>
  }
  const checking = current.phase === 'checking', retry = current.phase === 'retry'
  const start = current.events.find(e => e.kind === 'working')?.at
  const phase = checking ? 2 : 1
  return <article className="kd-focus" data-phase={current.phase} aria-live="polite">
    <div className="kd-bar">{retry ? <RotateCw size={15} /> : <span className="kd-live" />}
      {t(`kunDailyEvent_${current.phase}`)}<span className="kd-meta"><Stamp at={start} day={data.day} /> {t('kunDailyStart')}</span>
    </div>
    <h3>{t(`kunDailyRule_${current.rule}`)}</h3>
    <p>{t(`kunDailyReason_${current.rule}`)}</p>
    <span className="kd-path">{source(current)}</span>
    <div className="kd-meter" role="progressbar" aria-label={t('kunDailyStages')} aria-valuemin={0} aria-valuemax={3} aria-valuenow={phase}
      aria-valuetext={t('kunDailyStageCount', { count: phase })}>
      <span style={{ width: `${phase / 3 * 100}%` }} />
    </div>
    <div className="kd-info"><span>{t('kunDailyAttempt', { count: current.attempts })} · {t(checking ? 'kunDailyRecheck' : 'kunDailyPatch')}</span>
      <b>{t('kunDailyFindings', { count: current.count })}</b></div>
    <button type="button" className="kd-more" onClick={() => open(current.id)}>{t('kunDailyOpenLog')}<ChevronRight size={14} /></button>
  </article>
}

function DailyQueue({ data, current, open }: { data: DailyView; current?: DailyItem; open: (id: string) => void }) {
  const { t, i18n } = useTranslation('common')
  const verified = data.items.filter(j => j.phase === 'verified').sort((a, b) => (latest(b) ?? '').localeCompare(latest(a) ?? ''))
  const remaining = data.items.filter(j => j !== current && j.phase !== 'verified')
  const date = new Date(data.day + 'T12:00:00').toLocaleDateString(i18n.language, { month: 'short', day: 'numeric', weekday: 'short' })
  return <>
    <div className="kd-vista">
      <div className="kd-meta">{t('kunDailyToday')} · {date}</div>
      <h2 title={data.project}>{data.project || t('kunDailyNoProject')}</h2>
      {data.items.length ? <div className="kd-line">
        <span className="kd-pips" aria-hidden="true">{[...verified, ...data.items.filter(inProgress), ...data.items.filter(i => !inProgress(i) && i.phase !== 'verified')]
          .map(item => <i key={item.id} data-state={item.phase === 'verified' ? 'done' : item === current ? 'active' : undefined} />)}</span>
        {t('kunDailyVerified')} <b>{verified.length} / {data.items.length}</b>
      </div> : <span className="kd-meta">{t('kunDailyChecks')}</span>}
    </div>
    <DailyFocus data={data} current={current} open={open} />
    {data.scope && <>
      <div className="kd-heading"><h3>{t('kunDailyNext')}</h3>{remaining.length}<span>{t('kunDailyPriority')}</span></div>
      {remaining.map((item, i) => <button type="button" className="kd-row" key={item.id} onClick={() => open(item.id)}>
        <span className="kd-rank">{String(i + 1).padStart(2, '0')}</span>
        <span className="kd-copy"><b>{t(`kunDailyRule_${item.rule}`)}</b><span className="kd-path">{source(item)}</span>
          <span>{t(`kunDailyReason_${item.rule}`)}</span>
          {item.block && <span className="kd-block">{t(`kunDailyBlock_${item.block}`)}</span>}
        </span><ChevronRight size={14} />
      </button>)}
      {!remaining.length && <p className="kd-empty">{t('kunDailyNoQueue')}</p>}
      <div className="kd-heading"><h3>{t('kunDailyVerified')}</h3>{verified.length}</div>
      {verified.map(item => <button type="button" className="kd-row" key={item.id} onClick={() => open(item.id)}>
        <CheckCircle2 className="kd-ok" size={17} />
        <span className="kd-copy"><b>{t(`kunDailyRule_${item.rule}`)}</b><span className="kd-path">{source(item)}</span>
          <span>{t(`kunDailyProof_${item.rule}`)}</span></span><Stamp at={latest(item)} />
      </button>)}
      {!verified.length && <p className="kd-empty">{t('kunDailyNoResults')}</p>}
    </>}
  </>
}

function DailyRecord({ data, item, back }: { data: DailyView; item: DailyItem; back: () => void }) {
  const { t } = useTranslation('common')
  const verified = item.phase === 'verified'
  return <>
    <button type="button" className="kd-back" onClick={back} aria-label={t('kunDailyBack')}><ChevronLeft size={18} />{t('kunDailyLog')}</button>
    <div className="kd-intro">
      <div className="kd-meta">{data.project}{'\u3000/\u3000'}{t('kunDailyChecks')}</div>
      <h2>{t(`kunDailyRule_${item.rule}`)}</h2>
      <span className="kd-path">{source(item)}</span>
      <p>{t(`kunDailyReason_${item.rule}`)}</p>
    </div>
    <article className="kd-focus" data-phase={item.phase}>
      <div className="kd-bar">{verified ? <CheckCircle2 size={16} /> : <CircleDashed size={16} />}
        {data.mode === 'paused' && !verified ? t('kunDailyMode_paused') : t(`kunDailyEvent_${item.phase}`)}
        <Stamp at={latest(item)} day={data.day} />
      </div>
      <div className="kd-results">
        <span><b>{item.count}{verified && ' → 0'}</b>{t('kunDailyHits')}</span>
        <span><b>{item.attempts}</b>{t('kunDailyRounds')}</span>
      </div>
      {verified ? <p>{t(`kunDailyProof_${item.rule}`)}</p> : item.block && <p>{t(`kunDailyBlock_${item.block}`)}</p>}
    </article>
    <div className="kd-heading"><h3>{t('kunDailyHistory')}</h3></div>
    <ol className="kd-log">{item.events.map((event, index) => <li key={`${event.at}:${index}`} data-phase={event.kind}>
      <div><b>{t(`kunDailyEvent_${event.kind}`)}</b><Stamp at={event.at} day={data.day} /></div>
      <p>{event.reason ? t(`kunDailyBlock_${event.reason}`) : event.kind === 'verified' ? t(`kunDailyProof_${item.rule}`)
        : event.kind === 'found' ? t(`kunDailyReason_${item.rule}`) : t(`kunDailyDetail_${event.kind}`, { count: event.attempt })}</p>
    </li>)}</ol>
  </>
}

type PanelProps = { roomId: string; active: boolean; onSettings: () => void; onCollapse: () => void }

/** Read-only projection: mounting, inspecting a record, or closing this panel never drives the worker. */
export function KunDailyPanel({ roomId, active, onSettings, onCollapse }: PanelProps) {
  const { t } = useTranslation('common')
  const resource = useRoomResource<DailyView>(roomId, active ? dailyPath(roomId) : null)
  const [selection, setSelection] = useState<string>()
  const scroll = useRef<HTMLDivElement>(null)
  const offset = useRef(0)
  const data = resource.data?.roomId === roomId ? resource.data : null
  const item = data?.items.find(j => j.id === selection)
  const current = data?.mode === 'paused' ? undefined : data?.items.find(inProgress)
  useEffect(() => {
    if (selection && data && !item) setSelection(undefined)
  }, [selection, data, item])
  const back = () => setSelection(undefined)
  const open = (id: string) => { offset.current = scroll.current?.scrollTop ?? 0; setSelection(id) }
  useEffect(() => {
    if (!scroll.current) return
    scroll.current.scrollTop = selection ? 0 : offset.current
    if (selection) scroll.current.querySelector<HTMLButtonElement>('.kd-back')?.focus({ preventScroll: true })
  }, [selection])
  if (!active) return null
  return <section className="kun-daily" aria-label={t('kunDailyTitle')} onKeyDown={e => {
    if (e.key !== 'Escape') return
    e.preventDefault(); e.stopPropagation()
    if (item) back(); else onCollapse()
  }}>
    <div className="kd-body" ref={scroll}>
      {resource.error && <p className="kd-empty" role="alert">{t('kunDailyError')}</p>}
      {!data ? !resource.error && <p className="kd-empty" role="status">{t('roomsLoading')}</p>
        : item ? <DailyRecord data={data} item={item} back={back} /> : <DailyQueue data={data} current={current} open={open} />}
    </div>
    <footer className="kd-foot">
      <span><ShieldCheck size={16} />{t('kunDailyLocal')}</span>
      {data?.nextCheck && <span>{t('kunDailyNextCheck')} <Stamp at={data.nextCheck} day={data.day} /></span>}
      {data && <button type="button" title={t('rightPanelRoomAutomations')} onClick={onSettings}>
        {data.scope ? t(`kunDailyMode_${data.mode}`) : t('rightPanelRoomAutomations')}<ChevronRight size={13} /></button>}
    </footer>
  </section>
}

/** Project-wide controls belong in Routines, never in a task row. */
export function KunDailySettings({ roomId }: { roomId: string }) {
  const { t } = useTranslation('common')
  const { data, refresh, error } = useRoomResource<DailyView>(roomId, dailyPath(roomId))
  const [saving, setSaving] = useState(false)
  const [failed, setFailed] = useState(false)
  const setPolicy = typeof window !== 'undefined' && window.kunGui?.setKunDailyPolicy
  const change = async (mode: DailyPolicy['mode']) => {
    if (!setPolicy || !data || saving || data.mode === mode) return
    setSaving(true); setFailed(false)
    try {
      if ((await setPolicy({ roomId, mode, scope: data.scope, revision: data.revision })).confirmed) await refresh()
    } catch { setFailed(true); await refresh() } finally { setSaving(false) }
  }
  return <section className="kd-settings space-y-2 rounded-lg border border-ds-border p-2.5" aria-label={t('kunDailyTitle')}>
    <strong>{t('kunDailyTitle')}</strong>
    {data?.roomId === roomId && data.scope ? <>
      <p className="break-all text-ds-muted">{data.workspace}</p>
      <p>{t('kunDailyScope')}</p>
      {setPolicy ? <div className="flex flex-wrap gap-2">{(['observe', 'repair', 'paused'] as const).map(mode =>
        <button type="button" className="rooms-run-secondary" key={mode} aria-pressed={data.mode === mode}
          disabled={saving || !!error || data.mode === mode || mode === 'repair' && !data.canRepair}
          onClick={() => void change(mode)}>{mode === 'paused' && data.mode !== mode ? t('kunDailyPause') : t(`kunDailyMode_${mode}`)}</button>)}</div>
        : <p>{t(`kunDailyMode_${data.mode}`)} · {t('kunDailyDesktop')}</p>}
      {!data.canRepair && <p className="text-ds-muted">{t('kunDailyRestricted')}</p>}
    </> : data ? <p>{t(`kunDailyStatus_${data.status}`)}</p> : !error && <p>{t('roomsLoading')}</p>}
    {(error || failed) && <p className="rooms-run-error" role="alert">{t(failed ? 'kunDailyPolicyError' : 'kunDailyError')}</p>}
  </section>
}
