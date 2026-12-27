import type { Design3dScene } from '@shared/design-3d'
import type { ScultaReport } from '@shared/design-sculta'
import { ScultaDimensions } from './ScultaDimensions'
import { Minus, Plus, RotateCcw, Pencil, Ruler } from 'lucide-react'
import { lazy, Suspense, useId, useLayoutEffect, useRef, useState, type CSSProperties, type ReactElement } from 'react'
import { useTranslation } from 'react-i18next'
import { captureThumbnail, mountViewer, type ModelRuntime, type ViewerStatus } from './model-viewer'

import type { ModelEditorTarget } from '../DesignBoard3dPreview'
import { ModelTimeline } from './ModelTimeline'
import './model-editor.css'

const ModelInspector = lazy(() => import('./ModelInspector'))

export type ModelViewerProps = {
  dimensions?: ScultaReport
  previewBytes?: ArrayBuffer
  editor?: ModelEditorTarget
  scene: Design3dScene
  workspaceRoot: string
  interactive?: boolean
  className?: string
  style?: CSSProperties
  title?: string
  onThumbnail?: (url: string | null) => void
}

function stop(event: { stopPropagation(): void }): void {
  event.stopPropagation()
}

const buttonStyle = 'grid h-7 min-w-7 shrink-0 place-items-center rounded-md px-1.5 text-xs font-medium hover:bg-accent-soft hover:text-accent focus-visible:outline focus-visible:outline-accent'

export default function DesignModelViewer({
  scene,
  previewBytes,
  dimensions,
  editor,
  workspaceRoot,
  interactive = true,
  className,
  style,
  title,
  onThumbnail
}: ModelViewerProps): ReactElement {
  const { t } = useTranslation('common')
  const host = useRef<HTMLDivElement>(null)
  const viewer = useRef<ReturnType<typeof mountViewer> | null>(null)
  const thumbnail = useRef(onThumbnail)
  const [status, setStatus] = useState<ViewerStatus>('loading')
  const [runtime, setRuntime] = useState<ModelRuntime>()
  const [measure, setMeasure] = useState(true)
  const [editing, setEditing] = useState(false)
  const [busy, setBusy] = useState(false)
  const [reload, setReload] = useState(0)
  const hintId = useId()
  const label = title || t('designModelViewerLabel', { defaultValue: '3D model' })
  // Parent canvas updates can recreate equivalent scene literals on every pan.
  const sceneKey = JSON.stringify(scene)

  useLayoutEffect(() => {
    thumbnail.current = onThumbnail
  }, [onThumbnail])

  useLayoutEffect(() => {
    if (!host.current) return
    setStatus('loading')
    setEditing(false)
    setBusy(false)
    const instance = mountViewer(host.current, JSON.parse(sceneKey), workspaceRoot, setStatus, (canvas) => {
      thumbnail.current?.(canvas ? captureThumbnail(canvas) : null)
    }, previewBytes)
    viewer.current = instance
    return () => {
      viewer.current = null
      instance.dispose()
    }
  }, [sceneKey, previewBytes, workspaceRoot, reload])

  useLayoutEffect(() => {
    viewer.current?.setInteractive(interactive)
    setRuntime(status === 'ready' && interactive ? viewer.current?.runtime() : undefined)
  }, [interactive, sceneKey, previewBytes, workspaceRoot, reload, status])

  useLayoutEffect(() => {
    const canvas = host.current?.querySelector('canvas')
    if (!canvas || status !== 'ready') return
    canvas.setAttribute('aria-label', label)
    if (interactive) canvas.setAttribute('aria-describedby', hintId)
    else canvas.removeAttribute('aria-describedby')
  }, [status, interactive, label, hintId])

  const messages = {
    loading: t('designModelViewerLoading', { defaultValue: 'Loading 3D model…' }),
    webgl: t('designModelViewerWebgl', { defaultValue: '3D preview is unavailable. Check WebGL 2 support and hardware acceleration.' }),
    read: t('designModelViewerRead', { defaultValue: 'Could not read the model. Check the file path in this workspace.' }),
    invalid: t('designModelViewerInvalid', { defaultValue: 'This model is empty, damaged or unsupported.' }),
    external: t('designModelViewerExternal', { defaultValue: 'This model links to other files. Export it with all resources embedded.' }),
    complex: t('designModelViewerComplex', { defaultValue: 'This model is too complex to preview. Try reducing its detail or texture sizes.' })
  }
  const reset = t('designModelViewerReset', { defaultValue: 'Reset view' })
  const zoomIn = t('designModelViewerZoomIn', { defaultValue: 'Zoom in' })
  const zoomOut = t('designModelViewerZoomOut', { defaultValue: 'Zoom out' })
  const isolate = interactive ? stop : undefined
  const activeEditor = editing && runtime && editor
  const hasTimeline = !!runtime?.playback.clips.length
  const closeEditor = async () => {
    if (await editor?.canLeave.current?.() !== false) setReload(i => i + 1)
  }

  return (
    <div
      className={className}
      data-model-viewer=""
      data-editing={!!activeEditor}
      style={{
        position: 'relative', width: '100%', height: '100%', overflow: 'hidden',
        pointerEvents: interactive ? 'auto' : 'none', ...style
      }}
      role={interactive ? 'group' : 'img'}
      aria-label={label}
      aria-busy={status === 'loading'}
      // OrbitControls tracks pointermove and pointerup on the owner document.
      // Stop gesture starts here, but let captured moves and releases reach it.
      onPointerDown={isolate}
      onMouseDown={isolate}
      onMouseMove={isolate}
      onMouseUp={isolate}
      onClick={isolate}
      onDoubleClick={isolate}
      onContextMenu={isolate}
      onKeyDown={interactive ? e => { if (e.key !== 'Escape') stop(e) } : undefined}
      onWheel={isolate}
    >
      <div className="model-stage">
      <div ref={host} className="absolute inset-0" />
      {status !== 'ready' ? (
        <div role="status" className="absolute inset-0 grid place-items-center bg-ds-card p-3 text-center text-xs text-ds-muted">
          {messages[status]}
        </div>
      ) : interactive ? (
        <>
          {dimensions && measure && runtime && <ScultaDimensions runtime={runtime} report={dimensions} />}
          <div className="absolute right-2 top-2 flex max-w-[calc(100%-1rem)] items-center overflow-x-auto rounded-lg border border-ds-border-muted bg-ds-card/95 p-0.5 text-ds-ink shadow-sm">
            {dimensions && <button type="button" aria-label={t('scultaMeasure')} title={t('scultaMeasure')} aria-pressed={measure}
              className={`${buttonStyle} ${measure ? 'bg-accent-soft text-accent' : ''}`} onClick={() => setMeasure(value => !value)}><Ruler size={15} /></button>}
            {editor && runtime && !editing && <button type="button" className="flex h-7 shrink-0 items-center gap-1 rounded-md bg-accent-soft px-2 text-xs font-medium text-accent" onClick={() => setEditing(true)}>
              <Pencil size={13} />{t('designModelEditOpen')}
            </button>}
            <button type="button" className={buttonStyle} aria-label={reset} title={reset} onClick={() => viewer.current?.view('reset')}>
              <RotateCcw size={14} aria-hidden />
            </button>
            <button type="button" className={buttonStyle} onClick={() => viewer.current?.view('front')}>
              {t('designModelViewerFront', { defaultValue: 'Front' })}
            </button>
            <button type="button" className={buttonStyle} onClick={() => viewer.current?.view('top')}>
              {t('designModelViewerTop', { defaultValue: 'Top' })}
            </button>
            <span className="mx-0.5 h-4 border-l border-ds-border-muted" />
            <button type="button" className={buttonStyle} aria-label={zoomOut} title={zoomOut} onClick={() => viewer.current?.zoom(1.25)}>
              <Minus size={14} aria-hidden />
            </button>
            <button type="button" className={buttonStyle} aria-label={zoomIn} title={zoomIn} onClick={() => viewer.current?.zoom(0.8)}>
              <Plus size={14} aria-hidden />
            </button>
          </div>
          {hasTimeline && runtime && <ModelTimeline player={runtime.playback} disabled={busy} />}
          <div id={hintId} className={hasTimeline || scene.blender ? 'sr-only' : "pointer-events-none absolute bottom-2 left-1/2 w-max max-w-[calc(100%-1rem)] -translate-x-1/2 truncate rounded-md bg-ds-card/90 px-2 py-1 text-[11px] text-ds-muted"}>
            {activeEditor ? t('designModelEditPick') : t('designModelViewerHint', { defaultValue: 'Drag to rotate · Right-drag to pan · Scroll to zoom' })}
            <span className="sr-only">{t('designModelViewerKeys', { defaultValue: 'Use arrow keys to pan, Shift + arrows to rotate.' })}</span>
          </div>
        </>
      ) : null}
      </div>
      {activeEditor && runtime && <Suspense fallback={<span role="status">{t('designCanvasLoading')}</span>}>
        <ModelInspector runtime={runtime} target={activeEditor} workspaceRoot={workspaceRoot} title={label}
          busy={busy} setBusy={setBusy} close={closeEditor} />
      </Suspense>}
    </div>
  )
}
