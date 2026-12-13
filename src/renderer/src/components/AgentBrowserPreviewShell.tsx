import { useCallback, useEffect, useLayoutEffect, useRef, useState, type PointerEvent, type ReactNode, type RefObject } from 'react'
import { createPortal } from 'react-dom'
import { useTranslation } from 'react-i18next'
import type { BrowserUsePreviewPointer, BrowserUseViewState } from '@shared/browser-use'
import { AgentBrowserPreviewControls, type AgentBrowserPreviewActions } from './AgentBrowserPreviewControls'
import {
  BROWSER_PREVIEW_RADIUS, type BrowserPreviewFrame, type BrowserPreviewResizeDirection
} from './agent-browser-preview-layout'
import { browserUsePreviewNeedsAttention } from './agent-browser-preview-state'
import { useAgentBrowserPreviewFrame } from './use-agent-browser-preview-frame'

const handles: Array<[BrowserPreviewResizeDirection, string]> = [
  ['n', '-top-2.5 left-3 right-3 h-2.5 cursor-ns-resize'],
  ['s', '-bottom-2.5 left-3 right-3 h-2.5 cursor-ns-resize'],
  ['e', '-right-2.5 bottom-3 top-3 w-2.5 cursor-ew-resize'],
  ['w', '-left-2.5 bottom-3 top-3 w-2.5 cursor-ew-resize'],
  ['ne', '-right-2.5 -top-2.5 size-3.5 cursor-nesw-resize'],
  ['nw', '-left-2.5 -top-2.5 size-3.5 cursor-nwse-resize'],
  ['se', '-bottom-2.5 -right-2.5 size-3.5 cursor-nwse-resize'],
  ['sw', '-bottom-2.5 -left-2.5 size-3.5 cursor-nesw-resize']
]

function pointInsideRect(x: number, y: number, rect: DOMRect | undefined, pad = 0): boolean {
  if (!rect || rect.width <= 0 || rect.height <= 0) return false
  return x >= rect.left - pad && x <= rect.right + pad && y >= rect.top - pad && y <= rect.bottom + pad
}

export function AgentBrowserPreviewShell({
  state, children, collapsed = false, occluded = false, forceAttention = false, overlay, collapsedBar, ...actions
}: AgentBrowserPreviewActions & {
  state: BrowserUseViewState
  collapsed?: boolean
  occluded?: boolean
  forceAttention?: boolean
  overlay?: ReactNode
  collapsedBar?: (gestures: ReturnType<typeof useAgentBrowserPreviewFrame>, bar: RefObject<HTMLDivElement | null>) => ReactNode
  children: (frame: BrowserPreviewFrame, visible: boolean) => ReactNode
}) {
  const { t } = useTranslation('common')
  const canvas = useRef<HTMLDivElement | null>(null)
  const frameRef = useRef<HTMLElement | null>(null)
  const toolsRef = useRef<HTMLDivElement | null>(null)
  const bar = useRef<HTMLDivElement | null>(null)
  const nativeHandler = useRef<(event: BrowserUsePreviewPointer) => void>(undefined)
  const hideTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const [expanded, setExpanded] = useState(false)
  const [hovered, setHovered] = useState(false)
  const [focusWithin, setFocusWithin] = useState(false)
  const [moreOpen, setMoreOpen] = useState(false)
  const attention = browserUsePreviewNeedsAttention(state, state.threadId ?? null)
  const consent = Boolean(state.pendingOriginConsent || state.pendingActionConsent)
  const manual = state.controlOwner === 'manual'
  const stopped = state.lifecycle === 'stopped'
  const failed = Boolean(actions.operationError || state.lifecycle === 'error' || state.capabilityStatus === 'unavailable' || state.capabilityStatus === 'disabled')
  const activeTab = state.tabs.find((item) => item.id === state.activeTabId) ?? state.tabs.find((item) => item.active)
  const tabId = activeTab?.id
  const loading = !failed && !stopped && (state.lifecycle === 'loading' || (activeTab ?? state.tabs[0])?.loading)
  const pageVisible = !collapsed && !occluded && !overlay && !attention && !forceAttention && !failed && !stopped && Boolean(tabId)
  const pageDraggable = pageVisible && !expanded && state.controlOwner === 'agent'
  const gestures = useAgentBrowserPreviewFrame(canvas, state, {
    expanded, forceAttention, collapsed, occluded, pageDraggable, tabId, bar
  })
  const { frame, container, activeGesture, ready } = gestures
  const pageDragging = activeGesture === 'page'
  const resizing = Boolean(activeGesture && activeGesture !== 'move' && activeGesture !== 'page' && activeGesture !== 'bar')

  const clearHideTimer = useCallback(() => {
    if (hideTimer.current !== null) {
      clearTimeout(hideTimer.current)
      hideTimer.current = null
    }
  }, [])

  const showControls = useCallback(() => {
    clearHideTimer()
    setHovered(true)
  }, [clearHideTimer])

  const scheduleHideControls = useCallback(() => {
    clearHideTimer()
    hideTimer.current = setTimeout(() => {
      hideTimer.current = null
      setHovered(false)
    }, 220)
  }, [clearHideTimer])

  useEffect(() => clearHideTimer, [clearHideTimer])

  useEffect(() => {
    if (collapsed || occluded) {
      clearHideTimer()
      setHovered(false)
      setFocusWithin(false)
      setMoreOpen(false)
    }
  }, [collapsed, occluded, clearHideTimer])

  useLayoutEffect(() => {
    nativeHandler.current = (event) => {
      if (event.threadId !== state.threadId || event.sessionId !== state.sessionId ||
        event.turnId !== state.turnId || event.tabId !== tabId || !Number.isFinite(event.x) || !Number.isFinite(event.y)) return
      if (event.type === 'leave') scheduleHideControls()
      else if (event.type === 'enter' || ((event.type === 'down' || event.type === 'move' || event.type === 'up') &&
        pointInsideRect(event.x, event.y, frameRef.current?.getBoundingClientRect(), 2))) showControls()
      if (pageDraggable) gestures.nativePointer(event)
    }
  })

  useLayoutEffect(() => {
    if (!ready || !pageVisible) return
    let subscribed = true
    const unsubscribe = window.kunGui?.onBrowserUsePreviewPointer?.((event: BrowserUsePreviewPointer) => {
      if (subscribed) nativeHandler.current?.(event)
    })
    return () => { subscribed = false; unsubscribe?.() }
  }, [ready, pageVisible, state.threadId, state.sessionId, state.turnId, tabId])

  // Keep hover stable across the DOM edge, the native view, and the toolbar.
  useEffect(() => {
    if (!hovered || collapsed || occluded) return
    const onWindowPointerMove = (event: globalThis.PointerEvent) => {
      const inFrame = pointInsideRect(event.clientX, event.clientY, frameRef.current?.getBoundingClientRect(), 12)
      const inTools = pointInsideRect(event.clientX, event.clientY, toolsRef.current?.getBoundingClientRect(), 12)
      if (inFrame || inTools) clearHideTimer()
      else if (hideTimer.current === null) scheduleHideControls()
    }
    const onWindowBlur = () => {
      clearHideTimer()
      setHovered(false)
    }
    window.addEventListener('pointermove', onWindowPointerMove, { passive: true })
    window.addEventListener('blur', onWindowBlur)
    return () => {
      window.removeEventListener('pointermove', onWindowPointerMove)
      window.removeEventListener('blur', onWindowBlur)
    }
  }, [hovered, collapsed, occluded, clearHideTimer, scheduleHideControls])

  const handlePointerLeave = (event: PointerEvent<HTMLElement>) => {
    // Entering the native WebContentsView inside the frame emits pointerleave
    // with coordinates still inside the frame bounds; keep the toolbar visible.
    if (pointInsideRect(event.clientX, event.clientY, frameRef.current?.getBoundingClientRect(), 2)) return
    if (pointInsideRect(event.clientX, event.clientY, toolsRef.current?.getBoundingClientRect(), 2)) return
    scheduleHideControls()
  }

  const controlsVisible = !collapsed && !occluded && !resizing && !pageDragging && (
    activeGesture === 'move' || hovered || focusWithin || moreOpen || manual || consent || expanded || forceAttention
  )
  const placeBelow = frame.y < 58
  const alignLeft = !expanded && frame.x < container.width - (frame.x + frame.width)

  const frameRingClass = failed || consent
    ? 'ring-2 ring-red-500/80 shadow-[0_18px_42px_-10px_rgba(15,23,42,0.34)]'
    : manual
      ? 'ring-2 ring-amber-500/85 shadow-[0_0_20px_rgba(245,158,11,0.24),0_18px_42px_-10px_rgba(15,23,42,0.32)]'
      : stopped
        ? 'ring-1 ring-ds-border-strong shadow-[0_16px_36px_-10px_rgba(15,23,42,0.22)]'
        : 'ring-2 ring-blue-500/75 shadow-[0_0_22px_rgba(59,108,246,0.26),0_18px_42px_-10px_rgba(15,23,42,0.32)]'

  const content = <div ref={canvas} className={`pointer-events-none inset-0 z-[80] ${expanded ? 'fixed' : 'absolute'}`} data-browser-preview-canvas>
    {ready ? <section ref={frameRef}
      aria-label={collapsed ? undefined : t('browserUseFloatingTitle')}
      aria-hidden={collapsed || occluded}
      data-browser-preview-frame
      data-browser-preview-expanded={expanded}
      data-browser-preview-page-dragging={pageDragging}
      onPointerEnter={showControls}
      onPointerLeave={handlePointerLeave}
      onFocus={() => setFocusWithin(true)}
      onBlur={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setFocusWithin(false)
      }}
      className={`ds-no-drag pointer-events-auto absolute select-none bg-ds-card transition-shadow duration-150 ${
        pageDragging ? 'opacity-95 ring-2 ring-blue-500/75 shadow-[0_24px_56px_-8px_rgba(15,23,42,0.5)]' : frameRingClass
      }`}
      style={{
        left: frame.x, top: frame.y, width: frame.width, height: frame.height,
        borderRadius: BROWSER_PREVIEW_RADIUS,
        visibility: collapsed || occluded ? 'hidden' : 'visible'
      }}>
      <div className={`pointer-events-auto absolute inset-0 overflow-hidden ${pageDraggable ? `touch-none ${pageDragging ? 'cursor-grabbing' : 'cursor-grab'}` : ''}`}
        style={{ borderRadius: BROWSER_PREVIEW_RADIUS }}
        onPointerDown={pageDraggable ? gestures.beginPage : undefined} {...(pageDraggable ? gestures.pointerEvents : {})}>
        {children(frame, !collapsed && !occluded && !overlay)}
        {overlay}
      </div>

      {loading && !collapsed && !occluded ? <div aria-hidden="true"
        className="pointer-events-none absolute inset-x-3 -bottom-[3px] h-[2px] overflow-hidden rounded-full bg-blue-500/20">
        <div className="h-full w-1/2 animate-pulse rounded-full bg-blue-500 motion-reduce:animate-none" />
      </div> : null}

      <AgentBrowserPreviewControls
        state={state}
        attention={attention}
        gestures={gestures}
        expanded={expanded}
        onToggleExpanded={() => setExpanded(!expanded)}
        visible={controlsVisible}
        hideImmediately={pageDragging}
        placeBelow={placeBelow}
        alignLeft={alignLeft}
        containerRef={toolsRef}
        onMoreChange={setMoreOpen}
        {...actions}
        onClose={() => {
          if (consent) return
          gestures.anchorBarToFrame()
          setExpanded(false)
          actions.onClose()
        }}
      />

      {resizing && !collapsed && !occluded ? <div aria-hidden="true"
        className="pointer-events-none absolute -bottom-7 left-1/2 -translate-x-1/2 rounded-full border border-ds-border-strong bg-ds-card/95 px-2.5 py-0.5 text-[10.5px] font-medium tabular-nums text-ds-ink shadow-md backdrop-blur-md">
        {frame.width} × {frame.height}
      </div> : null}

      {!expanded && !collapsed && !occluded ? handles.map(([direction, className]) => <div key={direction} role="presentation"
        title={t('browserUseResizePreview')} data-browser-preview-resize={direction}
        className={`pointer-events-auto absolute z-[90] touch-none ${className}`}
        onPointerEnter={showControls}
        onPointerDown={(event) => gestures.begin(event, direction)} {...gestures.pointerEvents} />) : null}
    </section> : null}
    {ready && collapsed && !occluded ? collapsedBar?.(gestures, bar) : null}
  </div>
  return expanded && typeof document !== 'undefined' ? createPortal(content, document.body) : content
}
