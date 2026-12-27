import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { ArrowRight, ChartGantt, ChevronDown, CircleCheck } from 'lucide-react'
import type { AdeTeamOverview } from '@shared/ade-teams'
import { useActivityStore } from '../../store/activity-store'
import { useChatStore } from '../../store/chat-store'
import { dispatchGroupElapsed, formatDispatchClock } from '../chat/agent-dispatch-card-model'
import { childRuns } from './child-timeline'
import { dispatchRuns, isLiveLane, laneLayout, matchesTarget, type Lane, type TimelineRun } from './execution-timeline'
import { useTimelineFocus, type TimelineTarget } from './timeline-focus'
import { useTeamWorkers } from './use-team-workers'
import { useWorkerClock } from './use-worker-clock'
import { openWorkerSession } from './worker-view-store'
import type { WorkerRowData } from './worker-row-data'
import './execution-timeline.css'

const clock = (ms: number) => formatDispatchClock(ms).padStart(5, '0')
const key = 'dispatchIntent.timeline'

type RunProps = { run: TimelineRun; rows: readonly WorkerRowData[] }

function Swimlanes({ run, rows, now }: RunProps & { now: number }) {
  const { t } = useTranslation('common')
  const { lanes } = run
  const { bars, duration, live, links } = laneLayout(lanes, now)
  const selectThread = useChatStore(s => s.selectThread)
  const openLane = (session: Lane['session']) => {
    if (!session) return
    if (session.kind === 'worker') return openWorkerSession(session.id, session.label)
    // A live child can have a different activity unit ID from its thread ID.
    // The inspector needs that unit ID. Older transcripts may have no roster row.
    const child = rows.find(row => row.child?.threadId === session.id)
    if (child) openWorkerSession(child.workerId, child.label)
    else void selectThread(session.id).catch(() => undefined)
  }
  const waiting = lanes.filter(l => l.progress.state === 'waiting').length
  return <>
    <div className="ds-lanes-chart">
      {duration !== null ? <div className="ds-lanes-axis" aria-hidden>
        <span>00:00</span>
        {duration >= 4000 ? <span>{clock(duration / 2)}</span> : null}
        {duration > 0 ? <span>{clock(duration)}</span> : null}
      </div> : null}
      <div className="ds-lanes-rows">
        {lanes.map(({ id, task, agent, progress, session }, i) => {
          const bar = bars[i]
          const status = progress.waitingReason ? t(`dispatchIntent.waitingReason.${progress.waitingReason}`)
            : t(`dispatchIntent.worker.${progress.state}`)
          const name = agent || t(`${key}.agent`, { index: i + 1 })
          const time = bar ? clock(bar.ms) : '—'
          const description = [name, task, status, bar ? time : t('dispatchIntent.group.timingUnknown')].filter(Boolean).join(' · ')
          return <button key={id} type="button" className="ds-lanes-row" data-lane={id} data-state={progress.state}
            disabled={!session} onClick={() => openLane(session)} title={description}
            aria-label={session ? `${t('dispatchIntent.viewProcess')} · ${description}` : description}>
            <span className="ds-lanes-name"><i aria-hidden /> <span className="truncate">{name}</span></span>
            <span className="ds-lanes-track">
              <span className="ds-lanes-caption">
                <span className="truncate">{task || name}</span>
                <span className="ds-lanes-state">{progress.state === 'done' ? <CircleCheck size={12} aria-hidden /> : null}{status}</span>
                <span className="ds-lanes-time">{time}</span>
              </span>
              <span className="ds-lanes-rail">
                {bar ? <span className="ds-lanes-bar" data-lane-bar={id}
                  style={{ left: `${bar.left}%`, width: `${bar.width}%` }} /> : null}
              </span>
            </span>
          </button>
        })}
        {duration !== null ? <div className="ds-lanes-overlay" aria-hidden>
          {links.length > 0 ? <svg viewBox={`0 0 100 ${lanes.length * 52}`} preserveAspectRatio="none">
            {links.map(({ from, to, x1, x2 }) => {
              const y1 = from * 52 + 37, y2 = to * 52 + 37, y = (y1 + y2) / 2
              return <path key={to} data-lane-handoff fill="none" vectorEffect="non-scaling-stroke"
                d={`M ${x1} ${y1} C ${x1} ${y}, ${x2} ${y}, ${x2} ${y2} m -1.2 -4 l 1.2 4 1.2 -4`} />
            })}
          </svg> : null}
          {live ? <span className="ds-lanes-cursor" data-lane-cursor /> : null}
        </div> : null}
      </div>
    </div>
    <div className="ds-lanes-legend">
      {duration !== null && bars.every(Boolean) ? <span>{t(`${key}.elapsed`, { time: clock(duration) })}</span> : null}
      {duration === null || bars.some(bar => !bar) ? <span>{t(`${key}.missing`)}</span> : null}
      {links.length ? <span><ArrowRight size={13} aria-hidden />{t(`${key}.handoffs`, { count: links.length })}</span> : null}
      {waiting ? <span className="text-ds-status-warning">{t('dispatchIntent.group.waiting', { count: waiting })}</span> : null}
      {live ? <span className="ds-lanes-now"><i />{t(`${key}.live`)}</span> : null}
    </div>
  </>
}

function RunCard({ run, rows, open, toggle }: RunProps & { open: boolean; toggle: () => void }) {
  const { t } = useTranslation('common')
  const id = useId()
  const { lanes } = run
  const now = useWorkerClock(lanes.some(l => isLiveLane(l) && !!l.progress.startedAt))
  const elapsed = dispatchGroupElapsed(lanes.map(l => l.progress), now)
  const done = lanes.filter(l => l.progress.state === 'done').length
  const working = lanes.filter(l => l.progress.state === 'working')
  const names = [...new Set(working.map(l => l.agent || l.task).filter(Boolean))]
  const other = lanes.find(l => l.progress.state === 'waiting') ?? lanes.find(l => l.progress.state !== 'done')
  const subtitle = names.length ? t(`${key}.active`, { names: names.join(' · ') })
    : t(`dispatchIntent.worker.${other?.progress.state ?? 'done'}`)
  return <>
    <button type="button" className="ds-lanes-toggle" onClick={toggle} aria-expanded={open} aria-controls={id}
      data-timeline-toggle={run.id}>
      <span className="sr-only">{t(`${key}.title`)} · </span>
      <span className="ds-lanes-icon" title={t(`${key}.title`)}><ChartGantt size={17} aria-hidden /></span>
      <span className="ds-lanes-title truncate" title={run.title}>{run.title || t(`${key}.title`)}</span>
      <span className="ds-lanes-count" data-complete={done === lanes.length}>
        {t(`${key}.complete`, { done, total: lanes.length })}
      </span>
      <ChevronDown size={15} aria-hidden className={open ? 'rotate-180' : ''} />
      <span className="ds-lanes-subtitle truncate" title={subtitle}>{subtitle}</span>
      <span className="ds-lanes-duration" title={t(elapsed === null ? 'dispatchIntent.group.timingUnknown' : 'dispatchIntent.group.elapsed')}>
        {elapsed === null ? '—' : clock(elapsed)}
      </span>
    </button>
    <div id={id} hidden={!open}>{open ? <Swimlanes run={run} rows={rows} now={now} /> : null}</div>
  </>
}

/** Mounted only for the visible manager panel. A transcript click also works before the tab is mounted. */
export function ExecutionTimeline({ managerId, overview, rows, loaded, failed }: {
  rows: readonly WorkerRowData[]
  managerId: string; overview: AdeTeamOverview | null; loaded: boolean; failed: boolean
}) {
  const { t } = useTranslation('common')
  const root = useRef<HTMLElement>(null)
  const request = useTimelineFocus(s => s.request?.threadId === managerId ? s.request : null)
  const [target, setTarget] = useState<TimelineTarget | null>(null)
  const [choice, setChoice] = useState<string>()
  const [open, setOpen] = useState(false)
  useLayoutEffect(() => {
    if (!request) return
    setTarget(request)
    setChoice(undefined)
    setOpen(true)
    if (useTimelineFocus.getState().request === request) useTimelineFocus.setState({ request: null })
  }, [request])
  const team = overview?.team.managerThreadId === managerId ? overview : null
  const focus = target?.kind === 'dispatch' ? target : undefined
  // The default overview is capped at 50. Fetch only the original IDs, and only if needed.
  const needHistory = !!focus && (loaded || failed) && focus.members.some(m =>
    !team?.dispatches.some(d => d.dispatchId === m.dispatchId && matchesTarget(d, focus)))
  const history = useTeamWorkers(managerId, needHistory, focus?.members.map(m => m.dispatchId))
  const activity = useActivityStore(s => s.rows)
  const blocks = useChatStore(s => s.activeThreadId === managerId ? s.blocks : null)
  const children = useMemo(() => blocks ? childRuns(blocks, managerId) : [], [blocks, managerId])
  const runs = useMemo(() => {
    const source = team ?? (history.overview?.team.managerThreadId === managerId ? history.overview : null)
    const batches = source ? dispatchRuns(source, activity, focus, history.overview) : []
    return [...batches, ...children].sort((a, b) =>
      Number(b.lanes.some(isLiveLane)) - Number(a.lanes.some(isLiveLane)) || b.created - a.created)
  }, [team, activity, focus, history.overview, children, managerId])
  const requested = target?.kind === 'children'
    ? children.find(r => target.blockIds.every(id => r.lanes.some(l => l.id === id)))
    : focus ? runs.find(r => r.id === `intent:${focus.intentId}`) : undefined
  const run = runs.find(r => r.id === choice) ?? (target ? requested : runs[0])
  const viewingFocus = !!focus && (!choice || run?.id === requested?.id)
  const loading = viewingFocus && ((!loaded && !failed) || (needHistory && !history.loaded && !history.loadFailed))
  const historyError = viewingFocus && needHistory && history.loadFailed
  useEffect(() => {
    if (target && !loading) {
      root.current?.scrollIntoView?.({ block: 'nearest' })
      root.current?.querySelector<HTMLButtonElement>('[data-timeline-toggle]')?.focus({ preventScroll: true })
    }
  }, [target, loading])
  if (!run && !target) return null
  return <section ref={root} className="ds-lanes" data-execution-timeline aria-label={t(`${key}.title`)}>
    {runs.length > 1 || (!run && runs.length > 0) ? <div className="ds-lanes-picker">
      <label>{t(`${key}.title`)}
        <select value={run?.id ?? ''} onChange={e => { setChoice(e.target.value); setOpen(true) }}>
          {!run ? <option value="" disabled>—</option> : null}
          {runs.map((r, i) => <option key={r.id} value={r.id}>{i + 1} · {r.title || t(`${key}.title`)}</option>)}
        </select>
      </label>
    </div> : null}
    {run ? <RunCard run={run} rows={rows} open={open} toggle={() => {
      // Finishing the selected batch may move it behind another live one.
      if (!target && !open) setChoice(run.id)
      setOpen(!open)
    }} /> : null}
    {loading || historyError || !run ? <div className="ds-lanes-message" role="status">
      {loading ? t('workersLoading') : historyError ? t('dispatchIntent.group.stale') : t(`${key}.unavailable`)}
      {historyError ? <button type="button" onClick={() => void history.reload()}>{t('dispatchIntent.group.retry')}</button> : null}
    </div> : null}
  </section>
}
