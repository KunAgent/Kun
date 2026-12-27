import { useId, useRef, useState, type ReactElement } from 'react'
import { ArrowUpRight, History, Send } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import type { ReviewComment, ReviewSendTarget } from '@shared/review-comment'
import type { TaskWorkspaceRecord } from '@shared/task-workspace'
import { saveReviewEditors, unsentComments, sendReviewBatch, useReviewStore, type WorkspaceReview } from '../../store/review-store'
import { useChatStore } from '../../store/chat-store'
import { buildReviewRequestAttachment } from '../../agent/review-composer-context'
import { ReviewConfirm } from './ReviewConfirm'

type TargetChoice = ReviewSendTarget['kind']
const targets: TargetChoice[] = ['worker', 'manager', 'new-worker']

// IDs change on the first successful sync. Compare what the user actually previewed.
function fingerprint(review: WorkspaceReview): string {
  return JSON.stringify([review.revision, unsentComments(review).map(c => [c.path, c.side, c.line, c.body, c.outdated])])
}

export function ReviewSendMenu({ binding, onJump }: {
  binding: TaskWorkspaceRecord
  onJump: (comment: ReviewComment) => void
}): ReactElement | null {
  const { t } = useTranslation('common')
  const { workspaceId, unitId } = binding
  const review = useReviewStore(s => s.workspaces[workspaceId])
  const [preview, setPreview] = useState<string>()
  const [history, setHistory] = useState(false)
  const [target, setTarget] = useState<TargetChoice>('worker')
  const [note, setNote] = useState('')
  const [localError, setLocalError] = useState<string>()
  const submitting = useRef(false)
  const group = useId()
  if (!review?.commentsLoaded) return null
  const drafts = unsentComments(review)
  const effectiveTarget = target === 'worker' && !unitId ? 'manager' : target
  const busy = Boolean(review.sending || review.loading || review.movingComment || review.actionPending || review.error)
  const lastSent = review.lastSent
  const targetLabel = (kind: TargetChoice): string => t(kind === 'worker' ? 'reviewSendWorker' : kind === 'manager' ? 'reviewSendManager' : 'reviewSendNewWorker')
  const open = (): void => {
    saveReviewEditors(workspaceId)
    setLocalError(undefined)
    setPreview(fingerprint(useReviewStore.getState().workspaces[workspaceId]))
  }
  const changed = preview !== undefined && preview !== fingerprint(review)
  const send = async (): Promise<void> => {
    const live = useReviewStore.getState().workspaces[workspaceId]
    if (submitting.current || busy || !drafts.length || !live || preview !== fingerprint(live)) return
    submitting.current = true
    setLocalError(undefined)
    const origin = useChatStore.getState()
    const originThreadId = origin.activeThreadId
    const originRoute = origin.route
    try {
      const sendTarget: ReviewSendTarget = effectiveTarget === 'worker'
        ? { kind: 'worker', workerId: unitId! } : { kind: effectiveTarget }
      const response = await sendReviewBatch(workspaceId, sendTarget, note.trim() || undefined, true)
      if (!response) return
      setPreview(undefined)
      setNote('')
      // The manager option prepares an attachment. It never submits a chat turn.
      if (response.composerContext) {
        const chat = useChatStore.getState()
        const workspaceRoot = chat.threads.find(thread => thread.id === binding.ownerThreadId)?.workspace ?? binding.sourceRoot
        const attachment = await buildReviewRequestAttachment({ workspaceRoot, response, commentCount: response.request.commentIds.length })
        const stillInScope = (): boolean => {
          const current = useChatStore.getState()
          return current.route === originRoute &&
            (current.activeThreadId === originThreadId || current.activeThreadId === binding.ownerThreadId)
        }
        if (!stillInScope() || !attachment) { setLocalError(t('reviewManagerPreparedElsewhere')); return }
        if (chat.activeThreadId !== binding.ownerThreadId) {
          await chat.selectThread(binding.ownerThreadId, { selectionGuard: stillInScope })
        }
        if (!stillInScope() || useChatStore.getState().activeThreadId !== binding.ownerThreadId) return
        useChatStore.getState().attachComposerContext({ attachment, workspaceRoot, threadId: binding.ownerThreadId })
      }
    } catch (cause) {
      setLocalError(cause instanceof Error ? cause.message : String(cause))
    } finally {
      submitting.current = false
    }
  }
  const message = localError || review.sendError
  const status = review.sending ? t('reviewSendSending') : message || (lastSent && (lastSent.targetKind === 'manager'
    ? t('reviewManagerPrepared', { round: lastSent.round })
    : t('reviewSendDone', { target: targetLabel(lastSent.targetKind), round: lastSent.round })))
  const pending = t('reviewSendPending', { count: drafts.length })
  return <div className="rv-send flex items-center gap-2">
    {status && <span role="status" className={message ? 'rv-del' : 'rv-add'} title={status}>{status}</span>}
    {review.requests.length > 0 && <button type="button" className="rv-icon" title={t('reviewReceipts')}
      aria-label={t('reviewReceipts')} onClick={() => setHistory(true)}><History /></button>}
    {drafts.length > 0 && <button type="button" aria-haspopup="dialog" className="rv-send-trigger" onClick={open} disabled={busy}>
      <Send />{pending}
    </button>}
    {history && <ReviewConfirm title={t('reviewReceipts')} onCancel={() => setHistory(false)}>
      {review.requests.slice().reverse().map(r => <article key={r.requestId} className="rv-receipt">
        <b>{r.target.kind === 'manager' ? t('reviewManagerPrepared', { round: r.round })
          : t('reviewSendDone', { target: targetLabel(r.target.kind), round: r.round })}</b>
        <small>{new Date(r.sentAt).toLocaleString()} · {r.commentIds.length} {t('reviewCommentList')}</small>
        {r.note && <p>{r.note}</p>}
        {r.userReport && <p>{r.userReport}</p>}
      </article>)}
    </ReviewConfirm>}
    {preview !== undefined && <ReviewConfirm title={`${t('reviewSendPreview')} · ${pending}`}
      action={effectiveTarget === 'manager' ? t('reviewConfirmComposer') : t('reviewConfirmSend')}
      disabled={busy || changed || !drafts.length} onCancel={() => setPreview(undefined)} onConfirm={() => void send()}>
      <p>{binding.label || binding.branch || workspaceId} · <code>{review.revision?.contentHash?.slice(0, 8) || t('reviewRevision_unknown')}</code></p>
      <div className="rv-preview-list">{drafts.map(c => {
        const missing = !review.files.some(f => f.path === c.path)
        return <button type="button" key={c.commentId} disabled={busy || !review.files.length} title={t('reviewJump')}
          onClick={() => { setPreview(undefined); onJump(c) }}>
          <code>{c.path}:{c.line} · {t(c.side === 'old' ? 'reviewBase' : 'reviewRevision_current')} <ArrowUpRight /></code>
          <span>{c.body}</span>
          {(missing || c.outdated) && <small className="rv-warn">{t(missing ? 'reviewCommentMissing' : 'reviewPreviewOutdated')}</small>}
        </button>
      })}</div>
      <fieldset disabled={busy} className="rv-targets"><legend>{t('reviewSendTo')}</legend>
        {targets.map(kind => <label key={kind}>
          <input type="radio" name={group} disabled={kind === 'worker' && !unitId} checked={effectiveTarget === kind} onChange={() => setTarget(kind)} />
          {targetLabel(kind)}
        </label>)}
        <p>{t(effectiveTarget === 'manager' ? 'reviewExplainManager' : effectiveTarget === 'worker' ? 'reviewExplainWorker' : 'reviewExplainNew')}</p>
      </fieldset>
      <label>{t('reviewPreviewNote')}<textarea disabled={busy} value={note} onChange={e => setNote(e.target.value)} rows={2}
        maxLength={8000} placeholder={t('reviewSendNotePlaceholder')} /></label>
      {(changed || message) && <p role="alert" className="rv-del">{changed ? t('reviewPreviewChanged') : message}</p>}
    </ReviewConfirm>}
  </div>
}
