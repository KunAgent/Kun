import { moveMembers } from './canvas-groups'
import { detailLevel } from './canvas-stream'
import { createCamera, gridStep, transform, wheelView, zoomCache } from './canvas-camera'
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react'
import { bodyZoom } from '../../lib/body-zoom'
import {
  topZ, updateCard, worldPoint,
  type Board, type Box, type Card, type Change, type Point, type Size, type Stroke, type Tool, type View
} from './canvas-model'
import { completeStroke, extendStroke, hitsInk, type Brush } from './canvas-ink'
import { addStroke, eraseStrokes } from './canvas-ink-history'
import { dragBox, presentationView, refitOverview, type Guides } from './canvas-layout'

type Eraser = {
  start: Point; previous?: Point; candidates: Stroke[]; removed: Set<Stroke>
}

type Drag = {
  owner: HTMLElement; moved?: boolean
  pointer: number; origin: Point; view: View; scale: number
  members?: Map<string, Point>; start?: Point; rect?: Box
  kind: 'marquee' | 'group' | 'move' | 'resize' | 'pan' | 'pen'; card?: Card; stroke?: Stroke; eraser?: Eraser
}

export function useCanvasGestures({ active, board, change, tool, brush, present, focused, select, onMarquee }: {
  active: boolean; board: Board; change: Change; tool: Tool; present: boolean; focused: boolean
  onMarquee: (box: Box) => void
  select: (id?: string) => void; brush: Brush
}) {
  const stage = useRef<HTMLDivElement>(null)
  const drag = useRef<Drag | null>(null)
  const [marquee, setMarquee] = useState<Box>()
  const [feedback, setFeedback] = useState<{ box: Box; guides: Guides; resizing: boolean }>()
  const [draft, draw] = useState<Stroke>()
  const [erased, previewErase] = useState<ReadonlySet<Stroke>>()
  const [area, setArea] = useState({ width: 1000, height: 650 })
  const lastArea = useRef<Size | null>(null)
  // Presentation can pan and zoom, but its camera never reaches board storage.
  const [camera, setCamera] = useState<View>()
  const resetCamera = useCallback(() => setCamera(undefined), [])
  const view = present ? camera ?? presentationView(board, area) : board.view
  const moveCamera = useCallback((next: View) => {
    if (present) setCamera(next)
    else change(b => ({ ...b, view: next }))
  }, [present, change])
  useLayoutEffect(() => {
    const el = stage.current
    if (!active || !el) return
    function measure(): void {
      if (!el?.clientWidth || !el.clientHeight) return
      const { clientWidth: width, clientHeight: height } = el
      const size = { width, height }
      setArea(s => s.width === width && s.height === height ? s : size)
      // Focus temporarily borrows the toolbar's space. Don't mistake that for
      // resizing the overview, or use the initial fallback as a real measurement.
      if (focused || present) return
      const previous = lastArea.current
      lastArea.current = size
      if (previous && !drag.current && (previous.width !== width || previous.height !== height)) {
        change(b => refitOverview(b, previous, size))
      }
    }
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(el)
    return () => observer.disconnect()
  }, [active, change, focused, present])
  const [level, setLevel] = useState(() => detailLevel(view.zoom))
  const lastLevel = useRef(level)
  const updateLevel = useCallback((zoom: number) => {
    const next = detailLevel(zoom, lastLevel.current)
    if (next !== lastLevel.current) {
      lastLevel.current = next
      setLevel(next)
    }
  }, [])
  useLayoutEffect(() => updateLevel(view.zoom), [view.zoom, updateLevel])
  const percent = useRef<Text | null>(null)
  useLayoutEffect(() => {
    const node = stage.current?.parentElement?.querySelector('.ic-percent')?.firstChild
    percent.current = node instanceof Text ? node : null
  }, [present, focused, active])
  const settledZoom = useRef(view.zoom)
  const motion = useMemo(() => createCamera(next => {
    const world = stage.current?.querySelector<HTMLElement>('.ic-world')
    const space = stage.current?.parentElement
    if (!world || !space || space.dataset.spotlightActive === 'true') return
    const cache = zoomCache(next.zoom, settledZoom.current, world.classList.contains('ic-zooming'), space.dataset.dense === 'true')
    world.style.transform = transform(cache === 'half' ? { ...next, zoom: next.zoom * 2 } : next)
    world.classList.toggle('ic-zooming', cache !== 'none')
    world.classList.toggle('ic-half', cache === 'half')
    updateLevel(next.zoom)
    const text = String(Math.round(next.zoom * 100))
    if (percent.current && percent.current.data !== text) percent.current.data = text
    const step = gridStep(next.zoom)
    space.style.backgroundSize = `${step}px ${step}px`
    space.style.backgroundPosition = `${next.x}px ${next.y}px`
  }, next => {
    const world = stage.current?.querySelector<HTMLElement>('.ic-world')
    if (world && stage.current?.parentElement?.dataset.spotlightActive !== 'true') {
      world.classList.remove('ic-zooming', 'ic-half')
      world.style.transform = transform(next)
    }
    moveCamera(next)
  }), [moveCamera, updateLevel])
  useLayoutEffect(() => () => motion.cancel(), [motion])
  useLayoutEffect(() => {
    if (focused || !active) motion.flush()
    else motion.cancel()
    settledZoom.current = view.zoom
    const world = stage.current?.querySelector<HTMLElement>('.ic-world')
    world?.classList.remove('ic-zooming', 'ic-half')
    if (world && !focused) world.style.transform = transform({ x: view.x, y: view.y, zoom: view.zoom })
  }, [active, focused, motion, view.x, view.y, view.zoom])
  const scroll = useRef({ time: -Infinity, content: false })
  useEffect(() => {
    const el = stage.current
    if (!active || !el || focused) return
    const wheel = (e: WheelEvent) => {
      if (drag.current || (!e.deltaX && !e.deltaY) || !(e.target instanceof Element)) return
      const now = performance.now()
      // A pinch takes over an existing scroll. Keep its momentum on the
      // canvas rather than scrolling a transcript beneath the pointer.
      if (e.ctrlKey || e.metaKey || now - scroll.current.time > 140) {
        scroll.current.content = !e.ctrlKey && !e.metaKey && tool === 'select' &&
          !e.target.closest('.ic-summary') && !!e.target.closest('.ic-content, .ic-references, .ic-group-list')
      }
      scroll.current.time = now
      if (!e.ctrlKey && !e.metaKey && scroll.current.content && tool === 'select') return
      e.preventDefault()
      const scale = bodyZoom()
      const rect = el.getBoundingClientRect()
      const anchor = { x: (e.clientX - rect.left) / scale, y: (e.clientY - rect.top) / scale }
      motion.move(wheelView(motion.current(view), e, anchor, scale, rect.height), true)
    }
    const settle = () => {
      scroll.current.time = -Infinity
      if (!drag.current) motion.flush()
    }
    el.addEventListener('wheel', wheel, { passive: false })
    window.addEventListener('keydown', settle, true)
    window.addEventListener('pointerdown', settle, true)
    window.addEventListener('blur', settle)
    return () => {
      el.removeEventListener('wheel', wheel)
      window.removeEventListener('keydown', settle, true)
      window.removeEventListener('pointerdown', settle, true)
      window.removeEventListener('blur', settle)
    }
  }, [active, motion, focused, tool, view])
  const finish = useCallback((commit: boolean) => {
    const g = drag.current
    if (!g) return
    drag.current = null
    if (g.owner.hasPointerCapture(g.pointer)) g.owner.releasePointerCapture(g.pointer)
    if (g.kind === 'marquee') {
      if (commit && g.rect) onMarquee(g.rect)
      setMarquee(undefined)
    } else if (g.kind === 'pen') {
      const { stroke, eraser } = g
      if (commit && stroke && completeStroke(stroke, g.scale * g.view.zoom)) {
        change(b => addStroke(b, stroke))
        const instance = g.card?.instance
        if (instance) {
          // A changed page still retains the drawing as historical evidence.
          // Only a matching document revision can supply a target suggestion.
          void window.kunGui.canvasBrowser({ op: 'inspect', instance }).then(result => {
            const evidence = result.ok && result.page?.revision
            if (!evidence) return
            change(b => !b.strokes.includes(stroke) || !b.cards.some(c => c.id === stroke.anchor && c.instance === instance)
              ? b : { ...b, strokes: b.strokes.map(s => s === stroke ? { ...s, evidence } : s) })
          }).catch(() => undefined)
        }
      }
      if (commit && eraser?.removed.size) change(b => eraseStrokes(b, eraser.removed))
      previewErase(undefined)
    } else if (!commit && g.moved) {
      // Cancel geometry only. A live terminal title or session draft may have changed.
      if (g.kind === 'pan') motion.move(g.view)
      else if (g.members) change(b => moveMembers(b, g.members!, 0, 0))
      else if (g.card) {
        const { id, x, y, width, height } = g.card
        change(b => updateCard(b, id, { x, y, width, height }))
      }
    }
    if (g.kind === 'pan') motion.flush()
    draw(undefined)
    setFeedback(undefined)
  }, [change, motion, onMarquee])
  useEffect(() => {
    const cancel = () => finish(false)
    if (!active) { cancel(); return }
    window.addEventListener('blur', cancel)
    return () => window.removeEventListener('blur', cancel)
  }, [active, finish])

  function erase(g: Eraser, point: Point, scale: number): void {
    const before = g.removed.size
    for (const stroke of g.candidates) {
      if (!g.removed.has(stroke) && hitsInk(stroke, g.previous ?? point, point, scale)) g.removed.add(stroke)
    }
    g.previous = point
    if (g.removed.size !== before) previewErase(new Set(g.removed))
  }

  function down(e: ReactPointerEvent<HTMLDivElement>): void {
    // Dialogs portalled outside the transformed stage are not canvas gestures.
    if (!active || drag.current || !e.currentTarget.contains(e.target as Node) || (e.button !== 0 && e.button !== 1)) return
    const target = e.target as Element
    const id = target.closest<HTMLElement>('[data-window]')?.dataset.window
    const card = board.cards.find(c => c.id === id)
    if (focused || (present && card && e.button !== 1)) return
    const pan = present || tool === 'pan' || e.button === 1
    const header = target.closest<HTMLElement>('[data-move-group]')
    const group = !pan && tool === 'select' && header && board.groups?.find(g => g.id === header.dataset.moveGroup)
    const marquee = !pan && (tool === 'group' || (tool === 'select' && !card && !header && e.shiftKey))
    if (!pan && !marquee && target.closest('.ic-group') && (!group || target.closest('button'))) return
    if (card && !pan && (tool === 'select' || tool === 'pen')) {
      select(card.id)
      // Mark the drawing surface in the rail and map without restacking overlapping windows.
      if (tool === 'select' && card.z !== topZ(board.cards)) change(b => updateCard(b, card.id, { z: topZ(b.cards) + 1 }))
    } else if (!card && !pan && !focused) select()
    if (tool === 'link' && !pan) { e.preventDefault(); return }
    const handle = marquee ? null : header || target.closest<HTMLElement>('[data-move], [data-resize]')
    if (!marquee && !pan && tool !== 'pen' && (target.closest('button,input') || (card && !handle))) return
    const kind = marquee ? 'marquee' : group ? 'group' : tool === 'pen' && !pan ? 'pen' : pan || !card ? 'pan' : handle?.hasAttribute('data-resize') ? 'resize' : 'move'
    e.preventDefault()
    const origin = { x: e.clientX, y: e.clientY }, scale = bodyZoom()
    // Do not leave keystrokes going to an editor after dragging a title or background.
    e.currentTarget.focus({ preventScroll: true })
    const owner = handle || e.currentTarget
    const gesture: Drag = { owner, kind, pointer: e.pointerId, origin, view, scale, card }
    if (group) {
      const members = new Set(group.members)
      gesture.members = new Map(board.cards.filter(c => members.has(c.id)).map(c => [c.id, { x: c.x, y: c.y }]))
    } else if (marquee) {
      const rect = e.currentTarget.getBoundingClientRect()
      gesture.start = worldPoint(view, { x: (origin.x - rect.left) / scale, y: (origin.y - rect.top) / scale })
    } else if (kind === 'pen') {
      const rect = e.currentTarget.getBoundingClientRect()
      const p = worldPoint(view, { x: (origin.x - rect.left) / scale, y: (origin.y - rect.top) / scale })
      const start = { x: p.x - (card?.x ?? 0), y: p.y - (card?.y ?? 0) }
      const anchor = card?.id, page = card?.url || card?.path
      const { shape, color, width } = brush
      if (shape === 'eraser') {
        const candidates = board.strokes.filter(s => s.anchor === anchor && s.page === page)
        gesture.eraser = { start, candidates, removed: new Set() }
        erase(gesture.eraser, start, scale * view.zoom)
      } else {
        gesture.stroke = { id: crypto.randomUUID(), anchor, page, points: [start], shape, color, width }
        if (shape === 'pen') draw(gesture.stroke)
      }
    }
    drag.current = gesture
    // Keep title double-clicks on the title rather than retargeting to the board.
    owner.setPointerCapture(e.pointerId)
  }
  function move(e: ReactPointerEvent<HTMLDivElement>): void {
    const g = drag.current
    if (!g || g.pointer !== e.pointerId) return
    const dx = (e.clientX - g.origin.x) / g.scale, dy = (e.clientY - g.origin.y) / g.scale
    if (g.kind !== 'pen' && !g.moved && Math.hypot(dx, dy) * g.scale < 3) return
    g.moved = true
    const x = dx / g.view.zoom, y = dy / g.view.zoom
    const { card, stroke, eraser } = g
    if (eraser) {
      // Pointer capture outlives the window under the pointer. Do not erase
      // through another window or bridge the gap when re-entering this one.
      const over = document.elementFromPoint(e.clientX, e.clientY)
      if (!over || !e.currentTarget.contains(over) || over.closest<HTMLElement>('[data-window]')?.dataset.window !== card?.id) {
        eraser.previous = undefined
        return
      }
      erase(eraser, { x: eraser.start.x + x, y: eraser.start.y + y }, g.scale * g.view.zoom)
    } else if (stroke) {
      g.stroke = extendStroke(stroke, { x, y }, g.scale * g.view.zoom, e.shiftKey)
      if (g.stroke !== stroke) draw(g.stroke)
    } else if (g.start) {
      g.rect = { x: g.start.x + Math.min(x, 0), y: g.start.y + Math.min(y, 0), width: Math.abs(x), height: Math.abs(y) }
      setMarquee(g.rect)
    } else if (g.members) {
      change(b => moveMembers(b, g.members!, x, y))
    } else if (g.kind === 'pan') {
      motion.move({ ...g.view, x: g.view.x + dx, y: g.view.y + dy })
    } else if (card) {
      const resizing = g.kind === 'resize'
      const { box, guides } = dragBox(card, board.cards, { x, y }, resizing, g.scale * g.view.zoom, e.altKey)
      change(b => updateCard(b, card.id, box))
      setFeedback({ box, guides, resizing })
    }
  }
  function end(e: ReactPointerEvent<HTMLDivElement>): void {
    const g = drag.current
    if (!g || e.pointerId !== g.pointer) return
    if (e.type === 'pointerup' && (g.kind === 'pen' || g.kind === 'marquee' || g.kind === 'group')) move(e)
    finish(e.type === 'pointerup')
  }
  return { area, level, marquee, view, resetCamera, draft, erased, stage, feedback, drag, finish, handlers: {
    onPointerDownCapture: down, onPointerMove: move, onPointerUp: end, onPointerCancel: end, onLostPointerCapture: end
  } }
}
