import { workspaceRootScopeKey } from '../../lib/workspace-path'
import type { InkStyle } from './canvas-ink'
import type { InkHistory } from './canvas-ink-history'

export const inkId = 'canvas:ink'
export const kinds = ['browser', 'terminal', 'agent', 'file'] as const
export type Kind = typeof kinds[number] | 'team'
export type Point = { x: number; y: number }
export type Size = { width: number; height: number }
export type Box = Point & Size
export type View = Point & { zoom: number }
export type Tool = 'select' | 'pan' | 'pen' | 'link' | 'group'
export type Card = Box & {
  id: string
  kind: Kind
  branchOf?: string
  collapsed?: boolean
  title: string
  name?: string
  url?: string
  managed?: boolean
  instance?: string // in-memory guest only; never restored
  path?: string
  threadId?: string
  managerId?: string
  workerId?: string
  draft?: string
  z: number
}
export type Stroke = Partial<InkStyle> & { id: string; points: Point[]; anchor?: string; page?: string; evidence?: string }
export type LinkMode = 'once' | 'follow' | 'operate'
export type Reference = {
  id: string; from: string; to: string; quote: string; mode: LinkMode
  targetThread?: string; sourceThread?: string; observed?: number; version?: string
  selection?: string; lines?: [number, number]; columns?: [number, number]; sourcePath?: string; edited?: boolean
  generation?: number; sourceUrl?: string; message?: string; inkIds?: string[]
  process?: string; instance?: string; capture?: string; detached?: boolean; paused?: boolean
  fields?: { selection: boolean; ink: boolean; controls: boolean }
}
export const groupColors = ['#5580dc', '#18967e', '#9569dd', '#ce8031', '#cf6279', '#64748b']
export type Group = { id: string; name: string; icon: string; color: string; members: string[]; collapsed: boolean }
export type Board = {
  groups?: Group[]
  root: string
  name: string
  view: View
  cards: Card[]
  strokes: Stroke[]
  links: Reference[]
  inkHistory?: InkHistory // Session-only. Never persist erased strokes or removed references.
}
export type Change = (apply: (previous: Board) => Board) => void
export const defaultView: View = { x: 0, y: 0, zoom: 1 }
export const minSize: Size = { width: 340, height: 225 }
export const clamp = (value: number, low: number, high: number) => Math.max(low, Math.min(high, value))
export const rootKey = (root: string): string => workspaceRootScopeKey(root)
export const leaf = (path: string): string => rootKey(path).split('/').pop() || path
export const newBoard = (root: string): Board => ({ root, name: '', view: defaultView, cards: [], strokes: [], links: [] })
export function worldPoint(view: View, pixel: Point): Point {
  return { x: (pixel.x - view.x) / view.zoom, y: (pixel.y - view.y) / view.zoom }
}
export function zoomAround(view: View, pixel: Point, level: number, minimum = 0.05): View {
  const zoom = clamp(level, minimum, 2.5)
  const target = worldPoint(view, pixel)
  return { x: pixel.x - target.x * zoom, y: pixel.y - target.y * zoom, zoom }
}

export function centerOn(box: Box, area: Size, zoom = 1, minZoom = 0.05): View {
  const fit = Math.min(Math.max(1, area.width - 56) / box.width, Math.max(1, area.height - 56) / box.height)
  const scale = Math.max(minZoom, Math.min(zoom, fit))
  return {
    zoom: scale,
    x: area.width / 2 - (box.x + box.width / 2) * scale,
    y: area.height / 2 - (box.y + box.height / 2) * scale
  }
}

// Ink attached to a window follows its position, never a different page or file.
export function strokeOrigin(stroke: Stroke, cards: readonly (Box & Partial<Card>)[]): Point | undefined {
  if (!stroke.anchor) return { x: 0, y: 0 }
  const card = cards.find(item => item.id === stroke.anchor)
  return card && (card.url || card.path) === stroke.page ? card : undefined
}
export function visibleBox(card: Card): Card {
  return card.collapsed ? { ...card, height: 42 } : card
}
export function bounds(cards: (Box & Partial<Card>)[], strokes: Stroke[] = []): Box | null {
  let x = Infinity, y = Infinity, right = -Infinity, bottom = -Infinity
  function extend(px: number, py: number): void {
    x = Math.min(x, px); y = Math.min(y, py)
    right = Math.max(right, px); bottom = Math.max(bottom, py)
  }
  for (const card of cards) {
    extend(card.x, card.y); extend(card.x + card.width, card.y + card.height)
  }
  for (const stroke of strokes) {
    const origin = strokeOrigin(stroke, cards)
    if (origin) for (const p of stroke.points) extend(p.x + origin.x, p.y + origin.y)
  }
  return Number.isFinite(x) ? { x, y, width: Math.max(1, right - x), height: Math.max(1, bottom - y) } : null
}
// A folded group is a projection, not a change to its members or their live bindings.
export function groupFrames(board: Board) {
  const cards = new Map(board.cards.map(c => [c.id, c]))
  return (board.groups ?? []).flatMap(group => {
    const members = group.members.map(id => cards.get(id)).filter((c): c is Card => !!c)
    if (!members.length) return []
    const content = bounds(members.map(visibleBox))!
    const x = content.x - 14, y = content.y - 58
    const expanded = { x, y, width: content.width + 28, height: content.height + 72 }
    const compact = { x, y, width: 372, height: 62 + Math.min(10, members.length) * 38 }
    return [{ group, members, expanded, compact, box: group.collapsed ? compact : expanded }]
  })
}
export function visibleCards(board: Board): Card[] {
  const folded = groupFrames(board).filter(f => f.group.collapsed)
  const hidden = new Set(folded.flatMap(f => f.group.members))
  return [...board.cards.filter(c => !hidden.has(c.id)).map(visibleBox),
    ...folded.map(({ group, members, box }) => ({ ...members[0], ...box, collapsed: false, name: group.name }))]
}
export function overview(board: Board, area: Size): View {
  const frames = groupFrames(board)
  const hidden = new Set(frames.flatMap(f => f.group.collapsed ? f.group.members : []))
  const box = bounds([...board.cards.filter(c => !hidden.has(c.id)).map(visibleBox), ...frames.map(f => f.box)],
    board.strokes.filter(s => !s.anchor || (!hidden.has(s.anchor) && !board.cards.some(c => c.id === s.anchor && c.collapsed))))
  return box ? centerOn(box, area) : defaultView
}
export function topZ(cards: Card[]): number {
  return cards.reduce((max, item) => Math.max(max, item.z), 0)
}

export const gap = 24
// A preview and its console form one column beside a full-height session.
// Only new windows use these dimensions; loading and adding never resize siblings.
const preview = { width: 504, height: 414 }
const consoleSize = { width: preview.width, height: 246 }
const sizes: Record<Kind, Size> = {
  team: { width: 492, height: 684 }, browser: preview, terminal: consoleSize,
  agent: { width: 438, height: preview.height + gap + consoleSize.height }, file: { width: 496, height: 502 }
}
export function intersects(a: Box, b: Box): boolean {
  return a.x < b.x + b.width + gap && a.x + a.width + gap > b.x &&
    a.y < b.y + b.height + gap && a.y + a.height + gap > b.y
}

// The three starter windows can be opened in any order. A moved pair, a
// resized window, a duplicate or a file falls back to normal free placement.
const slots: Partial<Record<Kind, Point>> = {
  browser: { x: 0, y: 0 }, terminal: { x: 0, y: preview.height + gap }, agent: { x: preview.width + gap, y: 0 }
}
function initialSlot(cards: Card[], kind: Kind): Point | undefined {
  const slot = slots[kind]
  if (!slot || !cards.length || cards.length > 2 || cards.some(c => c.kind === kind)) return
  let origin: Point | undefined
  for (const card of cards) {
    const offset = slots[card.kind]
    if (!offset || card.width !== sizes[card.kind].width || card.height !== sizes[card.kind].height) return
    const x = card.x - offset.x, y = card.y - offset.y
    if (origin && (origin.x !== x || origin.y !== y)) return
    origin = { x, y }
  }
  if (origin) return { x: origin.x + slot.x, y: origin.y + slot.y }
}

// Prefer a compact, non-overlapping skyline. New cards never move existing ones.
export function addCard(board: Board, kind: Kind, id: string, area: Size): Board {
  const { width, height } = sizes[kind]
  const { cards } = board
  const start = worldPoint(board.view, { x: 32, y: 32 })
  const frames = groupFrames(board).map(f => ({ ...f.expanded, width: Math.max(f.expanded.width, f.compact.width), height: Math.max(f.expanded.height, f.compact.height) }))
  const obstacles = [...cards, ...frames]
  const slot = !frames.length && initialSlot(cards, kind)
  const candidates = [start]
  for (const c of obstacles) candidates.push({ x: c.x + c.width + gap, y: c.y }, { x: c.x, y: c.y + c.height + gap })
  const total = bounds(obstacles)
  if (total) candidates.push({ x: total.x + total.width + gap, y: total.y })
  let best = candidates[0], score = Infinity
  for (const p of slot ? [slot] : candidates) {
    const option = { ...p, width, height }
    if (obstacles.some(c => intersects(c, option))) continue
    const union = bounds([...cards, { ...option, id, z: 0, title: '', kind }])!
    const cost = Math.max(union.width / area.width, union.height / area.height) +
      Math.hypot(p.x - start.x, p.y - start.y) / 100000
    if (cost < score) { best = p; score = cost }
  }
  const card = { ...best, width, height, kind, id, title: '', z: topZ(cards) + 1 }
  const next = { ...board, cards: [...cards, card] }
  const fit = overview(next, area)
  return { ...next, view: fit.zoom >= 0.58 ? fit : centerOn(card, area) }
}

export function updateCard(board: Board, id: string, patch: Partial<Card>): Board {
  const card = board.cards.find(c => c.id === id)
  if (!card || (Object.keys(patch) as (keyof Card)[]).every(key => card[key] === patch[key])) return board
  const next = { ...card, ...patch }
  return {
    ...board, cards: board.cards.map(c => c === card ? next : c),
    links: next.threadId === card.threadId ? board.links : board.links.map(l =>
      l.to === id && l.targetThread && l.targetThread !== next.threadId ? { ...l, paused: true } : l)
  }
}
export function removeCard(board: Board, id: string): Board {
  return {
    ...board,
    cards: board.cards.filter(c => c.id !== id),
    groups: board.groups?.map(group => ({ ...group, members: group.members.filter(key => key !== id) })).filter(g => g.members.length),
    strokes: board.strokes.filter(s => s.anchor !== id),
    inkHistory: board.inkHistory && {
      undo: board.inkHistory.undo.filter(edit => edit.items[0].stroke.anchor !== id),
      redo: board.inkHistory.redo.filter(edit => edit.items[0].stroke.anchor !== id)
    },
    links: board.links.filter(l => l.to !== id).map(l => l.from === id ? detachReference(l) : l)
  }
}
// Snapshots are separate from the user's writing. Identity, not quote text,
// determines removal, even with two identical selections or a changed draft.
export function detachReference(link: Reference): Reference {
  return { id: link.id, from: link.from, to: link.to, quote: link.quote, mode: 'once',
    targetThread: link.targetThread, observed: link.observed, detached: true }
}
export function insertReference(board: Board, ref: Reference): Board {
  const target = board.cards.find(c => c.id === ref.to && c.kind === 'agent')
  if (!target || !ref.id || ref.from === ref.to || !ref.quote.trim() || ref.quote.length > 8000 ||
      ref.targetThread !== target.threadId || (ref.mode === 'operate' && !target.threadId) ||
      !(ref.detached ? board.links.some(l => l.id === ref.id && l.detached && ref.mode === 'once') :
        ref.from === inkId ? board.strokes.some(s => !s.anchor) : board.cards.some(c => c.id === ref.from)) ||
      board.links.some(l => l.id === ref.id && (l.from !== ref.from || l.to !== ref.to))) return board
  if (board.links.includes(ref)) return board
  const rest = board.links.filter(l => l.id !== ref.id)
  const others = rest.filter(l => l.to === ref.to)
  if (others.length >= 8 || (ref.mode === 'operate' && others.some(l => l.mode === 'operate'))) return board
  return { ...board, links: [...rest, ref] }
}
export function removeReference(board: Board, ref: Reference): Board {
  return { ...board, links: board.links.filter(l => l.id !== ref.id) }
}
export function consumeReferences(board: Board, sent: Reference[], refreshed: Reference[] = sent): Board {
  return { ...board, links: board.links.flatMap(l => {
    const index = sent.indexOf(l)
    if (index < 0) return [l]
    return l.mode === 'follow' ? [refreshed[index] ?? l] : []
  }) }
}
