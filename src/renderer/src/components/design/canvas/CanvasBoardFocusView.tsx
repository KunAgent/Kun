import { memo, useEffect, useRef, useState, type ReactElement } from 'react'
import { ChevronLeft } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import { useCanvasShapeStore } from '../../../design/canvas/canvas-shape-store'
import {
  useCanvasInspectorStore,
  type CanvasBoardFocusFit
} from '../../../design/canvas/canvas-inspector-store'
import { embeddedArtifactOf, isHtmlFrame } from '../../../design/canvas/canvas-types'
import { useCanvasSelectionStore } from '../../../design/canvas/canvas-selection-store'
import { designArtifactVersionLabel } from '../../../design/design-types'
import { embeddedArtifactFile } from '../../../design/canvas/embedded-artifact-file'
import { useDesignWorkspaceStore } from '../../../design/design-workspace-store'
import { useDesignHtmlPreview } from '../DesignHtmlPreviewHost'
import { useBoardAssistant } from '../BoardAssistant'
import { BoardDownloadMenu } from './chrome/BoardDownloadMenu'
import { canvasChromeButtonClass } from './chrome/canvas-chrome-primitives'

const FOCUS_GUTTER = 32
const MIN_SCALE = 0.05
const MAX_SCALE = 3

/**
 * Scale of a board inside the focus view: `fit` shows the whole board, `fill`
 * matches the available width and scrolls vertically.
 */
export function canvasBoardFocusScale(
  fit: CanvasBoardFocusFit,
  available: { width: number; height: number },
  board: { width: number; height: number }
): number {
  const width = Math.max(1, available.width - FOCUS_GUTTER * 2)
  const height = Math.max(1, available.height - FOCUS_GUTTER * 2)
  const boardWidth = Math.max(1, board.width)
  const boardHeight = Math.max(1, board.height)
  const raw = fit === 'fill' ? width / boardWidth : Math.min(width / boardWidth, height / boardHeight)
  return Math.max(MIN_SCALE, Math.min(MAX_SCALE, raw))
}

function CanvasBoardFocusViewInner({ workspaceRoot, readOnly }: { workspaceRoot: string; readOnly?: boolean }): ReactElement | null {
  const { t } = useTranslation('common')
  const focusedShapeId = useCanvasInspectorStore((s) => s.focusedShapeId)
  const focusBoard = useCanvasInspectorStore((s) => s.focusBoard)
  const fit = useCanvasInspectorStore((s) => s.focusFit)
  const setFit = useCanvasInspectorStore((s) => s.setFocusFit)
  const shape = useCanvasShapeStore((s) => (focusedShapeId ? s.document.objects[focusedShapeId] : undefined))
  const artifacts = useDesignWorkspaceStore((s) => s.artifacts)
  const file = shape && isHtmlFrame(shape) ? embeddedArtifactFile(shape, artifacts) : null
  const canLeave = useRef<(() => Promise<boolean>) | null>(null)
  // Canvas frames are pinned to immutable versions. Display the new bytes as
  // soon as the sidecar commits, then follow the new frame when canvas sync adds it.
  const [requested, setRequested] = useState<{ shapeId: string; path: string }>()
  const [editPending, setEditPending] = useState(false)
  const [savedPath, setSavedPath] = useState('')
  const requestedVersion = requested && requested.shapeId === focusedShapeId
    ? file?.artifact.versions.find(v => v.relativePath === requested.path) : undefined
  const path = requestedVersion?.relativePath ?? file?.path ?? ''
  const requestedFrame = useCanvasShapeStore(s => {
    if (!requestedVersion || !file) return undefined
    return Object.values(s.document.objects).find(candidate => {
      const ref = embeddedArtifactOf(candidate)
      return candidate.visible && ref?.id === file.artifact.id && ref.versionId === requestedVersion.id
    })?.id
  })
  useEffect(() => {
    if (!requested) return
    if (requested.shapeId !== focusedShapeId) { setRequested(undefined); return }
    if (!requestedFrame) return
    useCanvasSelectionStore.getState().select([requestedFrame])
    focusBoard(requestedFrame)
    setRequested(undefined)
  }, [requested, requestedFrame, focusedShapeId, focusBoard])
  useEffect(() => {
    if (!savedPath) return
    const timer = window.setTimeout(() => setSavedPath(''), 3000)
    return () => window.clearTimeout(timer)
  }, [savedPath])
  const hostRef = useRef<HTMLDivElement | null>(null)
  const [available, setAvailable] = useState({ width: 0, height: 0 })
  const preview = useDesignHtmlPreview({
    workspaceRoot,
    relativePath: path,
    enabled: Boolean(file && workspaceRoot),
    allow3d: true,
    partition: 'kun-proto'
  })

  // A pending HTML revision is initially an exact copy of the previous model.
  const settled = (!file?.artifact.previewStatus || file.artifact.previewStatus === 'ready') &&
    preview.state.relativePath === path && preview.state.renderState === 'renderable' && !preview.state.error
  const versionIndex = file?.artifact.versions.findIndex(v => v.relativePath === path) ?? -1
  const { open: assistantOpen, close: closeAssistant, toggle, dock } = useBoardAssistant({
    shapeId: focusedShapeId, path, title: file?.artifact.title || shape?.name || '',
    version: file && versionIndex >= 0
      ? designArtifactVersionLabel(file.artifact.versions[versionIndex], file.artifact.versions.length - versionIndex).toUpperCase() : '',
    source: preview.state.scultaSource, pending: editPending,
    ready: !!file && preview.state.hasRenderableContent && !preview.state.error && preview.state.relativePath === path &&
      (!preview.state.scultaSource || file.path !== file.artifact.relativePath || settled),
    editable: !readOnly && file?.path === path && file.artifact.relativePath === path &&
      (!preview.state.is3d || Boolean(preview.state.scultaSource))
  })
  useEffect(() => {
    if (focusedShapeId && !file) focusBoard(null)
  }, [file, focusBoard, focusedShapeId])

  useEffect(() => {
    if (!focusedShapeId) return
    const onKeyDown = async (event: KeyboardEvent): Promise<void> => {
      if (event.key !== 'Escape' || event.defaultPrevented || event.isComposing) return
      event.preventDefault()
      if (assistantOpen) closeAssistant?.()
      else if (await canLeave.current?.() !== false) focusBoard(null)
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [focusBoard, focusedShapeId, assistantOpen, closeAssistant])

  useEffect(() => {
    const host = hostRef.current
    if (!host || typeof ResizeObserver !== 'function') return
    const observer = new ResizeObserver((entries) => {
      const rect = entries[0]?.contentRect
      if (rect) setAvailable({ width: rect.width, height: rect.height })
    })
    observer.observe(host)
    return () => observer.disconnect()
  }, [focusedShapeId])

  if (!focusedShapeId || !shape || !file) return null

  const board = { width: Math.max(1, shape.width), height: Math.max(1, shape.height) }
  const scale = canvasBoardFocusScale(fit, available, board)
  const title = file.artifact.title || shape.name
  const fitOptions: { id: CanvasBoardFocusFit; labelKey: string }[] = [
    { id: 'fill', labelKey: 'canvasFocusFill' },
    { id: 'fit', labelKey: 'canvasFocusFit' }
  ]

  return (
    <div
      className="ds-no-drag absolute inset-0 z-[60] flex flex-col bg-[#ecebe8] dark:bg-[#0e0f12]"
      role="dialog"
      aria-label={title}
      data-canvas-board-focus={shape.id}
    >
      <div className="flex h-12 shrink-0 items-center gap-2 border-b border-ds-border bg-ds-elevated px-2.5">
        <button
          type="button"
          className={canvasChromeButtonClass(false)}
          onClick={async () => { if (await canLeave.current?.() !== false) focusBoard(null) }}
          title={t('canvasFocusBack')}
          aria-label={t('canvasFocusBack')}
          data-canvas-focus-back="true"
        >
          <ChevronLeft className="h-[18px] w-[18px]" strokeWidth={1.9} />
        </button>
        <h2 className="min-w-0 flex-1 truncate text-[15px] font-semibold text-ds-ink">{title}</h2>
        {savedPath && savedPath === path && <span role="status" className="truncate text-xs text-ds-muted">{t('designModelEditSaved')}</span>}
        {(preview.state.is3d || requestedVersion) && file.artifact.versions.length > 1 && (
          <select aria-label={t('designModelEditVersions')} title={t('designModelEditVersions')}
            className="max-w-[40%] rounded-lg bg-ds-hover px-2 py-1 text-xs text-ds-ink" value={path}
            onChange={async e => {
              const next = e.target.value
              if (next !== path && await canLeave.current?.() !== false) setRequested({ shapeId: focusedShapeId, path: next })
            }}>
            {file.artifact.versions.map((version, index) => (
              <option key={version.id} value={version.relativePath}>
                {designArtifactVersionLabel(version, file.artifact.versions.length - index)}
                {version.relativePath === file.artifact.relativePath ? ` · ${t('designModelEditLatest')}` : ''}
              </option>
            ))}
          </select>
        )}
        {!preview.state.is3d && <><BoardDownloadMenu
          artifact={{ ...file.artifact, relativePath: path }}
          workspaceRoot={workspaceRoot}
          buttonClassName={canvasChromeButtonClass(false)}
          iconClassName="h-4 w-4"
        />
        <div role="radiogroup" aria-label={t('canvasFocusScale')} className="flex items-center rounded-[10px] bg-ds-hover p-0.5">
          {fitOptions.map((option) => (
            <button
              key={option.id}
              type="button"
              role="radio"
              aria-checked={fit === option.id}
              onClick={() => setFit(option.id)}
              data-canvas-focus-fit={option.id}
              className={`h-7 rounded-[8px] px-3 text-[13px] transition ${
                fit === option.id
                  ? 'bg-ds-elevated font-medium text-ds-ink shadow-[0_1px_2px_rgba(15,23,42,0.12)]'
                  : 'text-ds-muted hover:text-ds-ink'
              }`}
            >
              {t(option.labelKey)}
            </button>
          ))}
        </div></>}
        {toggle}
      </div>
      <div className="relative flex min-h-0 flex-1">
      <div ref={hostRef} className="min-h-0 min-w-0 flex-1 overflow-auto">
        {preview.state.is3d ? preview.renderWebview({
          className: 'h-full w-full', title,
          modelPending: !!preview.state.scultaSource && file.artifact.relativePath === path && !settled,
          modelEditor: !readOnly && file.artifact.relativePath === path && (!preview.state.scultaSource || settled) ? {
            canLeave, onEditPending: setEditPending,
            onSaved: next => {
              if (useCanvasInspectorStore.getState().focusedShapeId !== focusedShapeId) return
              setSavedPath(next)
              setRequested({ shapeId: focusedShapeId, path: next })
            }
          } : undefined
        }) : (
        <div
          className="flex min-h-full min-w-full items-center justify-center"
          style={{ padding: FOCUS_GUTTER }}
        >
          <div className="relative shrink-0" style={{ width: board.width * scale, height: board.height * scale }}>
            <div
              className="absolute left-0 top-0 overflow-hidden rounded-[10px] bg-white shadow-[0_1px_2px_rgba(15,23,42,0.06),0_18px_48px_rgba(15,23,42,0.12)] ring-1 ring-black/[0.06] dark:bg-[#101214] dark:ring-white/10"
              style={{ width: board.width, height: board.height, transform: `scale(${scale})`, transformOrigin: 'top left' }}
            >
              {preview.state.webviewUrl ? (
                preview.renderWebview({ className: 'h-full w-full border-0' })
              ) : (
                <div className="flex h-full items-center justify-center text-[13px] text-ds-faint">
                  {preview.state.error || t('designCanvasLoading')}
                </div>
              )}
            </div>
          </div>
        </div>
        )}
      </div>
      {dock}
      </div>
    </div>
  )
}

export const CanvasBoardFocusView = memo(CanvasBoardFocusViewInner)
