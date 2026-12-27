import { useEffect, useId, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { ChevronDown, CircleCheck, Pause, Play, Timer } from 'lucide-react'
import { KubaiGitBranch as GitBranch } from '../icons/kubai-main-icons'
import { TaskSuggestionPublicSchema, type TaskSuggestionTaskView, type TaskSuggestionView } from '@shared/task-suggestions'
import type { ToolBlock } from '../../agent/types'
import { useChatStore } from '../../store/chat-store'
import { useTaskSuggestion } from './use-task-suggestion'
import { TaskSuggestionRow } from './TaskSuggestionRow'
import { TaskSuggestionRoute } from './TaskSuggestionRoute'
import { formatClock, taskCardCountdown, taskCardCounts, taskRowPhase, type TaskCardCounts } from './task-suggestion-card-model'
import './task-suggestion-card.css'

const EMPTY_AWAITING: Readonly<Record<string, true>> = {}

function TaskIcon({ done }: { done: boolean }) {
  return <span className="ds-suggest-icon" data-done={done} aria-hidden>
    {done ? <CircleCheck size={18} /> : <svg width="18" height="18" viewBox="0 0 24 24" fill="none"
      stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round">
      <path d="M4 6h15m-3-3 3 3-3 3M4 6v8a4 4 0 0 0 4 4h11m-3-3 3 3-3 3" />
      <circle cx="4" cy="6" r="2" fill="currentColor" />
    </svg>}
  </span>
}

function Countdown({ card, count, compact = false, children }: {
  card: TaskSuggestionView; count: number; compact?: boolean; children?: React.ReactNode
}) {
  const { t } = useTranslation('common')
  const [now, setNow] = useState(Date.now)
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 500)
    return () => clearInterval(timer)
  }, [])
  const countdown = taskCardCountdown(card, now)
  const time = countdown && formatClock(countdown.remainingMs)
  const clock = <span className="ds-suggest-clock" data-task-countdown role="timer">
    <Timer size={18} aria-hidden />{time ? t('taskSuggestion.status.countdown', { time, count }) : t('taskSuggestion.row.suggested')}
  </span>
  if (compact) return clock
  return <div className="ds-suggest-countdown">
    <div className="ds-suggest-bar">{clock}{children}</div>
    {countdown && <div className="ds-suggest-track" aria-hidden><div style={{ width: `${countdown.fraction * 100}%` }} /></div>}
  </div>
}

function Summary({ card, counts, collapsed }: { card: TaskSuggestionView; counts: TaskCardCounts; collapsed: boolean }) {
  const { t } = useTranslation('common')
  if (card.state === 'settled') return <span className="ds-suggest-outcomes" role="status">
    {counts.done > 0 && <span className="text-ds-status-success">{t('taskSuggestion.summary.done', { count: counts.done })}</span>}
    {counts.failed > 0 && <span className="text-ds-status-danger">{t('taskSuggestion.summary.failed', { count: counts.failed })}</span>}
    {counts.ignored > 0 && <span>{t('taskSuggestion.summary.ignored', { count: counts.ignored })}</span>}
  </span>
  if (card.state === 'active') return <span role="status" className="tabular-nums">
    {t('taskSuggestion.status.progress', { done: counts.done, total: counts.total })}
    {collapsed && counts.startFailed > 0 && <span className="text-ds-status-danger"> · {t('taskSuggestion.summary.startFailed', { count: counts.startFailed })}</span>}
  </span>
  if (card.state === 'paused') return <span>{t('taskSuggestion.status.paused')}</span>
  if (!collapsed) return <span className="ds-suggest-hint">{t('taskSuggestion.meta.hint')}</span>
  if (card.state === 'countdown') return <Countdown card={card} count={counts.suggested} compact />
  return <span>{t('taskSuggestion.status.pending', { count: counts.suggested })}</span>
}

function WorktreeSummary({ tasks }: { tasks: TaskSuggestionTaskView[] }) {
  const { t } = useTranslation('common')
  const shared = tasks.every(task => !task.worktree)
  return <span className="ds-suggest-worktree"><GitBranch size={15} aria-hidden />
    {shared ? t('taskSuggestion.meta.worktreeOff') : tasks.every(task => task.worktree)
      ? t('taskSuggestion.options.worktree') : t('taskSuggestion.meta.mixedWorktrees')}
  </span>
}

function CardContent({ card, locked, busy, error, act }: {
  card: TaskSuggestionView; locked: boolean; busy: boolean; error: string; act: ReturnType<typeof useTaskSuggestion>['act']
}) {
  const { t } = useTranslation('common')
  const awaiting = useChatStore((state) => state.awaitingUserInputThreadIds) ?? EMPTY_AWAITING
  const listId = useId()
  const [collapsed, setCollapsed] = useState(card.state === 'settled')
  const [unchecked, setUnchecked] = useState<string[]>([])
  const [editing, setEditing] = useState<string | null>(null)
  const settled = card.state === 'settled'
  const countdown = card.state === 'countdown'
  const counts = taskCardCounts(card)
  const pending = card.tasks.filter(task => task.state === 'suggested')
  const selected = pending.filter(task => countdown || !unchecked.includes(task.id))
  const ids = selected.map(task => task.id)
  const disabled = busy || editing !== null
  const canStart = !locked && pending.length > 0
  const configTasks = selected.length ? selected : pending.length ? pending : card.tasks
  const workspaceName = card.workspace.split(/[\\/]/).filter(Boolean).pop()
  const title = t('taskSuggestion.title')
  const summary = <Summary card={card} counts={counts} collapsed={collapsed} />
  const heading = <><TaskIcon done={counts.done === counts.total} /><span className="ds-suggest-title" title={card.reason}>{title}</span></>
  const start = () => {
    if (canStart && !disabled && ids.length) void act('start', { taskIds: ids })
  }
  const route = <TaskSuggestionRoute key={ids.join(',')} tasks={configTasks} workspace={card.workspace}
    editable={canStart && !countdown && !!ids.length} busy={busy || (editing !== null && editing !== 'batch')}
    editing={editing === 'batch'} onEdit={open => setEditing(open ? 'batch' : null)} act={act} />
  return <section className="ds-suggest" data-task-suggestion-card data-intent-id={card.intentId} data-state={card.state}>
    {collapsed ? <button type="button" className="ds-suggest-head ds-suggest-collapsed" aria-expanded={false}
      onClick={() => setCollapsed(false)}>{heading}{summary}
      {settled && (counts.done > 0 || counts.failed > 0) && <span className="ds-suggest-results">{t('taskSuggestion.actions.viewResult')}</span>}
      <ChevronDown size={15} className="ml-auto" aria-hidden />
    </button> : <>
      <header className="ds-suggest-head">
        {heading}{summary}
        <div className="ds-suggest-tools">
          {canStart && card.state !== 'active' && <>
            <button type="button" className="ds-suggest-btn" disabled={disabled} onClick={() => void act('ignore')}>
              {t('taskSuggestion.actions.dismiss')}
            </button>
            <span className="ds-suggest-divider" aria-hidden />
          </>}
          <button type="button" className="ds-suggest-btn ds-suggest-square" aria-label={t('taskSuggestion.actions.collapse')}
            aria-expanded aria-controls={listId} disabled={editing !== null} onClick={() => setCollapsed(true)}>
            <ChevronDown size={16} className="rotate-180" aria-hidden />
          </button>
        </div>
      </header>
      <ol id={listId} data-task-suggestion-rows>
        {card.tasks.map(task => <TaskSuggestionRow key={task.id} task={task} card={card} locked={locked} act={act}
          phase={taskRowPhase(task, awaiting)} checked={ids.includes(task.id)} busy={busy} editing={editing}
          onEdit={open => setEditing(open ? task.id : null)}
          onCheck={checked => setUnchecked(prev => checked ? prev.filter(id => id !== task.id) : [...prev, task.id])} />)}
      </ol>
      {!settled && <footer className="ds-suggest-footer">
        <div className="ds-suggest-bar">
          <div className="ds-suggest-settings">
            {pending.length ? route : workspaceName && <span className="truncate" title={card.workspace}>{workspaceName}</span>}
            <span className="ds-suggest-divider" aria-hidden />
            <WorktreeSummary tasks={configTasks} />
            {card.autoStarted && <span className="inline-flex items-center gap-1"><Timer size={14} aria-hidden />{t('taskSuggestion.meta.autoStarted')}</span>}
          </div>
          {!pending.length && route}
          {canStart && !countdown && <>
            {card.state === 'paused' && <button type="button" className="ds-suggest-btn" disabled={disabled || ids.length !== pending.length}
              onClick={() => void act('resume')}>{t('taskSuggestion.actions.resume')}</button>}
            <button type="button" className="ds-suggest-btn ds-suggest-run" data-task-start-all disabled={disabled || !ids.length} onClick={start}>
              {ids.length > 0 && <Play size={13} fill="currentColor" aria-hidden />}
              {!ids.length ? t('taskSuggestion.actions.select') : ids.length === 1 ? t('taskSuggestion.actions.startOne')
                : t('taskSuggestion.actions.startSelected', { count: ids.length })}
            </button>
          </>}
        </div>
        {countdown && <Countdown card={card} count={pending.length}>
          {canStart && <>
            <button type="button" className="ds-suggest-btn ds-suggest-outline ml-auto" disabled={busy} onClick={() => void act('pause')}>
              <Pause size={14} aria-hidden />{t('taskSuggestion.actions.pause')}
            </button>
            <button type="button" className="ds-suggest-btn ds-suggest-run" disabled={disabled} onClick={start}>{t('taskSuggestion.actions.startNow')}</button>
          </>}
        </Countdown>}
        {(card.state === 'suggested' || countdown) && <p className="ds-suggest-narrow-hint">{t('taskSuggestion.meta.hint')}</p>}
      </footer>}
    </>}
    {error && <p role="alert" className="px-4 pb-3 text-xs text-ds-status-danger">{error}</p>}
  </section>
}

/** The card owns the selection; events/polls update the rows without resetting user choices. */
export function TaskSuggestionCard({ block, readOnly }: { block: ToolBlock; readOnly: boolean }) {
  const { t } = useTranslation('common')
  const activeThreadId = useChatStore((state) => state.activeThreadId)
  const id = block.meta!.taskSuggestionId as string
  const parsed = TaskSuggestionPublicSchema.safeParse(block.meta?.taskSuggestion)
  const { card, act, busy, error } = useTaskSuggestion(id, parsed.success ? parsed.data : undefined)
  if (!card) return <section className="ds-suggest p-4" role="status">{error || t('taskSuggestion.loading')}</section>
  const locked = readOnly || activeThreadId !== card.source.threadId
  return <CardContent key={`${id}:${card.state === 'settled'}:${locked}`} card={card} locked={locked} busy={busy} error={error} act={act} />
}
