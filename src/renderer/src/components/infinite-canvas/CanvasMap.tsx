import { useEffect, useRef, useState, type ReactElement } from 'react'
import { ChevronDown, ChevronRight, Map } from 'lucide-react'
import { KubaiFocus as Maximize } from '../icons/kubai-main-icons'
import { bounds, visibleCards, type Board, type Change, type Size, type View } from './canvas-model'
import { cardName, icons } from './canvas-controls'
import { mapFrame, moveViewport } from './canvas-map'
import './canvas-map.css'

type Props = {
  board: Board; area: Size; selected?: string; zh: boolean; change: Change
  locate: (id: string) => void; fit: () => void
}
type Gesture = {
  id: number; x: number; y: number; rect: DOMRect; view: View
  frame: ReturnType<typeof mapFrame>['frame']; moved: boolean; card?: string
}

export function CanvasMap({ board, area, selected, zh, change, locate, fit }: Props): ReactElement | null {
  const [open, setOpen] = useState(true)
  const drag = useRef<Gesture | null>(null)
  const [moving, setMoving] = useState(false)
  const setView = (view: View) => change(b => ({ ...b, view }))
  useEffect(() => {
    const cancel = () => {
      const gesture = drag.current
      if (!gesture) return
      drag.current = null
      setMoving(false)
      if (gesture.moved) change(b => ({ ...b, view: gesture.view }))
    }
    window.addEventListener('blur', cancel)
    return () => window.removeEventListener('blur', cancel)
  }, [change])
  const cards = visibleCards(board)
  const content = bounds(cards)
  if (!content) return null
  const { view } = board
  const { viewport, frame: live } = mapFrame(content, view, area, 2)
  const frame = drag.current?.frame ?? live
  const position = (box: typeof frame) => ({
    left: `${100 * (box.x - frame.x) / frame.width}%`, top: `${100 * (box.y - frame.y) / frame.height}%`,
    width: `${100 * box.width / frame.width}%`, height: `${100 * box.height / frame.height}%`
  })
  const hint = zh ? '点击窗口定位，拖动或用方向键移动视野' : 'Click a window to locate it. Drag or use arrow keys to pan.'
  const fitLabel = zh ? '全览所有窗口' : 'Fit all windows'
  return <div className="ic-map ds-no-drag">
    <div className="ic-row">
      <button aria-expanded={open} onClick={() => setOpen(!open)}><Map />{zh ? '导航图' : 'Minimap'}
        {open ? <ChevronDown /> : <ChevronRight />}</button>
      <button title={fitLabel} aria-label={fitLabel} onClick={fit}>{Math.round(view.zoom * 100)}% <Maximize /></button>
    </div>
    {open && <div className="ic-map-plane" data-moving={moving} tabIndex={0} role="group" title={hint} aria-label={hint}
      onKeyDown={e => {
        const g = drag.current
        if (g && e.key === 'Escape') {
          e.preventDefault(); drag.current = null; setMoving(false); setView(g.view)
          if (e.currentTarget.hasPointerCapture(g.id)) e.currentTarget.releasePointerCapture(g.id)
          return
        }
        if (g || e.altKey || e.ctrlKey || e.metaKey) return
        const x = Number(e.key === 'ArrowRight') - Number(e.key === 'ArrowLeft')
        const y = Number(e.key === 'ArrowDown') - Number(e.key === 'ArrowUp')
        if (!x && !y) return
        e.preventDefault()
        setView(moveViewport(view, viewport, { x: x / 5, y: y / 5 }))
      }}
      onPointerDown={e => {
        if (e.button !== 0 || drag.current) return
        const plane = e.currentTarget
        plane.focus({ preventScroll: true }); plane.setPointerCapture(e.pointerId)
        drag.current = { id: e.pointerId, x: e.clientX, y: e.clientY, rect: plane.getBoundingClientRect(),
          view, frame, moved: false, card: (e.target as Element).closest<HTMLElement>('[data-map-id]')?.dataset.mapId }
      }}
      onPointerMove={e => {
        const g = drag.current
        if (!g || g.id !== e.pointerId) return
        const dx = e.clientX - g.x, dy = e.clientY - g.y
        if (!g.moved && Math.hypot(dx, dy) < 3) return
        g.moved = true; setMoving(true)
        setView(moveViewport(g.view, g.frame, { x: dx / g.rect.width, y: dy / g.rect.height }))
      }}
      onPointerUp={e => {
        const g = drag.current
        if (!g || g.id !== e.pointerId) return
        drag.current = null; setMoving(false)
        if (g.moved) return
        if (g.card) { locate(g.card); return }
        const x = frame.x + (g.x - g.rect.left) / g.rect.width * frame.width
        const y = frame.y + (g.y - g.rect.top) / g.rect.height * frame.height
        setView({ ...view, x: area.width / 2 - x * view.zoom, y: area.height / 2 - y * view.zoom })
      }}
      onLostPointerCapture={e => {
        const g = drag.current
        if (g?.id !== e.pointerId) return
        drag.current = null; setMoving(false)
        if (g.moved) setView(g.view)
      }}>
      {[...cards].sort((a, b) => a.z - b.z).map(card => {
        const Icon = icons[card.kind]
        return <div key={card.id} data-map-id={card.id} data-current={selected === card.id}
          style={position(card)} title={cardName(card, zh, cards)}><Icon /></div>
      })}
      <div className="ic-map-view" style={position(viewport)} />
    </div>}
  </div>
}
