import { useState, type ReactElement } from 'react'
import { Check, ChevronDown, CornerDownRight, Pencil, Undo2 } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import type { ReviewComment, ReviewSendRecord } from '@shared/review-comment'
import { finishReviewEdit, reopenReviewComment, resolveReviewComment, setReviewEdit, useReviewStore } from '../../store/review-store'

type ThreadProps = {
  workspaceId: string
  comments: ReviewComment[]
  requests: Array<Pick<ReviewSendRecord, 'requestId' | 'round' | 'target'>>
  resolvedVisible?: boolean
  onMove?: (comment: ReviewComment) => void
}

function CommentRow({ workspaceId, comment, requests, onMove }: Omit<ThreadProps, 'comments'> & {
  comment: ReviewComment
}): ReactElement {
  const { t } = useTranslation('common')
  const id = comment.commentId
  const text = useReviewStore(s => s.workspaces[workspaceId]?.edits?.[id])
  const dirty = useReviewStore(s => s.workspaces[workspaceId]?.dirtyComments[id])
  const busy = useReviewStore(s => Boolean(s.workspaces[workspaceId]?.sending || s.workspaces[workspaceId]?.movingComment))
  const draft = comment.state === 'draft'
  const editing = draft && (text !== undefined || (!comment.body && id.startsWith('local_')))
  const sent = requests.find(r => r.requestId === comment.sentInRequestId)
  const status = draft ? t('reviewCommentDraft') : sent?.target?.kind === 'manager'
    ? t('reviewInComposer') : t('reviewCommentSentRound', { round: sent?.round ?? '?' })
  const finish = (cancel = false): void => finishReviewEdit(workspaceId, comment, cancel)
  return (
    <article className="rv-comment" data-comment-id={id} tabIndex={-1}>
      <div className="rv-comment-head">
        <b className="rv-avatar">{comment.author === 'user' ? t('reviewMe') : 'R'}</b>
        <span className="rv-badge">{status}</span>
        <span>{comment.side === 'old' && `${t('reviewBase')} · `}{t('reviewLine', { line: comment.line })}</span>
        {comment.outdated && <span className="rv-warn">{t('reviewCommentOutdated')}</span>}
        {dirty && !editing && <span>{t('reviewCommentSyncing')}</span>}
        <span className="flex-1" />
        {!editing && <>
          {onMove && draft && !dirty && !comment.anchor.rangeLines && <button type="button" disabled={busy} onClick={() => onMove(comment)}>
            <CornerDownRight />{t('reviewRelocate')}
          </button>}
          {draft && <button type="button" disabled={busy} onClick={() => setReviewEdit(workspaceId, id, comment.body)}>
            <Pencil />{t('reviewCommentEdit')}
          </button>}
          <button type="button" disabled={busy} title={t('reviewCommentResolve')} onClick={() => resolveReviewComment(workspaceId, id)}>
            <Check />{t('reviewCommentResolve')}
          </button>
        </>}
      </div>
      {editing ? <>
        <textarea autoFocus disabled={busy} value={text ?? ''} rows={2} maxLength={4000}
          aria-label={t('reviewCommentPlaceholder')} placeholder={t('reviewCommentPlaceholder')}
          onChange={event => setReviewEdit(workspaceId, id, event.target.value)}
          onKeyDown={event => {
            if (event.nativeEvent?.isComposing) return
            if (event.key === 'Escape' || (event.key === 'Enter' && (event.metaKey || event.ctrlKey))) {
              event.preventDefault()
              event.stopPropagation?.()
              finish()
            }
          }} />
        <div className="rv-comment-head">
          <small>{t('reviewSaveHint')}</small><span className="flex-1" />
          <button type="button" disabled={busy} onClick={() => finish(true)}>{t('cancel')}</button>
          <button type="button" disabled={busy || !text?.trim()} className="rv-primary" onClick={() => finish()}>{t('reviewSaveDraft')}</button>
        </div>
      </> : <p>{comment.body}</p>}
      {comment.outdated && <code>{comment.path}:{comment.line} {comment.anchor.lineText}</code>}
    </article>
  )
}

export function ReviewCommentThread({ comments, resolvedVisible = false, ...props }: ThreadProps): ReactElement | null {
  const { t } = useTranslation('common')
  const [show, setShow] = useState(resolvedVisible)
  const resolved = comments.filter(c => c.state === 'resolved')
  const busy = useReviewStore(s => s.workspaces[props.workspaceId]?.sending)
  const reopen = (id: string): ReactElement => <button type="button" disabled={busy} onClick={() => reopenReviewComment(props.workspaceId, id)}>
    <Undo2 />{t('reviewReopen')}
  </button>
  if (!comments.length) return null
  return <div className="rv-comments">
    {comments.filter(c => c.state !== 'resolved').map(comment => <CommentRow key={comment.commentId} {...props} comment={comment} />)}
    {resolved.length > 0 && <div className="rv-resolved">
      <button type="button" aria-expanded={show} onClick={() => setShow(!show)}>
        <Check />{t('reviewCommentResolved', { count: resolved.length })}<ChevronDown />
      </button>
      {resolved.length === 1 && reopen(resolved[0].commentId)}
      {show && resolved.map(c => <div key={c.commentId} data-comment-id={c.commentId} tabIndex={-1}>
        <p>{c.body}</p>{resolved.length > 1 && reopen(c.commentId)}
      </div>)}
    </div>}
  </div>
}

export function ReviewDetachedComments(props: ThreadProps): ReactElement | null {
  const { t } = useTranslation('common')
  if (!props.comments.length) return null
  return <div className="rv-detached">
    <div className="rv-note">{t('reviewDetached')}</div>
    <ReviewCommentThread {...props} />
  </div>
}
