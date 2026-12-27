import type { Design3dScene } from '@shared/design-3d'
import { Minus, Plus, RotateCcw } from 'lucide-react'
import { useId, useLayoutEffect, useRef, useState, type CSSProperties, type ReactElement } from 'react'
import { useTranslation } from 'react-i18next'
import { captureThumbnail, mountViewer, type ViewerStatus } from './model-viewer'

type Props = {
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
  workspaceRoot,
  interactive = true,
  className,
  style,
  title,
  onThumbnail
}: Props): ReactElement {
  const { t } = useTranslation('common')
  const host = useRef<HTMLDivElement>(null)
  const viewer = useRef<ReturnType<typeof mountViewer> | null>(null)
  const thumbnail = useRef(onThumbnail)
  const [status, setStatus] = useState<ViewerStatus>('loading')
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
    const instance = mountViewer(host.current, JSON.parse(sceneKey), workspaceRoot, setStatus, (canvas) => {
      thumbnail.current?.(canvas ? captureThumbnail(canvas) : null)
    })
    viewer.current = instance
    return () => {
      viewer.current = null
      instance.dispose()
    }
  }, [sceneKey, workspaceRoot])

  useLayoutEffect(() => {
    viewer.current?.setInteractive(interactive)
  }, [interactive, sceneKey, workspaceRoot])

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

  return (
    <div
      className={className}
      style={{
        position: 'relative', width: '100%', height: '100%', overflow: 'hidden',
        pointerEvents: interactive ? 'auto' : 'none', ...style
      }}
      role={interactive ? 'group' : 'img'}
      aria-label={label}
      aria-busy={status === 'loading'}
      onPointerDown={isolate}
      onPointerMove={isolate}
      onPointerUp={isolate}
      onPointerCancel={isolate}
      onMouseDown={isolate}
      onMouseMove={isolate}
      onMouseUp={isolate}
      onClick={isolate}
      onDoubleClick={isolate}
      onContextMenu={isolate}
      onKeyDown={isolate}
      onWheel={isolate}
    >
      <div ref={host} className="absolute inset-0" />
      {status !== 'ready' ? (
        <div role="status" className="absolute inset-0 grid place-items-center bg-ds-card p-3 text-center text-xs text-ds-muted">
          {messages[status]}
        </div>
      ) : interactive ? (
        <>
          <div className="absolute right-2 top-2 flex max-w-[calc(100%-1rem)] items-center overflow-x-auto rounded-lg border border-ds-border-muted bg-ds-card/95 p-0.5 text-ds-ink shadow-sm">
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
          <div id={hintId} className="pointer-events-none absolute bottom-2 left-1/2 w-max max-w-[calc(100%-1rem)] -translate-x-1/2 truncate rounded-md bg-ds-card/90 px-2 py-1 text-[11px] text-ds-muted">
            {t('designModelViewerHint', { defaultValue: 'Drag to rotate · Right-drag to pan · Scroll to zoom' })}
            <span className="sr-only">{t('designModelViewerKeys', { defaultValue: 'Use arrow keys to pan, Shift + arrows to rotate.' })}</span>
          </div>
        </>
      ) : null}
    </div>
  )
}
