import { useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { CircleStop, Loader2, Pause, Play } from 'lucide-react'
import { KubaiHand as Hand, KubaiSquarePen as Pencil } from '../icons/kubai-main-icons'
import type { AgentDispatchIntentView } from '@shared/agent-dispatch'
import { useAgentDispatchIntent } from './use-agent-dispatch-intent'
import { confirmDialog } from '../../lib/confirm-dialog'

const ghost = 'inline-flex h-8 items-center gap-1.5 rounded-lg px-2.5 text-ds-muted hover:bg-ds-hover hover:text-ds-ink disabled:opacity-50'
const outline = 'inline-flex h-8 items-center gap-1.5 rounded-lg border border-ds-border px-2.5 text-ds-ink hover:bg-ds-hover disabled:opacity-50'

export function AgentDispatchIntentControls({ intentId, initial, onEdit, onChanged, onTakeover, readOnly = false,
  showStatus = true, pausable = false, onStart, saving = false, picking = false, compact = false }: {
  compact?: boolean
  onStart?: () => void
  saving?: boolean
  picking?: boolean
  intentId: string
  initial?: AgentDispatchIntentView
  onEdit?: (intent: AgentDispatchIntentView) => Promise<void> | void
  onChanged?: (intent: AgentDispatchIntentView) => Promise<void> | void
  onTakeover?: (intent: AgentDispatchIntentView) => Promise<void> | void
  readOnly?: boolean
  /** Cards that render their own status badge hide the inline status line. */
  showStatus?: boolean
  /** Offer holding a waiting card without editing it. */
  pausable?: boolean
}) {
  const { t } = useTranslation('common')
  const { intent, busy, error, act } = useAgentDispatchIntent(intentId, initial)
  const [now, setNow] = useState(Date.now)
  useEffect(() => {
    if (!showStatus || intent?.state !== 'countdown') return
    setNow(Date.now())
    const timer = setInterval(() => setNow(Date.now()), 500)
    return () => clearInterval(timer)
  }, [showStatus, intent?.state, intent?.deadline])
  if (!intent) return <p role="status" className="text-xs text-ds-muted">{error || t('dispatchIntent.loading')}</p>
  const pending = ['pending_confirmation', 'countdown', 'paused'].includes(intent.state)
  const active = ['reviewing', 'queued', 'starting', 'uncertain', 'running', 'awaiting_parent', 'stopping'].includes(intent.state)
  const seconds = intent.deadline ? Math.max(0, Math.ceil((Date.parse(intent.deadline) - now) / 1000)) : 0
  const primaryLabel = intent.state === 'paused' && !onStart ? 'dispatchIntent.resume'
    : intent.state === 'countdown' && intent.recommendation.permissionMode === 'full-access'
      ? 'dispatchIntent.startNow' : 'dispatchIntent.confirm'
  const run = async (action: 'start_now' | 'resume' | 'cancel' | 'takeover' | 'pause') => {
    if (compact && intent.target && (action === 'cancel' || action === 'takeover')) {
      const stop = action === 'cancel'
      const ok = await confirmDialog(t(stop ? 'dispatchIntent.confirmStop' : 'dispatchIntent.confirmTakeover',
        { title: intent.recommendation.title }), t(stop ? 'dispatchIntent.stopHint' : 'dispatchIntent.takeoverHint'))
      if (!ok) return
    }
    const next = await act(action)
    if (next) {
      await onChanged?.(next)
      if (action === 'takeover') await onTakeover?.(next)
    }
  }
  const edit = async () => {
    const paused = intent.state === 'paused' ? intent : await act('pause')
    if (paused) await onEdit?.(paused)
  }
  const canTakeOver = intent.target && !intent.takenOver && ['queued', 'running', 'awaiting_parent'].includes(intent.state)
  return <div className={`${showStatus ? 'mt-3 ' : ''}min-w-0 space-y-2 empty:hidden`} data-agent-dispatch-controls data-state={intent.state}>
    {showStatus ? <p role="status" aria-live="polite" className="flex items-center gap-1.5 text-xs text-ds-muted">
      {active ? <Loader2 size={13} className="animate-spin shrink-0" aria-hidden /> : null}
      {intent.state === 'countdown'
        ? t('dispatchIntent.countdown', { seconds })
        : t(`dispatchIntent.status.${intent.state}`)}
    </p> : null}
    {intent.decision?.decision === 'deny' || intent.error ? <p role="alert" className="break-words text-xs text-red-600 dark:text-red-300">
      {intent.error || intent.decision?.reason}
    </p> : null}
    {!readOnly && (pending || active || canTakeOver) ? <div className="flex flex-wrap items-center gap-2 text-[12.5px]">
      {pending ? <button type="button" disabled={busy || saving || picking} onClick={onStart ?? (() => void run(intent.state === 'paused' ? 'resume' : 'start_now'))}
        className="inline-flex h-8 items-center gap-1.5 rounded-lg bg-accent px-3 font-medium text-white transition hover:brightness-110 disabled:opacity-50">
        {saving ? <Loader2 size={12} className="animate-spin" aria-hidden /> : <Play size={12} aria-hidden />}{t(primaryLabel)}
      </button> : null}
      {pending && onEdit ? <button type="button" disabled={busy || saving || picking} onClick={() => void edit()} className={outline}>
        <Pencil size={12} aria-hidden />{t('dispatchIntent.adjust')}
      </button> : null}
      {pausable && intent.state === 'countdown'
        ? <button type="button" disabled={busy} onClick={() => void run('pause')} className={outline}>
          <Pause size={12} aria-hidden />{t('dispatchIntent.pause')}
        </button> : null}
      {canTakeOver ? <button type="button" disabled={busy} onClick={() => void run('takeover')} className={compact ? ghost : outline}>
        <Hand size={12} aria-hidden />{t('dispatchIntent.takeover')}
      </button> : null}
      {(pending || active) && intent.state !== 'stopping' ? <button type="button" disabled={busy} onClick={() => void run('cancel')}
        className={`${ghost} ml-auto ${compact ? 'hover:bg-ds-danger-soft hover:text-ds-status-danger' : ''}`}>
        <CircleStop size={12} aria-hidden />{t(!intent.target ? 'dispatchIntent.cancel' : (intent.target.workerIds?.length ?? 0) > 1 ? 'subagentStopAll' : 'dispatchIntent.stop')}
      </button> : null}
    </div> : null}
    {intent.takenOver ? <p className="text-xs text-ds-muted">{t('dispatchIntent.takenOver')}</p> : null}
    {error ? <p role="alert" className="break-words text-xs text-red-600 dark:text-red-300">{error}</p> : null}
  </div>
}
