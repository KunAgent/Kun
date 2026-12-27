import { useEffect, useRef, useState, type ReactElement } from 'react'
import { createPortal } from 'react-dom'
import { useTranslation } from 'react-i18next'
import { X } from 'lucide-react'
import { useDesignHtmlPreview } from '../DesignHtmlPreviewHost'

export type ReviewSnapshot = { path: string; label: string }
type BoardSize = { width: number; height: number }

type PreviewProps = {
  workspaceRoot: string
  side: 'before' | 'after'
  snapshot: ReviewSnapshot
  size: BoardSize
  scale: number
}

function Snapshot({ workspaceRoot, side, snapshot, size, scale }: PreviewProps): ReactElement {
  const { t } = useTranslation('common')
  const title = `${t(side === 'before' ? 'designReviewBefore' : 'designReviewAfter')} · ${snapshot.label}`
  // Use the usual authorized, sandboxed preview path. Neither preview is the
  // live canvas guest or the prototype player, and neither accepts input.
  const preview = useDesignHtmlPreview({
    workspaceRoot, relativePath: snapshot.path, partition: `kun-proto-compare-${side}`,
    zoom: 1, retryMissingFile: false, mountWhileSkeleton: false, allow3d: true
  })
  const { state } = preview
  const unavailable = state.error || state.is3d || state.renderState === 'skeleton'
  return (
    <section className="flex min-h-0 min-w-0 flex-col gap-2" aria-label={title}>
      <h3 className="shrink-0 truncate text-center text-xs font-medium" title={snapshot.path}>{title}</h3>
      <div className="flex min-h-0 flex-1 justify-center overflow-hidden">
        <div inert className="relative shrink-0 overflow-hidden rounded-sm bg-white shadow-sm"
          style={{ width: size.width * scale, height: size.height * scale }}>
          {!unavailable && state.webviewUrl && preview.renderWebview({
            title, className: 'border-0', extraProps: { tabIndex: -1 },
            style: { display: 'flex', ...size, transform: `scale(${scale})`, transformOrigin: 'top left', pointerEvents: 'none' }
          })}
          {unavailable || !state.ready ? (
            <div className="absolute inset-0 grid place-items-center bg-ds-elevated p-3 text-center text-xs text-ds-muted" role="status">
              {t(unavailable ? 'designReviewUnavailable' : 'designCanvasLoading')}
            </div>
          ) : null}
        </div>
      </div>
    </section>
  )
}

export function CanvasReviewCompare({ workspaceRoot, size, before, after, onClose }: {
  workspaceRoot: string
  size: BoardSize
  before: ReviewSnapshot
  after: ReviewSnapshot
  onClose: () => void
}): ReactElement {
  const { t } = useTranslation('common')
  const dialog = useRef<HTMLDialogElement>(null)
  const viewport = useRef<HTMLDivElement>(null)
  const [fit, setFit] = useState(true)
  const [available, setAvailable] = useState({ width: 0, height: 0 })
  useEffect(() => {
    const modal = dialog.current
    const host = viewport.current
    if (!modal || !host) return
    modal.showModal()
    const measure = (): void => setAvailable({ width: host.clientWidth, height: host.clientHeight })
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(host)
    return () => { observer.disconnect(); modal.close() }
  }, [])
  // Use identical viewport dimensions and scale. One outer scroll container
  // keeps the same vertical section visible on both long boards in fill mode.
  const scale = Math.max(0.001, Math.min(1, (available.width - 16) / (2 * size.width),
    fit ? (available.height - 32) / size.height : 1))
  return createPortal(
    <dialog ref={dialog} aria-label={t('designReviewCompare')} onCancel={onClose}
      onKeyDown={event => event.stopPropagation()}
      className="ds-no-drag m-auto h-[92vh] w-[96vw] max-w-none overflow-hidden rounded-xl border border-ds-border bg-ds-elevated p-0 text-ds-ink shadow-xl backdrop:bg-black/40">
      <div className="flex h-full flex-col">
        <header className="flex shrink-0 flex-wrap items-center gap-2 border-b border-ds-border px-3 py-2 text-xs">
          <strong className="mr-auto">{t('designReviewCompare')} · {Math.round(size.width)} × {Math.round(size.height)}</strong>
          <button type="button" className="rounded-md px-3 py-2 hover:bg-ds-hover" onClick={() => setFit(!fit)}>
            {t(fit ? 'canvasFocusFill' : 'canvasFocusFit')}
          </button>
          <button type="button" className="rounded-md p-2 hover:bg-ds-hover" onClick={onClose} aria-label={t('close')}>
            <X className="h-4 w-4" />
          </button>
        </header>
        <div className="min-h-0 flex-1 bg-ds-hover/50 p-3">
          <div ref={viewport} className="h-full overflow-auto overscroll-contain [scrollbar-gutter:stable]" tabIndex={0}>
            {available.width > 0 && <div className="grid grid-cols-2 gap-4">
              <Snapshot workspaceRoot={workspaceRoot} side="before" snapshot={before} size={size} scale={scale} />
              <Snapshot workspaceRoot={workspaceRoot} side="after" snapshot={after} size={size} scale={scale} />
            </div>}
          </div>
        </div>
      </div>
    </dialog>, document.body
  )
}
