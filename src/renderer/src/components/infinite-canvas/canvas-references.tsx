import { memo, type ReactElement } from 'react'
import { Link2, LocateFixed, X } from 'lucide-react'
import { inkOutline, defaultInk } from './canvas-ink'
import { cardName } from './canvas-controls'
import { bounds, groupFrames, inkId, visibleBox, type Board, type Box, type Reference, type Stroke } from './canvas-model'
import { useConnections } from './canvas-connections'

export function ReferenceBar({ links, board, zh, unlink }: {
  links: Reference[]; board: Board; zh: boolean; unlink: (link: Reference) => void
}): ReactElement {
  const { edit, locate } = useConnections()
  return <div className="ic-references">{links.map(link => {
    const card = board.cards.find(c => c.id === link.from)
    const label = link.detached ? (zh ? '来源已移除' : 'Source removed')
      : card ? cardName(card, zh, board.cards) : (zh ? '画布标注' : 'Canvas drawing')
    const status = link.paused ? (zh ? '待重连' : 'Reconnect') : link.mode === 'operate' ? (zh ? '待授权' : 'Not granted')
      : link.mode === 'follow' ? (zh ? '持续关联' : 'Linked') : (zh ? '快照' : 'Snapshot')
    return <div key={link.id} data-mode={link.mode} data-paused={!!link.paused}>
      <button title={link.quote || label} onClick={() => edit?.(link)}><Link2 /><span>{label}</span><b>{status}</b></button>
      {!link.detached && <button aria-label={zh ? '定位来源' : 'Locate source'} onClick={() => locate?.(link.from)}><LocateFixed /></button>}
      <button aria-label={zh ? '移除引用' : 'Remove reference'} onClick={() => unlink(link)}><X /></button>
    </div>
  })}</div>
}

function connector(from: Box, to: Box): string {
  const dx = to.x + to.width / 2 - from.x - from.width / 2
  const dy = to.y + to.height / 2 - from.y - from.height / 2
  const horizontal = Math.abs(dx) > Math.abs(dy)
  const sx = horizontal ? Math.sign(dx) : 0
  const sy = horizontal ? 0 : Math.sign(dy)
  const x1 = from.x + (1 + sx) * from.width / 2, y1 = from.y + (1 + sy) * from.height / 2
  const x2 = to.x + (1 - sx) * to.width / 2, y2 = to.y + (1 - sy) * to.height / 2
  return `M${x1},${y1} C${horizontal ? (x1 + x2) / 2 : x1},${horizontal ? y1 : (y1 + y2) / 2} ${horizontal ? (x1 + x2) / 2 : x2},${horizontal ? y2 : (y1 + y2) / 2} ${x2},${y2}`
}

export function Lines({ board }: { board: Board }): ReactElement {
  const cards = new Map(board.cards.map(card => [card.id, visibleBox(card)]))
  for (const { group, members, box } of groupFrames(board)) {
    if (group.collapsed) for (const c of members) cards.set(c.id, { ...members[0], ...box })
  }
  const ink = bounds([], board.strokes)
  const pairs = new Set(board.links.filter(l => !l.detached).map(l => JSON.stringify([l.from, l.to])))
  function line(from: string, to: string, key: string, mode: string, paused = false) {
    const a = from === inkId ? ink : cards.get(from), b = cards.get(to)
    return a && b && (!('id' in a) || a.id !== b.id) && <path key={key} data-mode={mode} data-paused={paused} d={connector(a, b)} />
  }
  return <svg className="ic-lines" aria-hidden="true">
    {board.links.map(l => !l.detached && line(l.from, l.to, l.id, l.mode, !!l.paused))}
    {board.cards.map(c => c.branchOf && !pairs.has(JSON.stringify([c.branchOf, c.id])) &&
      line(c.branchOf, c.id, `branch:${c.id}`, 'branch'))}
  </svg>
}

// Redrawing a draft should not rebuild every committed polyline on each pointer sample.
const InkLine = memo(function InkLine({ stroke }: { stroke: Stroke }): ReactElement {
  const { shape = 'pen', width = defaultInk.width, color = defaultInk.color } = stroke
  return <polyline data-shape={shape} stroke={color} strokeWidth={width}
    points={inkOutline(stroke).map(p => `${p.x},${p.y}`).join(' ')} />
})

export function Ink({ strokes }: { strokes: Stroke[] }): ReactElement {
  return <svg className="ic-ink" aria-hidden="true">{strokes.map(s => <InkLine key={s.id} stroke={s} />)}</svg>
}
