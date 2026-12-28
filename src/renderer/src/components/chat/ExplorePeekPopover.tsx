import { useEffect, useRef, useState, type ReactElement, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { ArrowUpRight, X } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import { getProvider } from '../../agent/registry'
import type { ChatBlock, RuntimeChildActivity } from '../../agent/types'
import { formatRuntimeError } from '../../lib/format-runtime-error'
import { threadSnapshotLooksRunning } from '../../store/chat-store-runtime-helpers'
import {
  calculateComposerPopoverPlacement,
  type ComposerPopoverPlacement
} from './floating-composer-popover-placement'
import { bodyZoom } from '../../lib/body-zoom'
import { ExplorePeekBody } from './explore-peek-body'
import { formatChildActivityLabel, visibleExploreProgress } from './explore-peek-summary'

export { ExplorePeekBody } from './explore-peek-body'

const PEEK_POPOVER_WIDTH = 365
const PEEK_POPOVER_MAX_HEIGHT = 412
const PEEK_POLL_MS = 1_200

export type ExplorePeekPopoverProps = {
  open: boolean
  anchorEl: HTMLElement | null
  childId: string
  title: string
  elapsedLabel: string
  statusLabel: string
  activity?: RuntimeChildActivity
  summary?: string
  avatar?: ReactNode
  model?: string
  readOnly?: boolean
  onOpenSession?: () => void
  onClose: () => void
  onOpenChildThread?: (threadId: string) => void
}

export function ExplorePeekPopover(props: ExplorePeekPopoverProps): ReactElement | null {
  if (!props.open || typeof document === 'undefined') return null
  // Never paint one child's snapshot while another child's request is in flight.
  return createPortal(<PeekDialog key={props.childId} {...props} />, document.body)
}

function PeekDialog({
  anchorEl, childId, title, elapsedLabel, statusLabel, activity, summary,
  avatar, model, readOnly, onOpenSession, onClose, onOpenChildThread
}: ExplorePeekPopoverProps): ReactElement {
  const { t } = useTranslation('common')
  const popoverRef = useRef<HTMLDivElement>(null)
  const [trigger] = useState(() => {
    const focused = document.activeElement
    return focused instanceof HTMLElement && anchorEl?.contains(focused) ? focused : anchorEl
  })
  const [placement, setPlacement] = useState<ComposerPopoverPlacement | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [progress, setProgress] = useState<ReturnType<typeof visibleExploreProgress> | null>(null)
  const activityLabel = formatChildActivityLabel(activity)
  const openSession = onOpenSession ?? (childId && onOpenChildThread
    ? () => onOpenChildThread(childId) : undefined)

  useEffect(() => {
    if (!childId) return
    let cancelled = false
    let pollTimer: number | undefined
    const load = async (): Promise<void> => {
      try {
        const detail = await getProvider().getThreadDetail(childId)
        if (cancelled) return
        setProgress(visibleExploreProgress(detail.blocks as ChatBlock[]))
        setError(null)
        if (threadSnapshotLooksRunning(detail.blocks, detail.threadStatus)) {
          pollTimer = window.setTimeout(load, PEEK_POLL_MS)
        }
      } catch (err) {
        if (!cancelled) setError(formatRuntimeError(err))
      }
    }
    void load()
    return () => {
      cancelled = true
      window.clearTimeout(pollTimer)
    }
  }, [childId])

  useEffect(() => {
    if (!anchorEl) return
    const updatePlacement = (): void => {
      setPlacement(calculateComposerPopoverPlacement({
        anchorRect: anchorEl.getBoundingClientRect(),
        popoverHeight: popoverRef.current?.offsetHeight ?? 280,
        viewportHeight: window.innerHeight,
        viewportWidth: window.innerWidth,
        coordinateScale: bodyZoom(),
        preferredWidth: PEEK_POPOVER_WIDTH,
        maximumHeight: PEEK_POPOVER_MAX_HEIGHT
      }))
    }
    updatePlacement()
    const frame = window.requestAnimationFrame(updatePlacement)
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(updatePlacement)
    if (popoverRef.current) observer?.observe(popoverRef.current)
    window.addEventListener('resize', updatePlacement)
    window.addEventListener('scroll', updatePlacement, true)
    return () => {
      observer?.disconnect()
      window.cancelAnimationFrame(frame)
      window.removeEventListener('resize', updatePlacement)
      window.removeEventListener('scroll', updatePlacement, true)
    }
  }, [anchorEl])

  useEffect(() => {
    const onPointerDown = (event: PointerEvent): void => {
      const target = event.target
      if (!(target instanceof Node)) return
      if (anchorEl?.contains(target) || popoverRef.current?.contains(target)) return
      onClose()
    }
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') {
        trigger?.focus({ preventScroll: true })
        onClose()
      }
    }
    window.addEventListener('pointerdown', onPointerDown)
    window.addEventListener('keydown', onKeyDown)
    return () => {
      window.removeEventListener('pointerdown', onPointerDown)
      window.removeEventListener('keydown', onKeyDown)
    }
  }, [anchorEl, onClose, trigger])

  const positioned = Boolean(placement && anchorEl)
  useEffect(() => {
    if (positioned) popoverRef.current?.focus({ preventScroll: true })
  }, [positioned])

  return (
    <div
      ref={popoverRef}
      role="dialog"
      tabIndex={-1}
      aria-label={title || t('explorePeekTitle')}
      data-testid="explore-peek-popover"
      style={{
        position: 'fixed', left: placement?.left ?? -9999, top: placement?.top ?? -9999,
        width: placement?.width ?? PEEK_POPOVER_WIDTH,
        maxHeight: placement?.maxHeight ?? PEEK_POPOVER_MAX_HEIGHT,
        zIndex: 80, visibility: positioned ? 'visible' : 'hidden'
      }}
      className="ds-no-drag flex flex-col overflow-hidden rounded-[16px] border border-ds-border bg-ds-card shadow-[0_8px_28px_rgba(0,0,0,0.10)] outline-none"
    >
      <div className="flex shrink-0 items-start gap-2.5 border-b border-ds-border-muted px-3.5 py-3">
        {avatar && <div className="shrink-0">{avatar}</div>}
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-2">
            <h2 className="truncate text-[14px] font-semibold text-ds-ink" title={title}>{title}</h2>
            {readOnly && <span className="shrink-0 rounded-md bg-ds-card-muted px-1.5 text-[11.5px] text-ds-muted">{t('subagentReadOnly')}</span>}
          </div>
          <div role="status" className="mt-0.5 flex flex-wrap gap-x-2 text-[11.5px] tabular-nums text-ds-muted">
            {statusLabel && <span>{statusLabel}</span>}
            {elapsedLabel && <span>{elapsedLabel}</span>}
            {progress && <span>{t('subagentStepCount', { count: progress.total })}</span>}
          </div>
          {activityLabel && <div className="mt-1 truncate text-[12px] text-accent" title={activityLabel}>{activityLabel}</div>}
        </div>
        <button
          type="button"
          onClick={() => {
            trigger?.focus({ preventScroll: true })
            onClose()
          }}
          className="flex h-7 w-7 shrink-0 items-center justify-center rounded-md text-ds-muted hover:bg-ds-hover hover:text-ds-ink"
          aria-label={t('explorePeekClose')}
        >
          <X size={15} />
        </button>
      </div>
      <ExplorePeekBody
        loading={Boolean(childId && !progress && !error)}
        error={error}
        summary={summary}
        steps={progress?.steps ?? []}
      />
      {(model?.trim() || openSession) && (
        <div className="flex shrink-0 items-center gap-2 border-t border-ds-border-muted px-3.5 py-2 text-[12px] text-ds-muted">
          <span className="min-w-0 flex-1 truncate" title={model}>{model}</span>
          {openSession && (
            <button
              type="button"
              className="flex shrink-0 items-center gap-1 rounded-lg px-2 py-1.5 font-medium text-ds-ink hover:bg-ds-hover"
              onClick={() => {
                onClose()
                openSession()
              }}
            >
              {t('subagentOpenSession')} <ArrowUpRight size={14} aria-hidden="true" />
            </button>
          )}
        </div>
      )}
    </div>
  )
}
