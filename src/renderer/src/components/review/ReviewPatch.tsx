import { Fragment, memo, useMemo, useRef, useState, type ReactElement } from 'react'
import { ChevronsDownUp, ChevronsUpDown, GitBranch } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import type { TaskWorkspaceDiffFileResponse } from '@shared/task-workspace'
import type { ReviewComment, ReviewCommentSide, ReviewSendRecord } from '@shared/review-comment'
import { createReviewDraft, moveReviewDraft, setReviewEdit, useReviewStore } from '../../store/review-store'
import { ReviewCommentGutter } from './ReviewCommentGutter'
import { ReviewCommentThread, ReviewDetachedComments } from './ReviewCommentThread'
import { ReviewConfirm } from './ReviewConfirm'
import { reviewPatch, type PatchLine } from './review-patch'
import { lineContent, useReviewSyntax } from './review-syntax'

export type AttributionMark = { color: string; title: string }

type Props = {
  workspaceId: string
  detail: TaskWorkspaceDiffFileResponse
  split: boolean
  comments: ReviewComment[]
  requests: ReviewSendRecord[]
  attribution?: Map<number, AttributionMark>
  baseRevision?: string
  revision?: string
  incremental?: boolean
}

export const ReviewPatch = memo(function ReviewPatch({ workspaceId, detail, split, comments, requests, attribution, baseRevision, revision, incremental }: Props): ReactElement {
  const { t } = useTranslation('common')
  const hunks = useMemo(() => reviewPatch(detail), [detail])
  const syntax = useReviewSyntax(detail)
  const [expanded, setExpanded] = useState<Record<number, number>>({})
  const root = useRef<HTMLDivElement>(null)
  const [source, setSource] = useState<string>()
  const [destination, setDestination] = useState<PatchLine>()
  const [error, setError] = useState(false)
  const current = useReviewStore(s => s.workspaces[workspaceId]?.revision)
  const busy = useReviewStore(s => Boolean(s.workspaces[workspaceId]?.movingComment || s.workspaces[workspaceId]?.sending || s.workspaces[workspaceId]?.loading))
  const moving = comments.find(c => c.commentId === source && c.state === 'draft')
  const cancelMove = (): void => { setDestination(undefined); setSource(undefined); setError(false) }
  const onMove = current?.completeness === 'complete' && current.contentHash && detail.status !== 'deleted' && !moving
    ? (c: ReviewComment): void => {
      setSource(c.commentId)
      requestAnimationFrame(() => root.current?.querySelector<HTMLElement>('.rv-pick')?.focus())
    } : undefined
  const confirm = async (): Promise<void> => {
    if (!current || !destination?.newNo || !moving || busy) return
    const ok = await moveReviewDraft(workspaceId, moving.commentId, destination.newNo, destination.text, current)
    if (!ok) { setError(true); return }
    cancelMove()
    requestAnimationFrame(() => {
      const node = Array.from(root.current?.querySelectorAll<HTMLElement>('[data-comment-id]') ?? [])
        .find(el => el.dataset.commentId === moving.commentId)
      node?.focus({ preventScroll: true })
      node?.scrollIntoView?.({ block: 'nearest' })
    })
  }
  if (!hunks.length) return <>
    <p className="rv-note rv-warn" role="status">{t('reviewLoadError')}</p>
    <pre className="rv-raw">{detail.patch}</pre>
    <ReviewDetachedComments workspaceId={workspaceId} comments={comments} requests={requests} />
  </>
  const byLine = new Map<string, ReviewComment[]>()
  const detached = new Set(comments)
  for (const c of comments) {
    if (c.outdated || (incremental && c.side === 'old')) continue
    const key = `${c.side}:${c.line}`
    const group = byLine.get(key) ?? []
    group.push(c)
    byLine.set(key, group)
  }
  const cell = (line: PatchLine | undefined, lines: PatchLine[], slot?: ReviewCommentSide): ReactElement => {
    if (!line) return <div className="rv-gap" aria-hidden="true" />
    const side = slot ?? (line.tone === 'del' ? 'old' : 'new')
    const number = (side === 'old' ? line.oldNo : line.newNo)!
    const thread = [
      ...(slot !== 'old' && line.newNo !== null ? byLine.get(`new:${line.newNo}`) ?? [] : []),
      ...(slot !== 'new' && line.oldNo !== null ? byLine.get(`old:${line.oldNo}`) ?? [] : [])
    ].filter(c => c.anchor.lineText === line.text)
    for (const comment of thread) detached.delete(comment)
    const pick = moving && side === 'new' && line.text.length <= 2000
    const enabled = !busy && line.text.length <= 2000 && (moving ? pick : !(incremental && side === 'old'))
    const addComment = (): void => {
      if (!enabled) return
      if (moving) { setDestination(line); setError(false); return }
      const existing = thread.find(c => c.side === side && c.state === 'draft')
      if (existing) {
        const buffer = useReviewStore.getState().workspaces[workspaceId]?.edits?.[existing.commentId]
        setReviewEdit(workspaceId, existing.commentId, buffer ?? existing.body)
        return
      }
      const sameSide = lines.filter(l => (side === 'old' ? l.oldNo : l.newNo) !== null)
      const i = sameSide.indexOf(line)
      // A long neighbour must not prevent a valid comment from syncing.
      const context = (nearby: PatchLine[]): string[] => nearby.every(l => l.text.length <= 2000) ? nearby.map(l => l.text) : []
      createReviewDraft(workspaceId, {
        path: detail.path, side, line: number,
        anchor: {
          lineText: line.text,
          before: context(sameSide.slice(Math.max(0, i - 3), i)),
          after: context(sameSide.slice(i + 1, i + 4))
        }
      })
    }
    const mark = line.newNo !== null && slot !== 'old' ? attribution?.get(line.newNo) : undefined
    const lineNumber = (n: number | null, title?: string): ReactElement => n === null ? <span className="rv-no" /> : (
      <button type="button" tabIndex={-1} className="rv-no" disabled={!enabled} title={title ?? t('reviewAddComment')}
        style={title && mark ? { boxShadow: `inset 3px 0 0 ${mark.color}` } : undefined} onClick={addComment}>{n}</button>
    )
    return <div className={`rv-cell rv-${line.tone}`}>
      <div className="rv-line group" tabIndex={0} data-row-key={`${side}:${number}`} onKeyDown={event => {
        if (event.key === 'c' && !event.ctrlKey && !event.metaKey && !event.altKey && event.target === event.currentTarget) {
          event.preventDefault()
          addComment()
        }
      }}>
        {enabled ? <ReviewCommentGutter commentCount={thread.length} onAdd={addComment} /> : <span className="w-4 shrink-0" />}
        {slot !== 'new' && lineNumber(line.oldNo)}
        {slot !== 'old' && lineNumber(line.newNo, mark?.title)}
        <span className="rv-sign" aria-hidden="true">{line.tone === 'add' ? '+' : line.tone === 'del' ? '−' : ''}</span>
        <code>{lineContent(line, syntax)}</code>
        {pick && <button className="rv-pick" type="button" disabled={busy} aria-label={`${t('reviewRelocate')} · ${number}`} onClick={addComment} />}
      </div>
      {thread.length > 0 && <div className="rv-thread"><ReviewCommentThread workspaceId={workspaceId} comments={thread} requests={requests} onMove={onMove} /></div>}
    </div>
  }
  return (
    <div ref={root} className={split ? 'rv-patch rv-split' : 'rv-patch'} onKeyDown={event => {
      if (moving && !destination && event.key === 'Escape') { event.stopPropagation(); cancelMove() }
    }}>
      {moving && <div className="rv-move" role="status">{t('reviewPickLine')}<button type="button" disabled={busy} onClick={cancelMove}>{t('cancel')}</button></div>}
      {moving && destination && <ReviewConfirm title={`${t('reviewRelocate')} · ${t('reviewLine', { line: destination.newNo })}`}
        action={t('reviewMoveConfirm')} disabled={busy || error} onCancel={() => setDestination(undefined)} onConfirm={() => void confirm()}>
        <p>{moving.body}</p>
        <div className="rv-route"><code>{detail.path}</code></div>
        <pre><span className="rv-del">− {moving.line}  {moving.anchor.lineText}</span>{'\n'}<span className="rv-add">+ {destination.newNo}  {destination.text}</span></pre>
        {error && <p role="alert" className="rv-del">{t('reviewMoveError')}</p>}
      </ReviewConfirm>}
      {split && <div className="rv-versions">
        <span><GitBranch />{t(incremental ? 'reviewPrevious' : 'reviewBase')} <code>{baseRevision?.slice(0, 8)}</code></span>
        <span><GitBranch />{t('reviewRevision_current')} <code>{revision?.slice(0, 8)}</code></span>
      </div>}
      {hunks.map(({ header, context, lines, pairs }, index) => {
        const shown = Math.min(expanded[index] ?? 0, context.length)
        const next = Math.min(context.length - shown, 100)
        // Keep anchored lines visible when returning to a file with collapsed context.
        // Index by line number instead of expanding a whole (possibly huge) gap.
        const visible = new Set(context.slice(0, shown))
        if (context.length > shown) {
          for (const c of comments) {
            if (c.outdated || (incremental && c.side === 'old')) continue
            const first = c.side === 'old' ? context[0].oldNo : context[0].newNo
            const line = first === null ? undefined : context[c.line - first]
            if (line?.text === c.anchor.lineText) visible.add(line)
          }
        }
        const rows = [...visible].sort((a, b) => a.newNo! - b.newNo!)
        return <Fragment key={index}>
          <div className="rv-hunk">
            <code title={header}>{header}</code>
            {shown > 0 && <button type="button" onClick={() => setExpanded({ ...expanded, [index]: 0 })}>
              <ChevronsDownUp />{t('reviewHideContext', { lines: shown })}
            </button>}
            {next > 0 && <button type="button" onClick={() => setExpanded({ ...expanded, [index]: shown + next })}>
              <ChevronsUpDown />{t('reviewShowContext', { lines: next })}
            </button>}
          </div>
          {rows.map((line, i) => <Fragment key={`context-${line.newNo}`}>
            {i > 0 && rows[i - 1].newNo! + 1 !== line.newNo && <div className="rv-hunk"><code>⋯</code></div>}
            <div className="rv-row">
              {split ? <>{cell(line, context, 'old')}{cell(line, context, 'new')}</> : cell(line, context)}
            </div>
          </Fragment>)}
          {rows.length > 0 && rows.at(-1) !== context.at(-1) && <div className="rv-hunk"><code>⋯</code></div>}
          {split ? pairs.map((pair, i) => <div key={i} className="rv-row">
            {cell(pair.left, lines, 'old')}{cell(pair.right, lines, 'new')}
          </div>) : lines.map((line, i) => <div className="rv-row" key={i}>{cell(line, lines)}</div>)}
        </Fragment>
      })}
      <ReviewDetachedComments workspaceId={workspaceId} comments={[...detached]} requests={requests} onMove={onMove} />
    </div>
  )
})
