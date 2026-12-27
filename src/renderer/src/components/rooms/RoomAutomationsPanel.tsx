import { useState, type FormEvent, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import { Copy, Pause, Play, Radar, Webhook } from 'lucide-react'
import {
  KubaiMoon as Moon,
  KubaiPlus as Plus,
  KubaiSun as Sun,
  KubaiTerminal as Terminal
} from '../icons/kubai-main-icons'
import type { Room, RoomReminderEntry } from '@shared/rooms-api'
import { useAgentResource } from './agent-client'
import { roomPath, roomRequestId, roomsClient, roomsRequest } from './rooms-client'
import { healthNote, RoomHealthDraft, TrialCheck } from './RoomHealthDraft'
import { useWakeBudget } from './RoomWakeBudget'
import { isPatrolRoom, RoomPatrolList, PatrolDraft, proposePatrol } from './RoomGitHubPatrol'
import { RoomReminderList } from './RoomReminderList'

type InboundTrigger = {
  id: string
  source: string
  event: string
  title: string
  mode: 'message' | 'look_around'
  actor?: string
  repository?: string
  url?: string
  receivedAt: string
}

type RoutinePreset = {
  id: 'morning' | 'patrol' | 'evening' | 'health' | 'due' | 'weekly'
  tag: string
  titleKey: string
  descKey: string
  icon: 'sun' | 'radar' | 'moon'
  note: string
  recurrence: NonNullable<RoomReminderEntry['recurrence']>
}

const ROUTINE_PRESETS: readonly RoutinePreset[] = [
  {
    id: 'morning',
    tag: '[早间简报]',
    titleKey: 'roomsPresetMorningTitle',
    descKey: 'roomsPresetMorningDesc',
    icon: 'sun',
    note: '[早间简报] 梳理今日待办、进行中的任务与近期需要我关注的事项',
    recurrence: { kind: 'daily', localTime: '09:00' }
  },
  {
    id: 'patrol',
    tag: '[阶段巡视]',
    titleKey: 'roomsPresetPatrolTitle',
    descKey: 'roomsPresetPatrolDesc',
    icon: 'radar',
    note: '[阶段巡视] 检查进行中的后台编码任务、待确认事项与外部通知',
    recurrence: { kind: 'interval', everySeconds: 4 * 3600 }
  },
  {
    id: 'health', tag: '[后台健康检查]', titleKey: 'roomsHealthTitle', descKey: 'roomsHealthDesc', icon: 'radar',
    note: healthNote,
    recurrence: { kind: 'interval', everySeconds: 900 }
  },
  {
    id: 'due', tag: '[待办巡视]', titleKey: 'roomsDueTitle', descKey: 'roomsDueDesc', icon: 'radar',
    note: '[待办巡视] 检查每日笔记中有明确截止时间的逾期或今天到期的未完成任务，仅报告新增事项',
    recurrence: { kind: 'weekly', localTime: '16:00', weekdays: [1, 2, 3, 4, 5] }
  },
  {
    id: 'weekly', tag: '[每周简报]', titleKey: 'roomsWeeklyTitle', descKey: 'roomsWeeklyDesc', icon: 'sun',
    note: '[每周简报] 汇总本周已完成的工作、仍有阻塞的任务和下周优先事项',
    recurrence: { kind: 'weekly', localTime: '17:00', weekdays: [5] }
  },
  {
    id: 'evening',
    tag: '[晚间复盘]',
    titleKey: 'roomsPresetEveningTitle',
    descKey: 'roomsPresetEveningDesc',
    icon: 'moon',
    note: '[晚间复盘] 回顾今日对话进展，提炼值得记住的协作习惯与明日待办',
    recurrence: { kind: 'daily', localTime: '18:30' }
  }
]

export function RoomAutomationsPanel({ room, active, isExternal = false, onPatrol, onConnectProject, dailySettings }: {
  room: Room
  active: boolean
  isExternal?: boolean
  dailySettings?: ReactNode
  onConnectProject?: () => void
  onPatrol: (focus?: string) => Promise<void> | void
}) {
  const { t } = useTranslation('common')
  const [tab, setTab] = useState<'reminders' | 'triggers' | 'github'>('reminders')
  const budget = useWakeBudget(room.id)
  const [gitDraft, setGitDraft] = useState('')
  const [githubDraft, setGithubDraft] = useState(false)
  const [patrolFocus, setPatrolFocus] = useState('')
  const [patrolBusy, setPatrolBusy] = useState(false)
  const [presetBusyId, setPresetBusyId] = useState('')
  const [composerOpen, setComposerOpen] = useState(false)
  const [note, setNote] = useState('')
  const [scheduleKind, setScheduleKind] = useState<'daily' | 'interval' | 'weekly' | 'health'>('daily')
  const [dailyTime, setDailyTime] = useState('09:00')
  const [weekdays, setWeekdays] = useState([1, 2, 3, 4, 5])
  const [onlyChanges, setOnlyChanges] = useState(true)
  const [quiet, setQuiet] = useState(false)
  const [start, setStart] = useState('23:00')
  const [end, setEnd] = useState('08:00')
  const [minutes, setMinutes] = useState(30)
  const local = scheduleKind === 'health' && !isExternal
  const timezone = Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC'
  const [intervalHours, setIntervalHours] = useState(4)
  const [lookAround, setLookAround] = useState(!isExternal)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [status, setStatus] = useState('')
  const [refreshNonce, setRefreshNonce] = useState(0)

  const remindersResource = useAgentResource<{ reminders: RoomReminderEntry[] }>(
    room.conversationKind === 'user_agent' && !isExternal && tab === 'reminders'
      ? `${roomPath(room.id)}/reminders?status=all`
      : null,
    active && !isExternal && tab === 'reminders'
  )

  const triggers = useAgentResource<{ triggers: InboundTrigger[] }>(
    room.conversationKind === 'user_agent' && tab === 'triggers' ? `${roomPath(room.id)}/triggers?limit=30` : null,
    active && tab === 'triggers'
  )

  const cliSample = `kun room trigger ${room.id} --source github --event pr.review_requested --title "Review PR" --mode look_around --wait`
  const reminders = remindersResource.data?.reminders ?? []

  const runPatrol = async (event: FormEvent) => {
    event.preventDefault()
    if (patrolBusy || isExternal) return
    setPatrolBusy(true); setError(''); setStatus('')
    try {
      await onPatrol(patrolFocus.trim() || undefined)
      setPatrolFocus('')
      setStatus(t('roomsAutomationsPatrolQueued'))
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause))
    } finally {
      setPatrolBusy(false)
    }
  }

  const togglePreset = async (preset: RoutinePreset, existing?: RoomReminderEntry) => {
    if (busy || presetBusyId || isExternal) return
    setPresetBusyId(preset.id); setError(''); setStatus('')
    try {
      if (existing && (existing.status === 'scheduled' || existing.status === 'paused')) {
        if (existing.status === 'paused' && !existing.preflight && !await budget.check({ reminderId: existing.reminderId })) return
        await roomsClient.setRoomReminderPaused(room.id, existing, existing.status === 'scheduled')
        setStatus(t(existing.status === 'scheduled' ? 'roomsPresetPausedNotice' : 'roomsPresetResumedNotice'))
      } else {
        const draft = { clientRequestId: roomRequestId(), note: preset.note, timezone,
          recurrence: preset.recurrence, lookAround: true,
          ...(preset.id === 'health' ? { preflight: 'workbench' } : {}),
          ...(['patrol', 'due'].includes(preset.id) ? { onlyChanges: true } : {}) }
        if (!await budget.check(draft)) return
        await roomsRequest(`${roomPath(room.id)}/reminders`, 'POST', draft)
        setStatus(t('roomsAutomationsScheduleCreated'))
      }
      remindersResource.refresh()
      setRefreshNonce((value) => value + 1)
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause))
    } finally {
      setPresetBusyId('')
    }
  }

  const createSchedule = async (event: FormEvent) => {
    event.preventDefault()
    if (busy || presetBusyId || (!local && !note.trim())) return
    setBusy(true); setError(''); setStatus('')
    try {
      const recurrence: RoomReminderEntry['recurrence'] = scheduleKind === 'weekly'
        ? { kind: 'weekly', localTime: dailyTime, weekdays }
        : scheduleKind === 'daily' ? { kind: 'daily', localTime: dailyTime }
          : { kind: 'interval', everySeconds: local ? minutes * 60 : intervalHours * 3600 }
      const draft = { clientRequestId: roomRequestId(), timezone, recurrence,
        note: local ? healthNote : note.trim(),
        ...(quiet ? { quietHours: { start, end } } : {}),
        ...(local ? { preflight: 'workbench', lookAround: true }
          : !isExternal && lookAround ? { lookAround: true, onlyChanges } : {}) }
      if (!await budget.check(draft)) return
      await roomsRequest(`${roomPath(room.id)}/reminders`, 'POST', draft)
      setNote('')
      setComposerOpen(false)
      remindersResource.refresh()
      setRefreshNonce((value) => value + 1)
      setStatus(t('roomsAutomationsScheduleCreated'))
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause))
    } finally {
      setBusy(false)
    }
  }

  const copyCli = async () => {
    setError('')
    try {
      if (!navigator.clipboard?.writeText) throw new Error('Clipboard unavailable')
      await navigator.clipboard.writeText(cliSample)
      setStatus(t('roomsAutomationsCliCopied'))
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause))
    }
  }

  return <div className="flex min-h-0 flex-1 flex-col">
    <nav className="memory-section-tabs mx-3 mt-2 mb-1" aria-label={t('roomsReminders')}>
      <button type="button" aria-current={tab === 'reminders' ? 'page' : undefined} onClick={() => setTab('reminders')}>
        {t('roomsAutomationsTabReminders')}
      </button>
      <button type="button" aria-current={tab === 'triggers' ? 'page' : undefined} onClick={() => setTab('triggers')}>
        {t('roomsAutomationsTabTriggers')}
      </button>
      {!isExternal && isPatrolRoom(room) && <button type="button" aria-current={tab === 'github' ? 'page' : undefined}
        onClick={() => setTab('github')}>GitHub</button>}
    </nav>

    {status ? <p role="status" className="rooms-run-note mx-3 my-1">{status}</p> : null}
    {error ? <p role="alert" className="rooms-run-error mx-3 my-1">{error}</p> : null}

    {tab === 'github' && !isExternal && isPatrolRoom(room) ? <div className="min-h-0 flex-1 space-y-3 overflow-y-auto p-3 text-xs">
      {githubDraft ? <PatrolDraft initial={{ repository: '', check: 'ci', schedule: { every: 'quarterHour', time: '09:00', timeZone: timezone } }}
        onCancel={() => setGithubDraft(false)} onPropose={async config => {
          await proposePatrol(room.id, roomRequestId(), config); setGithubDraft(false)
        }} /> : <button type="button" className="rooms-run-secondary" onClick={() => setGithubDraft(true)}>
        + {t('roomsAutomationsNewSchedule')}</button>}
      {active && <RoomPatrolList key={String(githubDraft)} roomId={room.id} />}
    </div> : tab === 'reminders' ? <div className="min-h-0 flex-1 overflow-y-auto">
      {budget.warning && <div className="sticky top-0 z-10 bg-ds-main p-2">{budget.warning}</div>}
      <div className="space-y-2.5 border-b border-ds-border p-3 text-xs">
        {dailySettings}
        {!isExternal && (gitDraft ? <RoomHealthDraft key={room.privateWorkspace ?? 'no-project'}
          draft={{ requestId: gitDraft, roomId: room.id, text: '', git: true, minutes: 30, quiet: false }}
          workspace={room.privateWorkspace} connect={onConnectProject} close={() => setGitDraft('')}
          onCreated={() => { remindersResource.refresh(); setRefreshNonce(n => n + 1) }} /> :
          <section className="space-y-2 rounded-lg border border-ds-border p-2.5">
            <strong>{t('roomsGitTitle')}</strong>
            <p className="break-all text-ds-muted" title={room.privateWorkspace}>{room.privateWorkspace || t('roomsGitRoot')}</p>
            <p>{t('roomsGitDesc')}</p>
            <div className="flex flex-wrap gap-2">
              {room.privateWorkspace && <button className="rooms-run-secondary" type="button" onClick={() => setGitDraft(roomRequestId())}>
                {t('roomsGitConfigure')}</button>}
              {onConnectProject && <button className="rooms-run-secondary" type="button" onClick={onConnectProject}>
                {t('directConnectProject')}</button>}
            </div>
          </section>)}
        {!isExternal ? <div className="rooms-routine-presets">
          <div className="rooms-routine-presets-head">
            <strong>{t('roomsPresetsHeading')}</strong>
          </div>
          <div className="rooms-routine-preset-grid">
            {ROUTINE_PRESETS.map((preset) => {
              const existing = reminders.find((item) =>
                (item.status === 'scheduled' || item.status === 'paused') && item.note.startsWith(preset.tag)
              )
              const activeState = existing?.status === 'scheduled'
              const pausedState = existing?.status === 'paused'
              const Icon = preset.icon === 'sun' ? Sun : preset.icon === 'moon' ? Moon : Radar
              return (
                <div key={preset.id} className={`rooms-routine-preset-card${activeState ? ' is-enabled' : ''}`}>
                  <span className="rooms-routine-preset-icon" aria-hidden="true"><Icon size={14} /></span>
                  <div className="rooms-routine-preset-copy">
                    <strong>{t(preset.titleKey)}</strong>
                    <small>{t(preset.descKey)}</small>
                  </div>
                  <button
                    type="button"
                    className={`rooms-routine-preset-btn${activeState ? ' is-active' : ''}`}
                    disabled={busy || presetBusyId !== '' || !remindersResource.data}
                    onClick={() => void togglePreset(preset, existing)}
                  >
                    {activeState ? <><Pause size={11} aria-hidden="true" /><span>{t('roomsPresetActivePause')}</span></>
                      : pausedState ? <><Play size={11} aria-hidden="true" /><span>{t('roomsReminderResume')}</span></>
                        : <><Plus size={11} aria-hidden="true" /><span>{t('roomsPresetEnable')}</span></>}
                  </button>
                </div>
              )
            })}
          </div>
        </div> : null}

        {!isExternal ? <form className="flex gap-2" onSubmit={(e) => void runPatrol(e)}>
          <input value={patrolFocus} onChange={(e) => setPatrolFocus(e.target.value)}
            placeholder={t('roomsAutomationsPatrolPlaceholder')}
            className="min-w-0 flex-1 rounded-md border border-ds-border bg-ds-main px-2.5 py-1.5 text-ds-ink" />
          <button type="submit" className="rooms-run-secondary inline-flex items-center gap-1" disabled={patrolBusy}>
            <Radar size={13} aria-hidden="true" /><span>{t('roomsAutomationsPatrolRun')}</span>
          </button>
        </form> : null}

        <div className="flex items-center justify-between">
          <button type="button" className="rooms-run-secondary inline-flex items-center gap-1 text-xs"
            onClick={() => setComposerOpen((open) => !open)}>
            <Plus size={12} aria-hidden="true" /><span>{t('roomsAutomationsNewSchedule')}</span>
          </button>
        </div>

        {composerOpen ? <form className="space-y-2 rounded-lg border border-ds-border bg-ds-main p-2.5" onChange={budget.reset} onSubmit={(e) => void createSchedule(e)}>
          {local ? <><p>{t('roomsHealthDesc')}</p><TrialCheck roomId={room.id} /></> : <textarea rows={2} required maxLength={1000} value={note} onChange={(e) => setNote(e.target.value)}
            placeholder={t('roomsAutomationsScheduleNotePlaceholder')}
            className="w-full rounded border border-ds-border bg-ds-main p-1.5 text-ds-ink" />}
          <div className="flex flex-wrap items-center gap-2">
            <select value={scheduleKind} onChange={(e) => setScheduleKind(e.target.value as typeof scheduleKind)}
              className="rounded border border-ds-border bg-ds-main px-2 py-1 text-ds-ink">
              <option value="daily">{t('roomsAutomationsScheduleDaily')}</option>
              <option value="weekly">{t('roomsPatrolWeekdays')}</option>
              {!isExternal && <option value="health">{t('roomsLocalCheck')}</option>}
              <option value="interval">{t('roomsAutomationsScheduleInterval')}</option>
            </select>
            {local ? <select value={minutes} onChange={e => setMinutes(Number(e.target.value))}>
              {[15, 30, 60].map(n => <option key={n} value={n}>{t('roomsEveryMinutes', { n })}</option>)}
            </select> : scheduleKind !== 'interval' ? (
              <input type="time" required value={dailyTime} onChange={(e) => setDailyTime(e.target.value)}
                className="rounded border border-ds-border bg-ds-main px-2 py-1 text-ds-ink" />
            ) : (
              <input type="number" required min={1} max={24} value={intervalHours}
                onChange={(e) => setIntervalHours(Math.min(24, Math.max(1, Number(e.target.value) || 1)))}
                className="w-20 rounded border border-ds-border bg-ds-main px-2 py-1 text-ds-ink" />
            )}
            {!isExternal && !local ? <label className="inline-flex items-center gap-1 text-ds-ink">
              <input type="checkbox" checked={lookAround} onChange={(e) => setLookAround(e.target.checked)} />
              <span>{t('roomsAutomationsScheduleLookAround')}</span>
            </label> : null}
          </div>
          {scheduleKind === 'weekly' && <div className="flex flex-wrap gap-2">
            {[1, 2, 3, 4, 5, 6, 0].map(day => <label key={day}>
              <input type="checkbox" checked={weekdays.includes(day)} onChange={e => setWeekdays(e.target.checked
                ? [...weekdays, day] : weekdays.filter(d => d !== day))} /> {t('roomsReminderWeekday_' + day)}</label>)}
          </div>}
          {!isExternal && !local && lookAround && <label className="block"><input type="checkbox" checked={onlyChanges}
            onChange={e => setOnlyChanges(e.target.checked)} /> {t('roomsChangesOnly')}</label>}
          <div className="flex flex-wrap items-center gap-1">
            <label><input type="checkbox" checked={quiet} onChange={e => setQuiet(e.target.checked)} /> {t('roomsQuietLabel')}</label>
            {quiet && <><input type="time" required value={start} onChange={e => setStart(e.target.value)} />–
              <input type="time" required value={end} onChange={e => setEnd(e.target.value)} /></>}
            <span className="text-ds-muted">{timezone}</span>
          </div>
          <div className="flex flex-wrap justify-end gap-2">
            <button type="button" className="rooms-run-secondary" onClick={() => { budget.reset(); setComposerOpen(false) }}>{t('roomsCancel')}</button>
            <button type="submit" className="rooms-run-primary" disabled={busy || !!presetBusyId || (!local && !note.trim()) || (quiet && start === end) || (scheduleKind === 'weekly' && !weekdays.length)}>{t('roomsAutomationsScheduleCreate')}</button>
          </div>
        </form> : null}
      </div>
      <RoomReminderList key={`${room.id}:${refreshNonce}`} room={room} active={active} />
    </div> : <div className="min-h-0 flex-1 space-y-3 overflow-y-auto p-3 text-xs">
      <section className="space-y-2 rounded-lg border border-ds-border p-2.5">
        <div className="flex items-center justify-between gap-2">
          <span className="inline-flex items-center gap-1.5 font-medium text-ds-ink"><Terminal size={13} aria-hidden="true" />{t('roomsAutomationsTriggersCliTitle')}</span>
          <button type="button" className="rooms-run-secondary inline-flex items-center gap-1 text-xs" onClick={() => void copyCli()}>
            <Copy size={11} aria-hidden="true" /><span>{t('agentsMarkdownCopy')}</span>
          </button>
        </div>
        <p className="rooms-run-note">{t('roomsAutomationsTriggersCliHint')}</p>
        <pre className="overflow-x-auto rounded bg-ds-main p-2 font-mono text-[11px] text-ds-ink">{cliSample}</pre>
      </section>

      {!triggers.data && !triggers.error ? <p className="rooms-run-note">{t('roomsLoading')}</p> : null}
      {triggers.data && !triggers.data.triggers.length ? <p className="rooms-run-note">{t('roomsAutomationsTriggersEmpty')}</p> : null}
      {triggers.data?.triggers.map((item) => <article key={item.id} className="space-y-1 rounded-lg border border-ds-border p-2.5">
        <div className="flex items-center justify-between gap-2">
          <span className="inline-flex items-center gap-1 font-semibold text-ds-ink">
            <Webhook size={12} aria-hidden="true" />{item.source} · {item.event}
          </span>
          <span className="rounded bg-ds-hover px-1.5 py-0.5 text-[11px] text-ds-muted">{item.mode}</span>
        </div>
        <p className="text-ds-ink">{item.title}</p>
        <p className="text-[11px] text-ds-muted">
          {[item.repository, item.actor, new Date(item.receivedAt).toLocaleString()].filter(Boolean).join(' · ')}
        </p>
      </article>)}
      {triggers.error ? <p role="alert" className="rooms-run-error">{triggers.error}</p> : null}
    </div>}
  </div>
}
