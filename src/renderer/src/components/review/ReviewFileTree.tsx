import { useMemo, useRef, useState, type ReactElement } from 'react'
import { ChevronDown, ChevronRight, CircleCheck, Folder, MessageSquare, Search, X } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import type { TaskWorkspaceDiffFile } from '@shared/task-workspace'
import type { WorkspaceReview } from '../../store/review-store'
import { ReviewFileIcon } from './ReviewFileIcon'

type Props = {
  files: TaskWorkspaceDiffFile[]
  active?: string
  onPick?: (path: string) => void
  review?: WorkspaceReview
  filter?: string
  onFilter?: (value: string) => void
  unviewed?: boolean
  onUnviewed?: (value: boolean) => void
}

/** Keep keyboard order identical to the directory list. Rank basename hits before directory hits. */
export function reviewFileGroups(files: TaskWorkspaceDiffFile[], filter: string, viewed?: ReadonlySet<string>): [string, TaskWorkspaceDiffFile[]][] {
  const tokens = filter.trim().toLowerCase().split(/\s+/).filter(Boolean)
  const result = new Map<string, TaskWorkspaceDiffFile[]>()
  const score = (file: TaskWorkspaceDiffFile): number => tokens.reduce((n, token) =>
    n + Number(file.path.split('/').at(-1)?.toLowerCase().includes(token)), 0)
  const matches = files.filter(f => !viewed?.has(f.path) && tokens.every(token =>
    f.path.toLowerCase().includes(token) || f.oldPath?.toLowerCase().includes(token)))
  if (tokens.length) matches.sort((a, b) => score(b) - score(a))
  for (const file of matches) {
    const parent = file.path.split('/').slice(0, -1).join('/')
    const group = result.get(parent)
    if (group) group.push(file)
    else result.set(parent, [file])
  }
  return [...result]
}

export function ReviewFileTree({ files, active, onPick, review, filter, onFilter, unviewed, onUnviewed }: Props): ReactElement {
  const { t } = useTranslation('common')
  const [local, setLocal] = useState('')
  const [cursor, setCursor] = useState(-1)
  const [collapsed, setCollapsed] = useState(new Set<string>())
  const list = useRef<HTMLDivElement>(null)
  const query = filter ?? local
  const viewed = review?.progress?.viewed
  const groups = useMemo(() => reviewFileGroups(files, query, unviewed ? viewed : undefined), [files, query, unviewed, viewed])
  const visible = groups.flatMap(([name, entries]) => collapsed.has(name) ? [] : entries)
  const counts = new Map<string, number>()
  for (const comment of review?.comments ?? []) {
    if (comment.state !== 'resolved') counts.set(comment.path, (counts.get(comment.path) ?? 0) + 1)
  }
  const change = (value: string): void => {
    setCollapsed(new Set())
    setCursor(-1)
    ;(onFilter ?? setLocal)(value)
  }
  const toggleFilter = (pending: boolean): void => {
    change(query)
    onUnviewed?.(pending)
  }
  return <>
    <div className="rv-filter"><Search />
      <input type="search" aria-label={t('reviewFindFile')} placeholder={t('reviewFindFile')} value={query}
        onChange={event => change(event.target.value)}
        onKeyDown={event => {
          if (event.nativeEvent.isComposing) return
          if (event.key === 'Escape' && query) {
            event.preventDefault()
            event.stopPropagation()
            change('')
          }
          if (!visible.length) return
          if (event.key === 'Enter') {
            event.preventDefault()
            onPick?.((visible[cursor] ?? visible[0]).path)
          }
          if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
            event.preventDefault()
            const down = event.key === 'ArrowDown'
            const next = (cursor < 0 ? down ? 0 : visible.length - 1 : cursor + (down ? 1 : -1) + visible.length) % visible.length
            setCursor(next)
            list.current?.querySelectorAll('.rv-entry')[next]?.scrollIntoView?.({ block: 'nearest' })
          }
        }} />
      {query ? <button type="button" aria-label={t('reviewClearFilter')} onClick={() => change('')}><X /></button> : <kbd>/</kbd>}
    </div>
    {review && <div className="rv-filters">
      <button type="button" aria-pressed={!unviewed} onClick={() => toggleFilter(false)}>{t('reviewAll')} {files.length}</button>
      <button type="button" aria-pressed={!!unviewed} onClick={() => toggleFilter(true)}>{t('reviewUnviewed')} {files.length - (viewed?.size ?? 0)}</button>
    </div>}
    <div className="rv-dirs" ref={list}>
      {groups.map(([path, entries]) => <div className="rv-dir" key={path}>
        {path && <button type="button" aria-expanded={!collapsed.has(path)} title={path} onClick={() => {
          const next = new Set(collapsed)
          if (!next.delete(path)) next.add(path)
          setCollapsed(next)
          setCursor(-1)
        }}>
          {collapsed.has(path) ? <ChevronRight /> : <ChevronDown />}<Folder />
          <span>{path.split('/').map((part, i) => <span key={i}>{i > 0 && ' / '}{part}</span>)}</span>
          <small>{entries.length}</small>
        </button>}
        {!collapsed.has(path) && entries.map(file => {
          const status = t(`review${file.status[0].toUpperCase()}${file.status.slice(1)}`)
          return <button type="button" key={file.path} className="rv-entry" aria-current={active === file.path ? 'true' : undefined}
            data-cursor={visible[cursor] === file || undefined} title={`${file.path} · ${status}`} onClick={() => { setCursor(-1); onPick?.(file.path) }}>
            <ReviewFileIcon path={file.path} />
            <span className="rv-entry-info"><span>{file.path.split('/').at(-1)}</span>
              <span className="rv-totals"><span className="rv-add">+{file.insertions}</span><span className="rv-del">−{file.deletions}</span>
                {counts.has(file.path) && <span className="rv-ncomments"><MessageSquare />{counts.get(file.path)}</span>}
              </span>
            </span>
            {viewed?.has(file.path) ? <CircleCheck className="rv-add" aria-label={t('reviewViewed')} /> :
              <small className={`rv-kind rv-${file.status}`} aria-label={status}>{file.status[0].toUpperCase()}</small>}
          </button>
        })}
      </div>)}
      {!groups.length && <div className="rv-note" role="status">
        {t(unviewed && viewed?.size === files.length ? 'reviewComplete' : 'reviewNoMatches')}
        <button type="button" className="rv-outline" onClick={() => { change(''); onUnviewed?.(false) }}>{t('reviewAll')}</button>
      </div>}
    </div>
    {review && <div className="rv-progress"><span>{t('reviewProgress')}</span><b>{viewed?.size ?? 0} / {files.length}</b>
      <progress value={viewed?.size ?? 0} max={files.length} aria-label={t('reviewProgress')} /></div>}
  </>
}
