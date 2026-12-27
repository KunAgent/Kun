import { useEffect, useMemo, useRef, useState, type ReactElement } from 'react'
import { ArrowRight, ChevronDown, ChevronRight, Circle, CircleCheck, FileJson2, Loader2 } from 'lucide-react'
import { createTwoFilesPatch } from 'diff'
import { useTranslation } from 'react-i18next'
import { MergeView } from '@codemirror/merge'
import { EditorView, lineNumbers } from '@codemirror/view'
import { EditorState } from '@codemirror/state'
import type { TaskWorkspaceDiffFile } from '@shared/task-workspace'
import { identityColor } from '@shared/identity-color'
import { getProvider } from '../../agent/registry'
import {
  loadWorkspaceDiffFile,
  REVIEW_LARGE_FILE_LINES,
  toggleReviewFileExpanded,
  useReviewStore
} from '../../store/review-store'
import { ReviewCommentThread } from './ReviewCommentThread'
import { ReviewPatch, type AttributionMark } from './ReviewPatch'
import { ReviewFileIcon } from './ReviewFileIcon'
import { ReviewCopy } from './ReviewPopover'

export type { AttributionMark } from './ReviewPatch'

const readOnlyExtensions = [
  EditorView.editable.of(false),
  EditorState.readOnly.of(true),
  lineNumbers(),
  EditorView.lineWrapping
]

function ReviewSplitMerge({ oldText, newText }: { oldText: string; newText: string }): ReactElement {
  const hostRef = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const host = hostRef.current
    if (!host) return
    const view = new MergeView({
      a: { doc: oldText, extensions: readOnlyExtensions },
      b: { doc: newText, extensions: readOnlyExtensions },
      parent: host,
      collapseUnchanged: { margin: 3, minSize: 4 },
      highlightChanges: true,
      gutter: false
    })
    return () => view.destroy()
  }, [oldText, newText])
  return <div ref={hostRef} className="ds-review-split min-h-0 text-[12px]" />
}

export function ReviewDiffBlock({
  workspaceId,
  file,
  baseRevision,
  onViewed
}: {
  onViewed?: (advance: boolean) => void
  baseRevision?: string
  workspaceId: string
  file: TaskWorkspaceDiffFile
}): ReactElement {
  const { t } = useTranslation('common')
  const wrapRef = useRef<HTMLDivElement>(null)
  const changedLines = file.insertions + file.deletions
  const review = useReviewStore((s) => s.workspaces[workspaceId])
  const entry = review?.details[file.path]
  const viewMode = review?.viewMode ?? 'unified'
  const expanded = review?.expandedPaths[file.path] ?? (!file.tooLarge && changedLines <= REVIEW_LARGE_FILE_LINES)
  const fileComments = useMemo(() => (review?.comments ?? []).filter(c => c.path === file.path), [review?.comments, file.path])
  const detail = entry?.detail
  const viewed = review?.progress?.viewed.has(file.path)
  const baseline = review?.progress?.changed.get(file.path)
  const [showFull, setShowFull] = useState(false)
  const delta = useMemo(() => {
    if (baseline?.text === undefined || detail?.newText === undefined || detail.newText.length > 200_000) return
    const patch = createTwoFilesPatch(file.path, file.path, baseline.text, detail.newText, '', '', { timeout: 30 })
    if (patch?.includes('@@ ')) return { ...detail, patch, oldText: baseline.text }
  }, [baseline, detail, file.path])
  const incremental = delta && !showFull ? delta : undefined
  const markLabel = t(viewed ? 'reviewViewed' : baseline ? 'reviewRecheckFile' : 'reviewMarkViewed')
  const markDisabled = review?.loading || (!viewed && !detail && !file.tooLarge && !file.binary)
  const name = file.path.split('/').at(-1) ?? file.path
  const directory = file.path.slice(0, -name.length).replace(/\/$/, '')
  const pathLabel = file.oldPath ? `${file.oldPath} → ${file.path}` : file.path
  const status = t(`review${file.status[0].toUpperCase()}${file.status.slice(1)}`)
  const requests = review?.requests ?? []
  const [attribution, setAttribution] = useState<Map<number, AttributionMark> | null>(null)
  const [attributionData, setAttributionData] = useState<unknown>(null)

  // Per-line authorship, fetched once per expanded file.
  useEffect(() => {
    setAttribution(null)
    setAttributionData(null)
    if (!expanded || !detail || detail.binary || detail.tooLarge) return
    const fetchAttribution = getProvider().getTaskWorkspaceAttribution
    if (!fetchAttribution) return
    let cancelled = false
    void fetchAttribution(workspaceId, file.path)
      .then((result) => {
        if (cancelled) return
        setAttributionData(result)
        const marks = new Map<number, AttributionMark>()
        for (const line of result.lines) {
          const label = line.label ?? line.harnessId ?? 'agent'
          marks.set(line.line, {
            color: identityColor(line.unitId ?? line.harnessId ?? ''),
            title: line.dispatchId
              ? `${t('reviewAttributionBy', { label })} · ${line.dispatchId}`
              : t('reviewAttributionBy', { label })
          })
        }
        setAttribution(marks.size ? marks : null)
      })
      .catch(() => undefined)
    return () => { cancelled = true }
  }, [expanded, detail, workspaceId, file.path, t])

  const exportAttribution = (): void => {
    const run = async (): Promise<void> => {
      const fetchAttribution = getProvider().getTaskWorkspaceAttribution
      const data = attributionData
        ?? (fetchAttribution ? await fetchAttribution(workspaceId, file.path) : undefined)
      if (!data || typeof document === 'undefined') return
      const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' })
      const url = URL.createObjectURL(blob)
      const anchor = document.createElement('a')
      anchor.href = url
      anchor.download = `attribution-${file.path.split('/').pop() ?? 'file'}.json`
      anchor.click()
      URL.revokeObjectURL(url)
    }
    void run()
  }

  // Lazy: fetch the file payload only once the block scrolls into view.
  useEffect(() => {
    if (!expanded || entry?.detail || entry?.loading || entry?.error || file.tooLarge || file.binary) return
    const node = wrapRef.current
    if (!node || typeof IntersectionObserver === 'undefined') {
      void loadWorkspaceDiffFile(workspaceId, file.path)
      return
    }
    const observer = new IntersectionObserver((entries) => {
      if (entries.some((e) => e.isIntersecting)) {
        observer.disconnect()
        void loadWorkspaceDiffFile(workspaceId, file.path)
      }
    }, { rootMargin: '200px' })
    observer.observe(node)
    return () => observer.disconnect()
  }, [workspaceId, file.path, expanded, entry?.detail, entry?.loading, entry?.error, file.tooLarge, file.binary])

  return (
    <div ref={wrapRef} data-review-path={file.path} className="rv-file">
      <div className="rv-filehead">
        <button type="button" className="rv-file-toggle" title={pathLabel} aria-expanded={expanded}
          onClick={() => toggleReviewFileExpanded(workspaceId, file.path)}>
          {expanded ? <ChevronDown /> : <ChevronRight />}
          <ReviewFileIcon path={file.path} />
          <span className="rv-filename">
            <b>{name}</b>
            <span dir="auto">{file.oldPath ? `${file.oldPath} → ${directory || '.'}` : directory}</span>
          </span>
          <span className={`rv-file-status rv-${file.status}`}>{status}</span>
          <span className="rv-totals">
            <span className="rv-add">+{file.insertions}</span>
            <span className="rv-del">−{file.deletions}</span>
          </span>
        </button>
        {onViewed && <button type="button" className="rv-viewed" disabled={markDisabled} aria-pressed={Boolean(viewed)}
          title={`${markLabel} (V)`} aria-label={markLabel} onClick={() => onViewed(false)}>
          {viewed ? <CircleCheck /> : <Circle />}<span>{markLabel}</span>
        </button>}
        <ReviewCopy text={file.path} label={t('reviewCopyPath')} />
        {!file.binary && <button type="button" className="rv-icon" onClick={exportAttribution}
          aria-label={t('reviewExportAttribution')} title={t('reviewExportAttribution')}><FileJson2 /></button>}
      </div>
      {expanded ? (
        <div className="border-t border-ds-border-muted">
          {baseline && <div className="rv-update">
            <b>{t('reviewFileChanged')}</b>
            {baseline.version && review?.revision?.contentHash && <code>{baseline.version.slice(0, 8)} <ArrowRight /> {review.revision.contentHash.slice(0, 8)}</code>}
            {delta && <button type="button" className="rv-outline" onClick={() => setShowFull(!showFull)}>{t(showFull ? 'reviewSinceLast' : 'reviewFullDiff')}</button>}
          </div>}
          {file.binary || detail?.binary ? (
            <div className="px-6 py-4 text-[12px] text-ds-muted">{t('reviewBinary')}</div>
          ) : file.tooLarge || detail?.tooLarge ? (
            <div className="px-6 py-4 text-[12px] text-ds-muted">{t('reviewTooLarge')}</div>
          ) : entry?.error ? (
            <div className="rv-empty rv-del">{entry.error}
              <button type="button" className="rv-outline" onClick={() => void loadWorkspaceDiffFile(workspaceId, file.path)}>{t('reviewRefresh')}</button>
            </div>
          ) : entry?.loading || !detail ? (
            <div className="rv-empty"><Loader2 className="animate-spin" />{t('reviewLoading')}</div>
          ) : detail.patch?.includes('@@ ') ? (
            <ReviewPatch workspaceId={workspaceId} detail={incremental ?? detail} split={viewMode === 'split'} comments={fileComments}
              requests={requests} attribution={attribution ?? undefined} incremental={!!incremental}
              baseRevision={incremental ? baseline?.version : baseRevision} revision={review?.revision?.contentHash} />
          ) : viewMode === 'split' && (detail.oldText !== undefined || detail.newText !== undefined) ? (
            <>
              <ReviewSplitMerge oldText={detail.oldText ?? ''} newText={detail.newText ?? ''} />
              {fileComments.length > 0 && <ReviewCommentThread workspaceId={workspaceId} comments={fileComments} requests={requests} />}
            </>
          ) : (
            <div className="px-6 py-4 text-[12px] text-ds-muted">{t('reviewEmpty')}</div>
          )}
          {fileComments.length > 0 && (file.tooLarge || file.binary || detail?.tooLarge || detail?.binary || entry?.error ||
            (detail && !detail.patch?.includes('@@ ') && (viewMode !== 'split' || (detail.oldText === undefined && detail.newText === undefined)))) &&
            <ReviewCommentThread workspaceId={workspaceId} comments={fileComments} requests={requests} />}
          {onViewed && !markDisabled && <div className="rv-advance">
            <button type="button" onClick={() => onViewed(true)}>
              {t(!viewed ? 'reviewMarkNext' : review?.progress?.viewed.size === review?.files.length ? 'reviewFirst' : 'reviewNextPending')}<ArrowRight />
            </button>
          </div>}
        </div>
      ) : null}
    </div>
  )
}
