import { useCallback, useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import {
  AlarmClock,
  AlertCircle,
  Check,
  ChevronDown,
  CircleStop,
  ExternalLink,
  KanbanSquare,
  Loader2,
  Play,
  RotateCcw,
  ShieldAlert
} from 'lucide-react'
import {
  KubaiClock as Clock,
  KubaiCode as Code,
  KubaiEye as Eye,
  KubaiFileDiff as FilePen,
  KubaiFilePlus as FilePlus
} from '../icons/kubai-main-icons'
import type { Room, RoomMessage, WorkbenchLinkEntry, WorkbenchLinkKind } from '@shared/rooms-api'
import { workbenchClient } from './workbench-client'
import { openWorkbenchLinkTarget, workbenchOpenTarget } from './workbench-navigation'
import { subscribeRoomEvents } from './useRoomEvents'
import { initialWorkbenchTaskDraft, WorkbenchTaskOptions, type WorkbenchTaskDraft } from './WorkbenchTaskOptions'
import { kunToolPermissionModeFromSettings } from '@shared/app-settings'
import { WorkbenchTaskAgentIdentity } from './WorkbenchTaskAgent'
import { workbenchModelComplete } from './workbench-agent-selection'
import { WorkbenchSeriesRuns } from './WorkbenchSeriesRuns'
import { RoomPopover } from './RoomPopover'
import { AgentDispatchIntentControls } from '../chat/AgentDispatchIntentControls'
import { agentDispatchClient, publishAgentDispatchIntent } from '../../agent/agent-dispatch-client'
import { taskWorkspacePathUnavailable } from '@shared/task-workspace'
import { useTaskWorktreeRecord } from '../use-task-worktree-record'
import { TaskWorkspaceRetention } from '../TaskWorkspaceRetention'
import { TaskWorkspaceHistory } from '../TaskWorkspaceHistory'
import { WorkbenchReceiptHeader } from './WorkbenchReceiptHeader'
import { WorkbenchTaskRecord } from './WorkbenchTaskRecord'
import { isWorkbenchReceipt, workbenchConclusion } from './workbench-handoffs'
import './rooms-workbench.css'

const KIND_ICON: Record<WorkbenchLinkKind, typeof Code> = {
  code_task: Code, work_task: FilePen, work_document: FilePlus, work_edit: FilePen, board_card: KanbanSquare, watch: Eye,
  schedule_series: Code
}
const KIND_LABEL: Record<WorkbenchLinkKind, string> = {
  code_task: 'roomsWorkbenchCode', work_task: 'roomsWorkbenchWorkTask', work_document: 'roomsWorkbenchDocument',
  work_edit: 'roomsWorkbenchEdit', board_card: 'roomsWorkbenchBoard', watch: 'roomsWorkbenchWatch', schedule_series: 'roomsWorkbenchSeries'
}
const CONFIRM_LABEL: Record<WorkbenchLinkKind, string> = {
  code_task: 'roomsWorkbenchStart', work_task: 'roomsWorkbenchStart', work_document: 'roomsWorkbenchCreate',
  work_edit: 'roomsWorkbenchApply', board_card: 'roomsWorkbenchAdd', watch: 'roomsWorkbenchStart', schedule_series: 'roomsWorkbenchStart'
}
const basename = (path?: string): string => path?.split(/[\\/]/).filter(Boolean).at(-1) ?? ''
const plainText = (value: string): string => value.replace(/\*\*(.+?)\*\*/g, '$1').replace(/\n{3,}/g, '\n\n').trim()
const SNOOZABLE_STATUSES = new Set(['awaiting_confirmation', 'needs_attention', 'plan_ready', 'waiting', 'missed'])
function snoozeTargetIso(kind: '30m' | '2h' | 'tomorrow'): string {
  const now = new Date()
  if (kind === '30m') return new Date(now.getTime() + 30 * 60_000).toISOString()
  if (kind === '2h') return new Date(now.getTime() + 2 * 3_600_000).toISOString()
  const next = new Date(now)
  next.setDate(next.getDate() + 1)
  next.setHours(9, 0, 0, 0)
  return next.toISOString()
}

/**
 * A Code/Work hand-off an Agent proposed or started. The card reads the durable
 * link record, so it stays correct across reloads and while the user is in Code.
 * Dispatch decisions and deadlines live in Kun; the card only displays them.
 */
export function RoomWorkbenchTaskCard({ room, message, answeredRequests, reviewLink, onReviewRefresh }: {
  room: Room | Pick<Room, 'id' | 'privateExecutionPolicy'>
  message: RoomMessage | Pick<RoomMessage, 'workbenchLinkId' | 'body'>
  /** In the drawer, re-read through the sharing-checked source, including after an edit. */
  reviewLink?: WorkbenchLinkEntry
  onReviewRefresh?: () => Promise<void>
  /** Root requests the Agent already answered in the conversation; their outcome is not repeated here. */
  answeredRequests?: ReadonlySet<string>
}) {
  const { t } = useTranslation('common')
  const linkId = message.workbenchLinkId
  const [localLink, setLink] = useState<WorkbenchLinkEntry>()
  const link = reviewLink ?? localLink
  const [missing, setMissing] = useState(false)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [editing, setEditing] = useState(false)
  const [draft, setDraft] = useState<WorkbenchTaskDraft | null>(null)
  const [expanded, setExpanded] = useState(false)
  const [detailsOpen, setDetailsOpen] = useState(Boolean(reviewLink))
  const [noteDone, setNoteDone] = useState(false)
  const [now, setNow] = useState(Date.now)
  const busyRef = useRef(false)
  const threadId = link?.threadId
  const taskWorkspace = useTaskWorktreeRecord(['code_task', 'schedule_series'].includes(link?.kind ?? '') ? threadId : undefined, link?.status)
  const [historyFor, setHistoryFor] = useState<string>()

  const refresh = useCallback(async (signal?: AbortSignal) => {
    if (!linkId) return
    if (onReviewRefresh) return onReviewRefresh()
    try {
      setLink(await workbenchClient.get(room.id, linkId, signal))
      setMissing(false)
    } catch (cause) {
      if (signal?.aborted) return
      if ((cause as { status?: number }).status === 404) setMissing(true)
      else setError(cause instanceof Error ? cause.message : String(cause))
    }
  }, [room.id, linkId, onReviewRefresh])

  useEffect(() => {
    if (onReviewRefresh) return
    const controller = new AbortController()
    void refresh(controller.signal)
    const off = subscribeRoomEvents((event) => {
      if (event.roomId !== room.id) return
      if (event.kind === 'workbench.link.updated' && (event.payload as { linkId?: string } | undefined)?.linkId === linkId) void refresh()
    })
    return () => { controller.abort(); off() }
  }, [refresh, room.id, linkId, onReviewRefresh])

  useEffect(() => {
    if (!link?.activity?.startedAt || !['queued', 'running', 'needs_attention'].includes(link.status)) return
    const timer = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(timer)
  }, [link?.activity?.startedAt, link?.status])

  useEffect(() => {
    const dailyNote = link?.request.dailyNote
    const bridge = typeof window !== 'undefined' ? window.kunGui?.dailyNotes : undefined
    if (!dailyNote || !bridge || link?.status !== 'completed') return
    void bridge.getTaskStatus({ day: dailyNote.day, taskText: dailyNote.taskText, linkId: link.id })
      .then(res => setNoteDone(res.done)).catch(() => undefined)
  }, [link?.id, link?.request.dailyNote, link?.status])

  const act = useCallback(async (task: () => Promise<WorkbenchLinkEntry | void>) => {
    if (busyRef.current) return
    busyRef.current = true
    setBusy(true)
    setError('')
    try {
      const next = await task()
      if (onReviewRefresh) await onReviewRefresh()
      else if (next) setLink(next)
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause))
      await refresh()
    } finally { busyRef.current = false; setBusy(false) }
  }, [refresh, onReviewRefresh])

  if (!linkId || missing) return <section className="rooms-workbench-card" role="note"><p>{message.body}</p><small>{t('roomsWorkbenchUnavailable')}</small></section>
  if (!link) return <section className="rooms-workbench-card" aria-busy="true"><p>{message.body}</p></section>

  const { request, status, kind } = link
  const reconnecting = status === 'waiting' && link.waitReason === 'disconnect'
  const Icon = KIND_ICON[kind]
  const project = basename(request.workspaceRoot)
  const opens = taskWorkspace && taskWorkspacePathUnavailable(taskWorkspace) ? null : workbenchOpenTarget(link)
  const longRunning = kind === 'code_task' || kind === 'work_task' || kind === 'schedule_series'
  const permissionCeiling = link.dispatchAuthority ? kunToolPermissionModeFromSettings(link.dispatchAuthority) :
    room.privateExecutionPolicy ? kunToolPermissionModeFromSettings(room.privateExecutionPolicy) : 'ask-for-approval'
  const codeTask = kind === 'code_task' || kind === 'schedule_series'
  const invalidDraft = editing && (!draft?.title.trim() || !workbenchModelComplete(draft?.execution.model))
  const patrol = link.origin.kind === 'user' && link.origin.action === 'github_patrol'
  const showsOptions = !patrol && longRunning && ['awaiting_confirmation', 'scheduled', 'active', 'paused'].includes(status)
  const resultText = link.result?.finalExcerpt?.trim() || link.result?.summary || ''
  // Work that needs nothing from the user is one line; only a pending decision keeps the full card.
  const receipt = !editing && isWorkbenchReceipt(link)
  const answered = Boolean(link.outcomeRequestId && answeredRequests?.has(link.outcomeRequestId))
  const showDetails = !receipt || detailsOpen
  const conclusion = receipt && status === 'completed' && !answered && !detailsOpen ? workbenchConclusion(resultText) : ''
  const goal = request.goal && kind !== 'work_document' && kind !== 'work_edit' ? plainText(request.goal) : ''
  const collapsible = goal.length > 140 || (request.acceptance?.length ?? 0) > 60 || goal.split('\n').length > 3
  const startEditing = () => {
    void act(async () => {
      if (link.dispatchIntentId) {
        const intent = await agentDispatchClient.get(link.dispatchIntentId)
        if (intent.state !== 'paused') publishAgentDispatchIntent(await agentDispatchClient.act(intent, 'pause'))
      }
      setDraft(initialWorkbenchTaskDraft(request))
      setEditing(true)
    })
  }
  const cancelEditing = () => void act(async () => {
    if (link.dispatchIntentId) {
      let intent = await agentDispatchClient.get(link.dispatchIntentId)
      if (intent.state === 'paused') {
        try {
          intent = await agentDispatchClient.act(intent, 'resume')
        } catch (cause) {
          // Another host action may have resumed or settled the dispatch after
          // our read. Discarding a local draft must not repeat that action.
          const current = await agentDispatchClient.get(link.dispatchIntentId).catch(() => undefined)
          if (!current || current.state === 'paused') throw cause
          intent = current
        }
      }
      publishAgentDispatchIntent(intent)
    }
    setEditing(false)
    setDraft(null)
  })
  const confirm = () => act(async () => {
    if (patrol) return workbenchClient.confirm(link)
    const chosen = draft ?? initialWorkbenchTaskDraft(request)
    const edits = { title: chosen.title.trim() || request.title, goal: chosen.goal.trim(),
      ...(kind === 'code_task' || kind === 'schedule_series' ? { isolation: chosen.isolation } : {}),
      execution: kind === 'work_task' ? { ...chosen.execution, mode: 'direct' as const, orchestration: 'direct' as const } : chosen.execution,
      schedule: chosen.schedule, report: chosen.report }
    const next = status === 'awaiting_confirmation' ? await workbenchClient.confirm(link, edits) : await workbenchClient.update(link, edits)
    setEditing(false)
    setDraft(null)
    return next
  })

  const snoozeControl = link.snoozedUntil && Date.parse(link.snoozedUntil) > now ? (
        <button type="button" className="is-ghost" disabled={busy} onClick={() => void act(() => workbenchClient.snooze(link, null))}>
          <AlarmClock size={13} />{t('roomsWorkbenchUnsnooze')}
        </button>
      ) : SNOOZABLE_STATUSES.has(status) && !editing ? (
        <RoomPopover
          label={t('roomsWorkbenchSnooze')}
          align="end"
          width={164}
          disabled={busy}
          className="rooms-workbench-snooze-trigger"
          trigger={<><AlarmClock size={13} aria-hidden="true" /><span>{t('roomsWorkbenchSnooze')}</span></>}
        >
          {(close) => <div className="rooms-menu-list">
            <button type="button" onClick={() => { close(); void act(() => workbenchClient.snooze(link, snoozeTargetIso('30m'))) }}>{t('roomsWorkbenchSnooze30m')}</button>
            <button type="button" onClick={() => { close(); void act(() => workbenchClient.snooze(link, snoozeTargetIso('2h'))) }}>{t('roomsWorkbenchSnooze2h')}</button>
            <button type="button" onClick={() => { close(); void act(() => workbenchClient.snooze(link, snoozeTargetIso('tomorrow'))) }}>{t('roomsWorkbenchSnoozeTomorrow')}</button>
          </div>}
        </RoomPopover>
      ) : null
  const stopButton = (status === 'queued' || status === 'running' || status === 'needs_attention') && kind !== 'watch' && longRunning && !link.dispatchIntentId ? <button type="button" disabled={busy}
        onClick={() => void act(() => workbenchClient.cancel(link))}><CircleStop size={14} />{t('roomsWorkbenchStop')}</button> : null
  const openButton = opens && status !== 'awaiting_confirmation' && status !== 'dismissed' ? <button type="button" className={status === 'needs_attention' ? 'is-primary' : ''}
        onClick={() => void openWorkbenchLinkTarget(link).catch((cause) => setError(cause instanceof Error ? cause.message : String(cause)))}>
        <ExternalLink size={14} />{t(opens === 'code' ? 'roomsWorkbenchOpenCode' : opens === 'board' ? 'roomsWorkbenchOpenBoard' : 'roomsWorkbenchOpenWork')}</button> : null

  return <section className="rooms-workbench-card" data-status={status} data-kind={kind} data-receipt={receipt || undefined}
    aria-label={`${t(KIND_LABEL[kind])}: ${request.title}`}>
    {receipt ? <WorkbenchReceiptHeader link={link} project={project} now={now} open={detailsOpen}
      onToggle={() => setDetailsOpen(!detailsOpen)}>{stopButton}{openButton}</WorkbenchReceiptHeader> : <header>
      <span className="rooms-workbench-status" role="status">
        {status === 'awaiting_confirmation' && !link.dispatchIntentId ? <AlertCircle size={13} aria-hidden="true" /> : null}
        {status === 'waiting' ? <Clock size={12} aria-hidden="true" /> : null}
        {status === 'needs_attention' ? <ShieldAlert size={12} aria-hidden="true" /> : null}
        {status === 'failed' || status === 'recovery_required' ? <AlertCircle size={12} aria-hidden="true" /> : null}
        {link.dispatchIntentId && status === 'awaiting_confirmation' ? null : t(reconnecting ? 'roomsWorkbenchReconnectPending' : `roomsWorkbenchStatus_${status}`)}
      </span>
      <span className="rooms-workbench-kind"><Icon size={13} aria-hidden="true" />{t(KIND_LABEL[kind])}</span>
    </header>}
    {conclusion ? <p className="rooms-workbench-conclusion">{conclusion}</p> : null}
    {editing && draft ? <div className="rooms-workbench-edit">
      <input className="rooms-workbench-title-input" value={draft.title} maxLength={160} aria-label={t('roomsWorkbenchTitleLabel')}
        title={t('roomsWorkbenchTitleLabel')} onChange={(event) => setDraft({ ...draft, title: event.target.value })} />
      <textarea value={draft.goal} maxLength={8000} aria-label={t('roomsWorkbenchGoalLabel')} title={t('roomsWorkbenchGoalLabel')}
        onChange={(event) => setDraft({ ...draft, goal: event.target.value })} />
      {request.acceptance ? <div className="rooms-workbench-acceptance"><strong>{t('roomsWorkbenchAcceptance')}</strong>
        <p>{plainText(request.acceptance)}</p></div> : null}
      <WorkbenchTaskOptions draft={draft} onChange={setDraft} editing onEdit={startEditing} code={kind === 'code_task' || kind === 'schedule_series'}
        permissionCeiling={permissionCeiling} allowSchedule={!link.dispatchIntentId} />
    </div> : showDetails ? <>
      {receipt ? null : <h4>{request.title}</h4>}
      {codeTask ? <WorkbenchTaskAgentIdentity model={request.execution?.model} /> : null}
      {goal || request.acceptance ? <div className="rooms-workbench-body" data-expanded={expanded || !collapsible}>
        {goal ? <p className="rooms-workbench-goal">{goal}</p> : null}
        {request.acceptance ? <div className="rooms-workbench-acceptance"><strong>{t('roomsWorkbenchAcceptance')}</strong>
          <p>{plainText(request.acceptance)}</p></div> : null}
        {collapsible ? <button type="button" className="rooms-workbench-more" aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>
          {t(expanded ? 'roomsWorkbenchShowLess' : 'roomsWorkbenchShowMore')}
          <ChevronDown size={13} aria-hidden="true" /></button> : null}
      </div> : null}
      <div className="rooms-workbench-meta">
        {project && kind !== 'watch' && !showsOptions ? <span title={request.workspaceRoot}>{t(kind === 'code_task' || kind === 'board_card' ? 'roomsWorkbenchProject' : 'roomsWorkbenchWorkspace')}: {project}</span> : null}
        {request.dailyNote ? <span>{t('dailyNotes.title')}: {request.dailyNote.day}</span> : null}
        {request.relativePath ? <span title={request.relativePath}>{request.relativePath}</span> : null}
        {request.isolation === 'worktree' && !showsOptions ? <span>{t('roomsWorkbenchIsolated')}</span> : null}
        {request.mode === 'plan' && longRunning && !showsOptions ? <span>{t('roomsWorkbenchPlanMode')}</span> : null}
        {kind === 'board_card' && request.board?.priority ? <span>{request.board.priority}</span> : null}
        {kind === 'board_card' && request.board?.category ? <span>{request.board.category}</span> : null}
      </div>
      {showsOptions ? <WorkbenchTaskOptions draft={initialWorkbenchTaskDraft(request)} onChange={setDraft} editing={false} onEdit={startEditing}
        code={kind === 'code_task' || kind === 'schedule_series'} permissionCeiling={permissionCeiling} project={project}
        allowSchedule={!link.dispatchIntentId} /> : null}
      {kind === 'work_document' && request.content ? <pre className="rooms-workbench-preview" aria-label={t('roomsWorkbenchPreview')}>{request.content.slice(0, 1200)}{request.content.length > 1200 ? '…' : ''}</pre> : null}
      {kind === 'board_card' && request.board?.description ? <p className="rooms-workbench-goal">{request.board.description}</p> : null}
      {kind === 'work_edit' ? <div className="rooms-workbench-edits">
        {(request.edits ?? []).slice(0, 6).map((edit, index) => <div key={index} className="rooms-workbench-diff">
          <del>{edit.oldText.slice(0, 400)}</del><ins>{edit.newText.slice(0, 400)}</ins>
        </div>)}
      </div> : null}
    </> : null}
    {showDetails && link.userTookOver && (status === 'running' || status === 'queued' || status === 'needs_attention') ? <p className="rooms-workbench-note">{t('roomsWorkbenchTookOver')}</p> : null}
    {status === 'waiting' && link.waitUntil ? <p className="rooms-workbench-waiting" role="status">
      <Clock size={14} aria-hidden="true" />
      <span>
        <strong>{t(reconnecting ? 'roomsWorkbenchReconnectAt' : 'roomsWorkbenchWaitingUntil', {
          time: new Date(link.waitUntil).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: reconnecting ? '2-digit' : undefined })
        })}</strong>
        {link.waitDetail ? ` · ${link.waitDetail}` : ''}
      </span>
    </p> : null}
    {link.snoozedUntil && Date.parse(link.snoozedUntil) > now ? <p className="rooms-workbench-snoozed" role="status">
      <AlarmClock size={13} aria-hidden="true" />
      <span>{t('roomsWorkbenchSnoozedUntil', { time: new Date(link.snoozedUntil).toLocaleString([], { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' }) })}</span>
    </p> : null}
    {status === 'needs_attention' && link.attention ? <p className="rooms-workbench-attention" role="alert">
      <ShieldAlert size={14} aria-hidden="true" />
      <span><strong>{t(link.attention.kind === 'approval' ? 'roomsWorkbenchApproval' : 'roomsWorkbenchQuestion')}</strong> {link.attention.summary}</span>
    </p> : null}
    {status === 'completed' && showDetails ? <WorkbenchTaskRecord link={link} text={resultText} /> : null}
    {status === 'recovery_required' ? <p className="rooms-workbench-note">{link.error || t('roomsWorkbenchRecovery')}</p> : null}
    {link.scheduledFor && ['scheduled', 'active', 'paused'].includes(status) ? <p className="rooms-workbench-note">
      {t('roomsWorkbenchNextRun')}: {new Date(link.scheduledFor).toLocaleString()}</p> : null}
    {status === 'plan_ready' && link.planPath ? <p className="rooms-workbench-note">{link.planPath}</p> : null}
    {showDetails && link.goal ? <p className="rooms-workbench-note">{t('roomsWorkbenchGoalProgress')}: {link.goal.status} · {link.goal.tokensUsed}
      {link.goal.tokenBudget ? ` / ${link.goal.tokenBudget}` : ''} tokens</p> : null}
    {link.activity?.startedAt && status === 'needs_attention' ? <p className="rooms-workbench-note" role="status">
      {link.activity.action ? `${link.activity.action} · ` : ''}{Math.max(0, Math.floor((now - Date.parse(link.activity.startedAt)) / 1000))}s
    </p> : null}
    {kind === 'schedule_series' && link.recentRunIds?.length ? <WorkbenchSeriesRuns roomId={room.id} ids={link.recentRunIds} /> : null}
    {(status === 'failed') && link.error ? <p className="rooms-workbench-error" role="alert">{link.error}</p> : null}
    {editing && !workbenchModelComplete(draft?.execution.model) ? <p className="rooms-workbench-note" role="status">{t('roomsWorkbenchAgentChooseModel')}</p> : null}
    {error ? <p className="rooms-workbench-error" role="alert">{error}</p> : null}
    {link.dispatchIntentId && !editing && showDetails ? <AgentDispatchIntentControls intentId={link.dispatchIntentId} showStatus={!receipt}
      onEdit={startEditing} onChanged={() => refresh()} readOnly={link.userTookOver === true} /> : null}
    {showDetails && link.dispatchReplacementReason ? <p className="rooms-workbench-note">{link.dispatchReplacementReason}</p> : null}
    <div className="rooms-workbench-actions">
      {snoozeControl ? <span className="rooms-workbench-actions-lead">{snoozeControl}</span> : null}
      {link.dispatchIntentId && editing ? <>
        <button type="button" disabled={busy} onClick={cancelEditing}>{t('roomsWorkbenchCancelEdit')}</button>
        <button type="button" className="is-primary" disabled={busy || invalidDraft} onClick={() => void confirm()}>{t('roomsWorkbenchSave')}</button>
      </> : null}
      {status === 'awaiting_confirmation' && !link.dispatchIntentId ? <>
        <button type="button" className="is-ghost" disabled={busy} onClick={() => void act(() => workbenchClient.dismiss(link))}>{t('roomsWorkbenchDismiss')}</button>
        {editing ? <button type="button" disabled={busy} onClick={() => { setEditing(false); setDraft(null) }}>{t('roomsWorkbenchCancelEdit')}</button> : null}
        <button type="button" className="is-primary" disabled={busy || invalidDraft} onClick={() => void confirm()}>
          {busy ? <Loader2 size={14} className="animate-spin" /> : <Play size={14} />}{draft?.schedule?.kind === 'recurring' ? t('roomsWorkbenchCreateSchedule') :
            draft?.schedule?.kind === 'once' ? t('roomsWorkbenchSchedule') : t(CONFIRM_LABEL[kind])}
        </button>
      </> : null}
      {['scheduled', 'active', 'paused', 'missed'].includes(status) ? <>
        <button type="button" disabled={busy} onClick={() => void act(() => workbenchClient.runNow(link))}>{t('roomsWorkbenchRunNow')}</button>
        {editing ? <><button type="button" disabled={busy} onClick={() => { setEditing(false); setDraft(null) }}>{t('roomsWorkbenchCancelEdit')}</button>
          <button type="button" className="is-primary" disabled={busy || invalidDraft} onClick={() => void confirm()}>{t('roomsWorkbenchSave')}</button></> : null}
        {kind === 'schedule_series' ? <button type="button" disabled={busy} onClick={() => void act(() => status === 'paused' ? workbenchClient.resume(link) : workbenchClient.pause(link))}>
          {t(status === 'paused' ? 'roomsWorkbenchResume' : 'roomsWorkbenchPause')}</button> : null}
        {status === 'missed' ? <button type="button" disabled={busy} onClick={() => void act(() => workbenchClient.skip(link))}>{t('roomsWorkbenchSkip')}</button> : null}
        <button type="button" disabled={busy} onClick={() => void act(() => workbenchClient.cancel(link))}>{t(kind === 'schedule_series' ? 'roomsWorkbenchEnd' : 'roomsWorkbenchStop')}</button>
      </> : null}
      {status === 'plan_ready' ? <button type="button" className="is-primary" disabled={busy} onClick={() => void act(() => workbenchClient.build(link))}>{t('roomsWorkbenchBuildPlan')}</button> : null}
      {status === 'waiting' ? <>
        <button type="button" className="is-primary" disabled={busy} onClick={() => void act(() => workbenchClient.runNow(link))}>
          <RotateCcw size={13} />{t('roomsWorkbenchResumeNow')}
        </button>
        <button type="button" disabled={busy} onClick={() => void act(() => workbenchClient.cancel(link))}>
          <CircleStop size={14} />{t('roomsWorkbenchStop')}
        </button>
      </> : null}
      {receipt ? null : stopButton}
      {status === 'completed' && request.dailyNote && typeof window !== 'undefined' && window.kunGui?.dailyNotes ? (
        <button type="button" disabled={busy || noteDone} onClick={() => void act(async () => {
          const updated = await window.kunGui?.dailyNotes?.setTaskDone({
            day: request.dailyNote!.day, taskText: request.dailyNote!.taskText, linkId: link.id, done: true
          })
          if (updated) setNoteDone(true)
        })}><Check size={14} />{t(noteDone ? 'dailyNotes.todoCompleted' : 'dailyNotes.completeTodo')}</button>
      ) : null}
      {receipt ? null : openButton}
    </div>
    {showDetails && taskWorkspace && threadId ? (
      <>
        <TaskWorkspaceRetention key={taskWorkspace.workspaceId} record={taskWorkspace}
          onViewHistory={() => setHistoryFor(historyFor === taskWorkspace.workspaceId ? undefined : taskWorkspace.workspaceId)} />
        {historyFor === taskWorkspace.workspaceId ? <TaskWorkspaceHistory key={historyFor}
          projectPath={taskWorkspace.repositoryRoot || taskWorkspace.sourceRoot} readOnly /> : null}
      </>
    ) : null}
  </section>
}
