import { useCallback, useLayoutEffect, useRef, useState, type KeyboardEvent, type PointerEvent, type RefObject } from 'react'
import type { BrowserUsePreviewPointer, BrowserUseViewState } from '@shared/browser-use'
import { bodyZoom, toLayoutPx } from '../lib/body-zoom'
import { observeBrowserLayout } from './agent-browser-layout-observer'
import { browserUsePreviewNeedsAttention, useAgentBrowserPreviewStore } from './agent-browser-preview-state'
import {
  BROWSER_PREVIEW_DEFAULT_WIDTH, moveBrowserPreview, resolveBrowserPreviewFrame, resizeBrowserPreview,
  type BrowserPreviewFrame, type BrowserPreviewPosition, type BrowserPreviewResizeDirection, type BrowserPreviewSize
} from './agent-browser-preview-layout'

type GestureKind = 'move' | 'page' | 'bar' | BrowserPreviewResizeDirection
interface Gesture {
  kind: GestureKind
  start: BrowserPreviewFrame
  origin: BrowserPreviewPosition
  scale: number
  pointer?: { id: number; element: HTMLElement }
  next?: BrowserPreviewFrame
}

interface FrameOptions {
  expanded?: boolean
  forceAttention?: boolean
  collapsed?: boolean
  occluded?: boolean
  pageDraggable?: boolean
  tabId?: string
  bar?: RefObject<HTMLDivElement | null>
}

const ARROW_DELTAS: Record<string, readonly [number, number]> = {
  ArrowLeft: [-16, 0], ArrowRight: [16, 0], ArrowUp: [0, -16], ArrowDown: [0, 16]
}
const EMPTY_SIZE = { width: 0, height: 0 }
const isResize = (kind: GestureKind): kind is BrowserPreviewResizeDirection => kind !== 'move' && kind !== 'page' && kind !== 'bar'

export function useAgentBrowserPreviewFrame(
  canvas: RefObject<HTMLDivElement | null>, state: BrowserUseViewState,
  { expanded = false, forceAttention = false, collapsed = false, occluded = false, pageDraggable = false, tabId, bar }: FrameOptions = {}
) {
  const [container, setContainer] = useState<BrowserPreviewSize>(EMPTY_SIZE)
  const [expandedPosition, setExpandedPosition] = useState<BrowserPreviewPosition | null>(null)
  const [barSize, setBarSize] = useState<BrowserPreviewSize>(EMPTY_SIZE)
  // Render changes immediately without persisting a position that may be cancelled.
  const [draft, setDraft] = useState<{ kind: GestureKind; frame: BrowserPreviewFrame } | null>(null)
  const gesture = useRef<Gesture | null>(null)
  const suppressBarClick = useRef(false)
  const geometry = useAgentBrowserPreviewStore((store) => state.threadId ? store.byThreadId[state.threadId]?.geometry : undefined)
  const fittedFrame = resolveBrowserPreviewFrame(
    container, geometry, forceAttention || browserUsePreviewNeedsAttention(state, state.threadId ?? null), expanded
  )
  const baseFrame = expanded && expandedPosition
    ? { ...fittedFrame, ...moveBrowserPreview(expandedPosition, fittedFrame, container) } : fittedFrame
  const ready = container.width > 0 && container.height > 0
  const barFrame = { ...barSize, ...moveBrowserPreview(geometry?.position ?? baseFrame, barSize, container) }
  const frame = draft && draft.kind !== 'bar' ? draft.frame : baseFrame

  const reset = useCallback(() => {
    const current = gesture.current
    if (!current) return
    gesture.current = null
    setDraft(null)
    const pointer = current.pointer
    if (pointer?.element.hasPointerCapture?.(pointer.id)) pointer.element.releasePointerCapture(pointer.id)
  }, [])
  const cancel = useCallback(() => {
    if (gesture.current?.kind === 'bar') suppressBarClick.current = true
    reset()
  }, [reset])

  useLayoutEffect(() => {
    cancel()
  }, [cancel, state.threadId, state.sessionId, state.turnId, tabId, expanded, collapsed, occluded])
  useLayoutEffect(() => {
    setExpandedPosition(null)
  }, [expanded, state.threadId, state.sessionId, state.turnId])
  useLayoutEffect(() => {
    if (!pageDraggable && gesture.current?.kind === 'page') cancel()
  }, [cancel, pageDraggable])
  useLayoutEffect(() => {
    const onKeyDown = (event: globalThis.KeyboardEvent) => {
      if (event.key !== 'Escape' || !gesture.current) return
      event.preventDefault()
      event.stopPropagation()
      cancel()
    }
    window.addEventListener('keydown', onKeyDown, true)
    window.addEventListener('blur', cancel)
    return () => {
      window.removeEventListener('keydown', onKeyDown, true)
      window.removeEventListener('blur', cancel)
    }
  }, [cancel])

  useLayoutEffect(() => {
    const element = canvas.current
    if (!element) return
    const measure = () => {
      const rect = element.getBoundingClientRect()
      const scale = bodyZoom()
      if (gesture.current && gesture.current.scale !== scale) cancel()
      const width = toLayoutPx(rect.width, scale)
      const height = toLayoutPx(rect.height, scale)
      setContainer((before) => before.width === width && before.height === height ? before : { width, height })
    }
    measure()
    return observeBrowserLayout(element, measure)
  }, [canvas, state.threadId, state.sessionId, expanded, cancel])

  useLayoutEffect(() => {
    const element = bar?.current
    if (!element || !collapsed || occluded || !ready) return
    const measure = () => {
      const rect = element.getBoundingClientRect()
      const scale = bodyZoom()
      const width = toLayoutPx(rect.width, scale)
      const height = toLayoutPx(rect.height, scale)
      setBarSize((before) => before.width === width && before.height === height ? before : { width, height })
    }
    measure()
    return observeBrowserLayout(element, measure)
  }, [bar, collapsed, occluded, ready])

  const save = (next: BrowserPreviewFrame, resizing: boolean) => {
    const position = { x: next.x, y: next.y }
    if (expanded) { setExpandedPosition(position); return }
    useAgentBrowserPreviewStore.getState().setGeometry(state, {
      width: resizing ? next.width : geometry?.width ?? BROWSER_PREVIEW_DEFAULT_WIDTH, position
    })
  }
  const start = (kind: GestureKind, x: number, y: number, pointer?: Gesture['pointer']) => {
    if (!ready || occluded || (expanded && kind !== 'move') || gesture.current || (kind === 'bar') !== collapsed ||
      (kind === 'page' && !pageDraggable)) return false
    const initial = kind === 'bar' ? barFrame : baseFrame
    gesture.current = { kind, start: initial, origin: { x, y }, scale: bodyZoom(), pointer }
    if (isResize(kind)) setDraft({ kind, frame: initial })
    return true
  }
  const beginWithPointer = (event: PointerEvent<HTMLElement>, kind: GestureKind) => {
    if (event.button !== 0 || !start(kind, event.clientX, event.clientY, { id: event.pointerId, element: event.currentTarget })) return
    if (kind === 'bar') suppressBarClick.current = false
    else event.preventDefault()
    event.currentTarget.setPointerCapture(event.pointerId)
    event.stopPropagation()
  }
  const update = (current: Gesture, x: number, y: number) => {
    if (current.scale !== bodyZoom()) { cancel(); return }
    const delta = { x: toLayoutPx(x - current.origin.x, current.scale), y: toLayoutPx(y - current.origin.y, current.scale) }
    if (!current.next && Math.hypot(delta.x, delta.y) < 6) return
    const { kind, start } = current
    const next = isResize(kind) ? resizeBrowserPreview(start, kind, delta, container)
      : { ...start, ...moveBrowserPreview({ x: start.x + delta.x, y: start.y + delta.y }, start, container) }
    if (kind === 'bar') suppressBarClick.current = true
    if (current.next?.x === next.x && current.next.y === next.y && current.next.width === next.width) return
    current.next = next
    setDraft({ kind, frame: next })
  }
  const finish = (current: Gesture, x: number, y: number) => {
    update(current, x, y)
    if (gesture.current !== current) return
    if (current.next) save(current.next, isResize(current.kind))
    reset()
  }
  const move = (event: PointerEvent<HTMLElement>) => {
    const current = gesture.current
    if (current?.pointer?.id === event.pointerId && current.pointer.element === event.currentTarget) update(current, event.clientX, event.clientY)
  }
  const end = (event: PointerEvent<HTMLElement>) => {
    const current = gesture.current
    if (current?.pointer?.id === event.pointerId && current.pointer.element === event.currentTarget) finish(current, event.clientX, event.clientY)
  }
  const cancelPointer = (event: PointerEvent<HTMLElement>) => {
    const pointer = gesture.current?.pointer
    if (pointer?.id === event.pointerId && pointer.element === event.currentTarget) cancel()
  }
  const nativeGesture = () => gesture.current?.kind === 'page' && !gesture.current.pointer ? gesture.current : null
  const keyDown = (event: KeyboardEvent<HTMLElement>) => {
    const delta = ARROW_DELTAS[event.key]
    if (!delta || (expanded && event.shiftKey) || collapsed || occluded || gesture.current || event.metaKey || event.ctrlKey || event.altKey) return
    event.preventDefault()
    const next = event.shiftKey ? resizeBrowserPreview(frame, 'se', { x: delta[0], y: delta[1] }, container)
      : { ...frame, ...moveBrowserPreview({ x: frame.x + delta[0], y: frame.y + delta[1] }, frame, container) }
    save(next, event.shiftKey)
  }
  return {
    frame, container, activeGesture: draft?.kind ?? null, ready, suppressBarClick,
    barFrame: draft?.kind === 'bar' ? draft.frame : barFrame,
    anchorBarToFrame: () => {
      // The bar can reach farther than a full preview. Keep its anchor at the
      // actual, clamped frame position when switching between presentations.
      if (!expanded && geometry && (geometry.position.x !== baseFrame.x || geometry.position.y !== baseFrame.y)) {
        save(baseFrame, false)
      }
    },
    begin: (event: PointerEvent<HTMLElement>, direction?: BrowserPreviewResizeDirection) => beginWithPointer(event, direction ?? 'move'),
    beginBar: (event: PointerEvent<HTMLElement>) => beginWithPointer(event, 'bar'),
    beginPage: (event: PointerEvent<HTMLElement>) => beginWithPointer(event, 'page'),
    nativePointer: ({ type, x, y }: BrowserUsePreviewPointer) => {
      if (type === 'down') { start('page', x, y); return }
      const current = nativeGesture()
      if (!current) return
      if (type === 'move') update(current, x, y)
      else if (type === 'up') finish(current, x, y)
      else if (type === 'cancel') cancel()
    },
    keyDown, pointerEvents: { onPointerMove: move, onPointerUp: end, onPointerCancel: cancelPointer, onLostPointerCapture: cancelPointer }
  }
}
