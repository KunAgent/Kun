import { useCallback, useEffect, useId, useState } from 'react'
import { createPortal } from 'react-dom'
import { useTranslation } from 'react-i18next'
import {
  ArrowUpRight, Check, ChevronDown, CircleAlert, CircleCheck, CircleSlash, Copy,
  CornerDownRight, Loader2, MoreHorizontal, RotateCcw, Split, X
} from 'lucide-react'
import { KubaiClock as Clock, KubaiHand as Hand } from '../icons/kubai-main-icons'
import type { TaskSuggestionTaskView, TaskSuggestionView } from '@shared/task-suggestions'
import { useChatStore } from '../../store/chat-store'
import { COMPOSER_PREFILL_EVENT, type ComposerPrefillDetail } from '../../artifacts/composer-prefill'
import { TaskWorkspaceRetention } from '../TaskWorkspaceRetention'
import { useTaskWorktreeRecord } from '../use-task-worktree-record'
import { TaskSuggestionRowDetail } from './TaskSuggestionRowDetail'
import { minutesSince, taskBriefPlainText, taskRowEditable, type TaskRowPhase } from './task-suggestion-card-model'
import { useComposerPickerPopover } from './use-composer-picker-popover'
import type { useTaskSuggestion } from './use-task-suggestion'

type Act = ReturnType<typeof useTaskSuggestion>['act']

export function openTaskThread(threadId: string | undefined): void {
  if (threadId) void useChatStore.getState().selectThread(threadId)
}

function StartMenu({ task, disabled, act }: { task: TaskSuggestionTaskView; disabled: boolean; act: Act }) {
  const { t } = useTranslation('common')
  const [open, setOpen] = useState(false)
  const close = useCallback(() => setOpen(false), [])
  const { triggerRef, menuRef, menuStyle } = useComposerPickerPopover({
    open, onClose: close, preferredWidth: 238, estimatedHeight: 162, align: 'end', preferredSide: 'below'
  })
  useEffect(() => {
    if (disabled) close()
    else if (open) menuRef.current?.querySelector('button')?.focus({ preventScroll: true })
  }, [open, disabled, close, menuRef])
  const brief = () => taskBriefPlainText(task, {
    goal: t('taskSuggestion.brief.goal'), scope: t('taskSuggestion.brief.scope'), done: t('taskSuggestion.brief.done')
  })
  const run = (fn: () => unknown) => () => {
    if (disabled) return
    close()
    triggerRef.current?.focus({ preventScroll: true })
    void fn()
  }
  return <>
    <button type="button" ref={triggerRef} disabled={disabled} data-task-more={task.id}
      className="ds-suggest-btn ds-suggest-square" aria-label={`${t('taskSuggestion.actions.more')} · ${task.title}`}
      aria-haspopup="menu" aria-expanded={open} onClick={() => setOpen(!open)}>
      <MoreHorizontal size={18} aria-hidden />
    </button>
    {open && !disabled && createPortal(<div ref={menuRef} style={menuStyle} role="menu" aria-label={task.title}
      className="ds-suggest-menu fixed z-50 overflow-y-auto rounded-xl border border-ds-border bg-ds-card p-1.5 shadow-[var(--ds-shadow-overlay)]"
      onKeyDown={event => {
        if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return
        event.preventDefault()
        const items = Array.from(event.currentTarget.querySelectorAll('button'))
        const index = items.indexOf(document.activeElement as HTMLButtonElement)
        items[(index + (event.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length]?.focus()
      }}>
      <button type="button" role="menuitem" data-task-start={task.id} onClick={run(() => act('start', { taskIds: [task.id] }))}>
        <Split size={14} aria-hidden />{t('taskSuggestion.menu.session')}
      </button>
      <button type="button" role="menuitem" onClick={run(async () => {
        if (await act('continue_here', { taskId: task.id })) {
          window.dispatchEvent(new CustomEvent<ComposerPrefillDetail>(COMPOSER_PREFILL_EVENT, { detail: { text: brief() } }))
        }
      })}><CornerDownRight size={14} aria-hidden />{t('taskSuggestion.menu.here')}</button>
      <button type="button" role="menuitem" onClick={run(() => navigator.clipboard?.writeText(brief()))}>
        <Copy size={14} aria-hidden />{t('taskSuggestion.menu.copy')}</button>
      <div className="mx-1 my-1 border-t border-ds-border-muted" />
      <button type="button" role="menuitem" onClick={run(() => act('ignore', { taskIds: [task.id] }))}>
        <X size={14} aria-hidden />{t('taskSuggestion.menu.ignore')}</button>
    </div>, document.body)}
  </>
}

const phases = {
  suggested: [Clock, 'text-ds-muted'], starting: [Loader2, 'text-ds-status-running'],
  running: [Loader2, 'text-ds-status-running'], waiting: [Hand, 'text-ds-status-warning'],
  done: [CircleCheck, 'text-ds-status-success'], failed: [CircleAlert, 'text-ds-status-danger'],
  start_failed: [CircleAlert, 'text-ds-status-danger'], cancelled: [CircleSlash, 'text-ds-muted'],
  ignored: [CircleSlash, 'text-ds-muted'], here: [CornerDownRight, 'text-ds-muted']
} as const

function Subtitle({ task, phase }: { task: TaskSuggestionTaskView; phase: TaskRowPhase }) {
  const { t } = useTranslation('common')
  const [now, setNow] = useState(Date.now)
  useEffect(() => {
    if (phase !== 'running') return
    setNow(Date.now())
    const timer = setInterval(() => setNow(Date.now()), 30_000)
    return () => clearInterval(timer)
  }, [phase])
  const minutes = minutesSince(task.startedAt, now)
  if (phase === 'start_failed') return <span className="ds-suggest-sub text-ds-status-danger">
    {t('taskSuggestion.row.start_failed')}{task.failure && `: ${t(`taskSuggestion.failure.${task.failure.code}`)} · ${task.failure.message}`}
  </span>
  const duration = task.startedAt && task.settledAt
    ? Math.max(1, Math.round((Date.parse(task.settledAt) - Date.parse(task.startedAt)) / 60_000)) : null
  const parts = task.result ? [
    duration ? t('taskSuggestion.report.duration', { minutes: duration }) : '',
    task.result.changedFiles ? t('taskSuggestion.report.changedFiles', { count: task.result.changedFiles }) : '',
    task.branch ? t('taskSuggestion.report.branch', { branch: task.branch }) : '', task.result.error
  ] : [task.area, phase === 'running' && minutes ? t('taskSuggestion.row.runningFor', { minutes }) : '']
  const text = parts.filter(Boolean).join(' · ')
  return text ? <span className={`ds-suggest-sub ${phase === 'failed' ? 'text-ds-status-danger' : 'text-ds-muted'}`}>{text}</span> : null
}

export function TaskSuggestionRow({ card, task, phase, locked, busy, act, editing, onEdit, checked, onCheck }: {
  card: TaskSuggestionView; task: TaskSuggestionTaskView; phase: TaskRowPhase
  locked: boolean; busy: boolean; act: Act; editing: string | null
  onEdit: (open: boolean) => void; checked: boolean; onCheck: (checked: boolean) => void
}) {
  const { t } = useTranslation('common')
  const [open, setOpen] = useState(false)
  const detailsId = useId()
  const record = useTaskWorktreeRecord(task.worktree ? task.threadId : undefined, task.state, task.taskWorkspaceId)
  const pending = phase === 'suggested'
  const countdown = card.state === 'countdown'
  const editable = !locked && !countdown && taskRowEditable(task)
  const disabled = busy || editing !== null
  const [Icon, tone] = phases[phase]
  return <li className="ds-suggest-item" data-task-suggestion-row={task.id} data-state={task.state}>
    <div className={`ds-suggest-row ${pending ? 'ds-suggest-pending' : 'ds-suggest-progress'}`}>
      {pending && editable ? <label className="ds-suggest-check">
        <input type="checkbox" aria-label={task.title} data-task-select={task.id} checked={checked} disabled={disabled}
          onChange={event => onCheck(event.currentTarget.checked)} />
        <Check size={14} strokeWidth={2.7} aria-hidden />
      </label> : <span className={`ds-suggest-state ${tone}`}>
        <Icon size={pending ? 16 : 19} className={phase === 'running' || phase === 'starting' ? 'motion-safe:animate-spin' : ''} aria-hidden />
      </span>}
      <div className="ds-suggest-desc">
        <button type="button" className="ds-suggest-name" data-task-details={task.id} disabled={editing === task.id}
          aria-expanded={open} aria-controls={open ? detailsId : undefined} onClick={() => setOpen(!open)}
          title={open ? t('taskSuggestion.actions.hideDetails') : t('taskSuggestion.actions.details')}>
          <span>{task.title}</span><ChevronDown size={13} aria-hidden />
        </button>
        <Subtitle task={task} phase={phase} />
      </div>
      {pending && editable ? <StartMenu task={task} disabled={disabled} act={act} /> : !pending && <div className="ds-suggest-actions">
        {phase === 'start_failed' && editable ? <>
          <button type="button" disabled={disabled} className="ds-suggest-btn ds-suggest-outline" onClick={() => void act('retry', { taskId: task.id })}>
            <RotateCcw size={14} aria-hidden />{t('taskSuggestion.actions.retry')}</button>
          {task.worktree && <button type="button" disabled={disabled} className="ds-suggest-btn"
            onClick={() => void act('retry', { taskId: task.id, changes: { worktree: false } })}>{t('taskSuggestion.actions.noWorktree')}</button>}
        </> : phase !== 'start_failed' && <span className={tone}>{t(`taskSuggestion.row.${phase}`)}</span>}
        {task.threadId && phase !== 'starting' && phase !== 'start_failed' && <button type="button" className="ds-suggest-btn"
          onClick={() => openTaskThread(task.threadId)} data-task-open={task.id}>
          {phase === 'done' ? t('taskSuggestion.actions.viewResult') : t('taskSuggestion.actions.open')}<ArrowUpRight size={14} aria-hidden />
        </button>}
      </div>}
    </div>
    {record && <div className="pb-2.5"><TaskWorkspaceRetention key={record.workspaceId} record={record} readOnly={locked} /></div>}
    {open && <div id={detailsId}>
      <TaskSuggestionRowDetail task={task} workspace={card.workspace} editable={editable} editing={editing === task.id}
        busy={busy || (editing !== null && editing !== task.id)} onEdit={onEdit} act={act} />
      {countdown && !locked && pending && <button type="button" className="ds-suggest-btn ds-suggest-link mb-2" disabled={busy}
        onClick={() => void act('pause')}>{t('taskSuggestion.actions.pauseToEdit')}</button>}
    </div>}
  </li>
}
