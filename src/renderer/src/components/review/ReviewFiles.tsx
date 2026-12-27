import { forwardRef, useEffect, useId, useImperativeHandle, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { ArrowLeft, ArrowRight, ChevronDown, ChevronsDownUp, ChevronsUpDown, Columns2, ListTree, Rows2, Search } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import type { TaskWorkspaceRecord } from '@shared/task-workspace'
import type { ReviewComment } from '@shared/review-comment'
import { setReviewViewMode, setReviewFileViewed, setReviewFilesExpanded, type WorkspaceReview } from '../../store/review-store'
import { ReviewFileTree, reviewFileGroups } from './ReviewFileTree'
import { ReviewDiffBlock } from './ReviewDiffBlock'
import { ReviewDetachedComments } from './ReviewCommentThread'

export type ReviewNavigator = { jump: (comment: ReviewComment) => void }
type Props = { review: WorkspaceReview; binding: TaskWorkspaceRecord; wide: boolean }

/** Compact panels keep the continuous diff; wide panes focus on one file at a time. */
export const ReviewFiles = forwardRef<ReviewNavigator, Props>(function ReviewFiles({ review, binding, wide }, ref) {
  const { t } = useTranslation('common')
  const { workspaceId } = binding
  const { files, expandedPaths, viewMode, progress } = review
  const tree = useRef<HTMLElement>(null)
  const trigger = useRef<HTMLButtonElement>(null)
  const scroll = useRef<HTMLDivElement>(null)
  const offsets = useRef(new Map<string, number>())
  const id = useId()
  const [pinned, setPinned] = useState(true)
  const [popup, setPopup] = useState(false)
  const [selected, setSelected] = useState('')
  const [filter, setFilter] = useState('')
  const [unviewed, setUnviewed] = useState(false)
  const [jump, setJump] = useState<{ path: string; commentId?: string }>()
  const open = wide ? pinned : popup
  const active = files.some(f => f.path === selected) ? selected : files[0]?.path
  const added = files.reduce((sum, f) => sum + f.insertions, 0)
  const removed = files.reduce((sum, f) => sum + f.deletions, 0)
  const bars = Math.round(5 * added / (added + removed || 1))
  const expanded = files.some(f => expandedPaths[f.path] ?? !f.tooLarge)
  const ids = useMemo(() => reviewFileGroups(files, filter, unviewed ? progress?.viewed : undefined)
    .flatMap(([, group]) => group.map(f => f.path)), [files, filter, unviewed, progress])
  const missing = useMemo(() => {
    const paths = new Set(files.map(f => f.path))
    return review.comments.filter(c => !paths.has(c.path))
  }, [files, review.comments])
  const pos = ids.indexOf(active)
  const changed = progress?.changed.size ?? 0
  const viewed = progress?.viewed.size ?? 0

  useEffect(() => {
    if (wide) setPopup(false)
  }, [wide])
  useEffect(() => {
    if (!popup || !tree.current) return
    const doc = tree.current.ownerDocument
    const dismiss = (event: Event): void => {
      if (!tree.current?.contains(event.target as Node) && !trigger.current?.contains(event.target as Node)) setPopup(false)
    }
    doc.addEventListener('pointerdown', dismiss)
    doc.addEventListener('focusin', dismiss)
    return () => {
      doc.removeEventListener('pointerdown', dismiss)
      doc.removeEventListener('focusin', dismiss)
    }
  }, [popup])

  const find = (): void => {
    if (wide) setPinned(true)
    else setPopup(true)
    requestAnimationFrame(() => { const input = tree.current?.querySelector('input'); input?.focus(); input?.select() })
  }
  const pick = (path: string, commentId?: string): void => {
    if (!files.some(f => f.path === path)) return
    if (wide && scroll.current) offsets.current.set(active, scroll.current.scrollTop)
    if (!ids.includes(path)) { setFilter(''); setUnviewed(false) }
    setSelected(path)
    setPopup(false)
    setReviewFilesExpanded(workspaceId, true, path)
    setJump({ path, commentId })
  }
  useImperativeHandle(ref, () => ({ jump: c => {
    if (files.some(f => f.path === c.path)) pick(c.path, c.commentId)
    else setJump({ path: c.path, commentId: c.commentId })
  } }))
  useLayoutEffect(() => {
    const host = scroll.current
    if (!jump || !host) return
    const block = Array.from(host.querySelectorAll<HTMLElement>('[data-review-path]')).find(el => el.dataset.reviewPath === jump.path)
    // Wait for the send dialog to unmount before focusing even a detached comment.
    const comment = jump.commentId && Array.from((block ?? host).querySelectorAll<HTMLElement>('[data-comment-id]'))
      .find(el => el.dataset.commentId === jump.commentId)
    if (comment) {
      comment.scrollIntoView?.({ block: 'center' })
      comment.focus({ preventScroll: true })
    } else if (block) {
      block.querySelector<HTMLButtonElement>('.rv-file-toggle')?.focus({ preventScroll: true })
      if (wide) host.scrollTop = offsets.current.get(jump.path) ?? 0
      else block.scrollIntoView?.({ block: 'start' })
      const file = files.find(f => f.path === jump.path)
      const entry = review.details[jump.path]
      if (jump.commentId && file && !file.binary && !file.tooLarge && !entry?.detail && !entry?.error) return
    }
    tree.current?.querySelector('[aria-current]')?.scrollIntoView?.({ block: 'nearest' })
    setJump(undefined)
  }, [jump, wide, review.details, files])

  const step = (delta: number): void => {
    if (!ids.length) { find(); return }
    const index = pos < 0 ? (delta > 0 ? 0 : ids.length - 1) : (pos + delta + ids.length) % ids.length
    pick(ids[index])
  }
  const mark = (path: string, advance: boolean): void => {
    const was = progress?.viewed.has(path)
    if (!advance || !was) setReviewFileViewed(workspaceId, path, !was)
    if (!advance && (!unviewed || was)) return
    const i = ids.indexOf(path)
    const next = [...ids.slice(i + 1), ...ids.slice(0, i)].find(p => p !== path && !progress?.viewed.has(p))
    const other = files.find(f => f.path !== path && !progress?.viewed.has(f.path))
    if (next) pick(next)
    else if (advance && (other || was)) {
      setFilter('')
      setUnviewed(false)
      pick(other?.path ?? files[0].path)
    }
  }
  const foldLabel = t(expanded ? 'reviewCollapseAll' : 'reviewExpandAll')
  return <div className="rv-browser" tabIndex={0} onKeyDown={event => {
    if (event.nativeEvent.isComposing || event.altKey || event.ctrlKey || event.metaKey || event.defaultPrevented) return
    const el = event.target as HTMLElement
    if (el.closest('textarea,select,[contenteditable=true],dialog')) return
    if (event.key === 'Escape' && popup) {
      event.stopPropagation()
      setPopup(false)
      trigger.current?.focus()
      return
    }
    if (el.closest('input')) return
    const key = event.key.toLowerCase()
    if (key === '/') find()
    else if (key === 'j' || key === 'k') step(key === 'j' ? 1 : -1)
    else if (key === 'v' && !event.repeat) {
      const file = el.closest<HTMLElement>('[data-review-path]') ?? Array.from(scroll.current?.querySelectorAll<HTMLElement>('[data-review-path]') ?? []).find(e => e.dataset.reviewPath === active)
      file?.querySelector<HTMLButtonElement>('.rv-viewed')?.click()
    } else return
    event.preventDefault()
    event.stopPropagation()
  }}>
    <div className="rv-bar">
      <button type="button" ref={trigger} className="rv-count" aria-expanded={open} aria-controls={open ? id : undefined}
        onClick={() => wide ? setPinned(!pinned) : popup ? setPopup(false) : find()}>
        <ListTree />{t('reviewFileCount', { count: files.length })}<ChevronDown />
      </button>
      <span className="rv-totals"><span className="rv-add">+{added}</span><span className="rv-del">−{removed}</span></span>
      {added + removed > 0 && <span className="rv-bars" aria-hidden="true">{Array.from({ length: 5 }, (_, i) => <i key={i} className={i < bars ? 'rv-add' : 'rv-del'} />)}</span>}
      <span className="flex-1" />
      <button className="rv-icon rv-search" type="button" title={`${t('reviewFindFile')} (/)`} aria-label={t('reviewFindFile')} onClick={find}><Search /></button>
      <div className="rv-views">
        {(['unified', 'split'] as const).map(mode => {
          const label = t(mode === 'unified' ? 'reviewUnified' : 'reviewSplit')
          return <button key={mode} type="button" aria-label={label} title={label} aria-pressed={viewMode === mode}
            onClick={() => setReviewViewMode(workspaceId, mode)}>{mode === 'unified' ? <Rows2 /> : <Columns2 />}<span>{label}</span></button>
        })}
      </div>
      <div className="rv-step">
        <button className="rv-icon" type="button" disabled={!ids.length || (ids.length === 1 && pos === 0)} aria-label={t('reviewPrev')} title={`${t('reviewPrev')} (K)`} onClick={() => step(-1)}><ArrowLeft /></button>
        <span>{pos < 0 ? '–' : pos + 1} / {ids.length}</span>
        <button className="rv-icon" type="button" disabled={!ids.length || (ids.length === 1 && pos === 0)} aria-label={t('reviewNext')} title={`${t('reviewNext')} (J)`} onClick={() => step(1)}><ArrowRight /></button>
      </div>
      <button type="button" className="rv-icon" title={foldLabel} aria-label={foldLabel} onClick={() => setReviewFilesExpanded(workspaceId, !expanded)}>
        {expanded ? <ChevronsDownUp /> : <ChevronsUpDown />}
      </button>
    </div>
    {changed > 0 && <div className="rv-update" role="status">
      <b>{t('reviewChangesPending', { total: changed })}</b><span>{t('reviewProgress')} {viewed} / {files.length}</span>
      <button type="button" className="rv-outline" onClick={() => pick(files.find(f => progress?.changed.has(f.path))!.path)}>{t('reviewNextPending')}</button>
    </div>}
    <div className="rv-reading">
      {open && <aside id={id} className={wide ? 'rv-tree' : 'rv-tree rv-floating'} ref={tree} aria-label={t('rightPanelFiles')}>
        <ReviewFileTree files={files} active={active} onPick={pick} review={review} filter={filter} onFilter={setFilter}
          unviewed={unviewed} onUnviewed={value => {
            setUnviewed(value)
            if (value && progress?.viewed.has(active)) {
              const next = ids.find(path => !progress.viewed.has(path))
              if (next) pick(next)
            }
          }} />
      </aside>}
      <div className="rv-scroll" ref={scroll} onScroll={event => {
        if (wide || jump) return
        const host = event.currentTarget
        const top = host.getBoundingClientRect().top
        const visible = Array.from(host.querySelectorAll<HTMLElement>('[data-review-path]')).find(el => el.getBoundingClientRect().bottom > top + 8)
        if (visible?.dataset.reviewPath) setSelected(visible.dataset.reviewPath)
      }}>
        {files.filter(f => !wide || f.path === active).map(file => <ReviewDiffBlock key={file.path} workspaceId={workspaceId} file={file}
          onViewed={advance => mark(file.path, advance)} baseRevision={binding.baseRevision} />)}
        <ReviewDetachedComments workspaceId={workspaceId} comments={missing} requests={review.requests} />
        <p className="rv-note">{t('reviewAttributionNote')}</p>
      </div>
    </div>
  </div>
})
