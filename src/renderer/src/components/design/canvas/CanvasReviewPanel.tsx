import { useEffect, useMemo, useState, type ReactElement } from 'react'
import { Columns2, Crosshair, Pencil } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import { isShapeEffectivelyVisible } from '../../../design/canvas/canvas-editability'
import { useCanvasSelectionStore } from '../../../design/canvas/canvas-selection-store'
import { useCanvasShapeStore } from '../../../design/canvas/canvas-shape-store'
import { embeddedArtifactOf, isHtmlFrame, type CanvasShape } from '../../../design/canvas/canvas-types'
import { embeddedArtifactFile, type EmbeddedArtifactFile } from '../../../design/canvas/embedded-artifact-file'
import { useDesignWorkspaceStore } from '../../../design/design-workspace-store'
import { designArtifactVersionLabel, type DesignArtifact } from '../../../design/design-types'
import { auditDesignHtmlQuality, designQualityRegressions, designReviewBasePath, readReviewSource,
  reviewableDesignHtml, type DesignHtmlQualityFinding } from '../../../design/design-html-quality'
import { experienceLabels, reviewStyleIntent } from '../../../design/html-quality/experience-rules'
import { responsiveLabels } from '../../../design/html-quality/responsive-review'
import { locateReviewFinding, useReviewLocation } from './html-frame/HtmlFrameReviewLocation'
import { CanvasReviewCompare } from './CanvasReviewCompare'

const labels = { ...experienceLabels, ...responsiveLabels }
const button = 'inline-flex min-h-8 shrink-0 items-center justify-center gap-1.5 rounded-md px-2 text-xs text-ds-muted hover:bg-ds-hover hover:text-ds-ink focus-visible:ring-2 focus-visible:ring-accent'
type Props = { workspaceRoot: string; onRequestModify?: (promptSeed: string) => void }

// Scope all reads to this mounted board. Ignore obsolete reads, including reads
// completed out of order during a stream of edits to the same version.
function useSource(workspaceRoot: string, path?: string): string | undefined {
  const [source, setSource] = useState<{ path: string; content: string }>()
  useEffect(() => {
    if (!path) return
    let cancelled = false
    let watchId = ''
    let timer: number | undefined
    const api = window.kunGui
    const publish = (content: string): void => {
      if (!cancelled) setSource({ path, content })
    }
    const read = (): void => { void readReviewSource(workspaceRoot, path).then(publish) }
    if (!api?.watchWorkspaceFile || !api.onWorkspaceFileChanged || !api.unwatchWorkspaceFile) {
      read()
      return () => { cancelled = true }
    }
    const unwatch = (id: string): void => { void api.unwatchWorkspaceFile(id).catch(() => undefined) }
    const off = api.onWorkspaceFileChanged(event => {
      if (!watchId || event.watchId !== watchId) return
      window.clearTimeout(timer)
      setSource(undefined)
      timer = window.setTimeout(() => publish(event.ok && !event.truncated ? event.content : ''), 250)
    })
    void api.watchWorkspaceFile({ workspaceRoot, path }).then(result => {
      if (!result.ok) { if (!cancelled) read(); return }
      if (cancelled) { unwatch(result.watchId); return }
      watchId = result.watchId
      publish(result.truncated ? '' : result.content)
    }).catch(() => { if (!cancelled) read() })
    return () => {
      cancelled = true
      window.clearTimeout(timer)
      off()
      if (watchId) unwatch(watchId)
    }
  }, [workspaceRoot, path])
  return !path ? '' : source?.path === path ? source.content : undefined
}

function versionLabel(artifact: DesignArtifact, path: string): string {
  const index = artifact.versions.findIndex(version => version.relativePath === path)
  return index < 0 ? path.split('/').pop() ?? '' : designArtifactVersionLabel(artifact.versions[index], artifact.versions.length - index)
}

function review(html: string | undefined, designNotes: string | undefined, styleIntent: string) {
  if (html === undefined || designNotes === undefined) return undefined
  if (!reviewableDesignHtml(html)) return null
  try {
    return auditDesignHtmlQuality({ html, designNotes, styleIntent })
      .filter(item => Object.hasOwn(labels, item.code))
      .sort((a, b) => (a.review?.priority ?? 2) - (b.review?.priority ?? 2))
  } catch {
    // Incomplete input or a failed parse is not a clean audit.
    return null
  }
}

function BoardReview({ shape, file, workspaceRoot, onRequestModify }: Props & {
  shape: CanvasShape; file: EmbeddedArtifactFile
}): ReactElement {
  const { t } = useTranslation('common')
  const { artifact, path } = file
  const context = useDesignWorkspaceStore(s => s.designContext)
  const brief = useDesignWorkspaceStore(s => s.generationPrompt)
  const base = designReviewBasePath(artifact, path)
  const html = useSource(workspaceRoot, path)
  const previous = useSource(workspaceRoot, base)
  const notes = useSource(workspaceRoot, artifact.designMdPath)
  const intent = useMemo(() => reviewStyleIntent(context, artifact, path, brief), [context, artifact, path, brief])
  const current = useMemo(() => review(html, notes, intent), [html, notes, intent])
  const baseline = useMemo(() => review(previous, notes, intent), [previous, notes, intent])
  const [comparing, setComparing] = useState(false)
  const [changesOnly, setChangesOnly] = useState(false)
  const { request, status } = useReviewLocation()
  useEffect(() => () => { useReviewLocation.setState({ request: null }) }, [current])
  useEffect(() => {
    if (!request) return
    const timer = window.setTimeout(() => {
      if (useReviewLocation.getState().request !== request) return
      if (status === 'waiting') useReviewLocation.setState({ status: 'missing' })
      else useReviewLocation.setState({ request: null })
    }, status === 'waiting' ? 7000 : 3500)
    return () => window.clearTimeout(timer)
  }, [request, status])

  if (!current) return <p role="status" className="p-4 text-xs text-ds-muted">
    {t(current === undefined ? 'designCanvasLoading' : 'designReviewUnavailable')}
  </p>
  const added = new Set(baseline ? designQualityRegressions(current, baseline).map(item => item.code) : [])
  const removed = baseline?.filter(item => !current.some(now => now.code === item.code)) ?? []
  const shown = baseline && changesOnly ? current.filter(item => added.has(item.code)) : current
  const label = versionLabel(artifact, path)
  const baseLabel = base && versionLabel(artifact, base)
  const locate = (item: DesignHtmlQualityFinding): void => {
    locateReviewFinding(shape, { workspaceRoot, shapeId: shape.id, path, target: item.review?.target, code: item.code })
  }
  const message = (item: DesignHtmlQualityFinding): string => t(labels[item.code as keyof typeof labels])
  return (
    <div className="text-xs leading-5" onKeyDown={event => event.stopPropagation()}>
      <div className="sticky top-0 z-10 flex flex-wrap items-center gap-x-3 gap-y-1 border-b border-ds-border-muted bg-ds-elevated px-3 py-1.5">
        <strong className="max-w-full truncate" title={path}>{shape.name || artifact.title} · {label}</strong>
        <span className="text-ds-muted">{t('designReviewSummary', {
          ux: current.filter(item => item.review?.group !== 'style').length,
          style: current.filter(item => item.review?.group === 'style').length
        })}</span>
        {base && baseline ? <>
          <label className="inline-flex min-h-8 cursor-pointer items-center gap-1.5">
            <input type="checkbox" checked={changesOnly} onChange={event => setChangesOnly(event.target.checked)} />
            {t('designReviewDelta', { added: added.size, removed: removed.length })}
          </label>
          <button type="button" className={`${button} ml-auto border border-ds-border`} onClick={() => setComparing(true)}>
            <Columns2 className="h-3.5 w-3.5" />{t('designReviewCompare')} · {baseLabel} → {label}
          </button>
        </> : <span className="ml-auto text-ds-faint">{t(base && baseline === undefined ? 'loading' : 'designReviewNoBase')}</span>}
      </div>
      <p className="px-4 py-1.5 text-ds-muted" role="status">{request && status === 'missing'
        ? t('designReviewStale') : t('designReviewHint')}</p>
      <ul className="divide-y divide-ds-border-muted">
        {shown.map(item => {
          const priority = item.review?.priority ?? 2
          const text = message(item)
          const active = request?.code === item.code
          return <li key={item.code} data-design-review={item.code} className={`flex flex-wrap items-center gap-x-2 px-3 py-1 ${active ? 'bg-accent/10' : ''}`}>
            <button type="button" onClick={() => locate(item)} className="flex min-h-9 min-w-0 flex-[1_1_320px] items-start gap-2 rounded-md px-1 py-2 text-left hover:bg-ds-hover">
              <span className={`shrink-0 font-mono font-semibold ${priority === 0 ? 'text-red-600 dark:text-red-400' : priority === 1 ? 'text-amber-700 dark:text-amber-300' : 'text-ds-muted'}`}>P{priority}</span>
              {added.has(item.code) && <span className="shrink-0 font-medium text-accent">{t('designReviewNew')}</span>}
              <span className="min-w-0 flex-1 break-words">{text}</span>
              {item.line && <span className="font-mono text-[11px] text-ds-muted">L{item.line}</span>}
              <span className="inline-flex shrink-0 items-center gap-1 text-accent"><Crosshair className="h-3.5 w-3.5" />
                {t(item.review?.target ? 'designReviewLocate' : 'designReviewBoard')}</span>
            </button>
            {onRequestModify && artifact.relativePath === path && <button type="button" className={`${button} ml-auto`}
              title={t('canvasResourceDraftHint')} onClick={() => onRequestModify(t('designReviewFix', { issue: text }))}>
              <Pencil className="h-3.5 w-3.5" />{t('designProjectModify')}
            </button>}
          </li>
        })}
      </ul>
      {!shown.length && <p className="px-4 py-2 text-ds-muted">{t(baseline && changesOnly ? 'designReviewNoNew' : 'designReviewEmpty')}</p>}
      {removed.length > 0 && <details className="border-t border-ds-border-muted px-4 py-2 text-ds-muted" open={changesOnly || undefined}>
        <summary className="cursor-pointer">{t('designReviewGone')} · {removed.length}</summary>
        <ul>{removed.map(item => <li key={item.code} className="py-1">− {message(item)}</li>)}</ul>
      </details>}
      {comparing && baseline && base && baseLabel && <CanvasReviewCompare workspaceRoot={workspaceRoot}
        before={{ path: base, label: baseLabel }} after={{ path, label }}
        size={{ width: Math.max(1, shape.width), height: Math.max(1, shape.height) }} onClose={() => setComparing(false)} />}
    </div>
  )
}

export function CanvasReviewPanel(props: Props): ReactElement {
  const { t } = useTranslation('common')
  const selected = useCanvasSelectionStore(s => s.selectedIds)
  const objects = useCanvasShapeStore(s => s.document.objects)
  const artifacts = useDesignWorkspaceStore(s => s.artifacts)
  const shape = selected.size === 1 ? objects[Array.from(selected)[0]] : undefined
  const file = shape && isHtmlFrame(shape) && isShapeEffectivelyVisible(objects, shape.id) ? embeddedArtifactFile(shape, artifacts) : null
  const pinned = shape && embeddedArtifactOf(shape)?.versionId
  if (!props.workspaceRoot || !shape || file?.artifact.kind !== 'html' ||
      (pinned && !file.artifact.versions.some(v => v.id === pinned))) {
    return <p className="p-5 text-center text-xs text-ds-muted">{t('designReviewSelect')}</p>
  }
  const key = JSON.stringify([props.workspaceRoot, shape.id, file.artifact.id, file.path, file.artifact.updatedAt])
  return <BoardReview key={key} {...props} shape={shape} file={file} />
}
