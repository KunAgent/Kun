import { normalizeDevPreviewUrlInput } from '@shared/dev-preview-url'
import { inkStyle } from './canvas-ink'
import { groupColors, type Group, clamp, inkId, kinds, minSize, newBoard, rootKey, type Board, type Card, type Point, type Reference, type Stroke } from './canvas-model'

const indexKey = 'kun.infinite-canvas.v1'
export type Summary = { root: string; name: string; count: number }
export type Catalog = { current: string; folders: Summary[] }
export const summarize = (board: Board): Summary => ({ root: board.root, name: board.name, count: board.cards.length })
const text = (value: unknown) => typeof value === 'string' ? value : ''
const coordinate = (value: number, fallback = 0) => Number.isFinite(value) ? clamp(value, -1e7, 1e7) : fallback
const point = (p: Point) => ({ x: coordinate(p?.x), y: coordinate(p?.y) })
const absolute = (path: string) => /^(?:[a-z]:[\\/]|[\\/]|~\/)/i.test(path) && !path.includes('\0')
const boardKey = (root: string, space?: string) => space
  ? `${indexKey}.space:${JSON.stringify([rootKey(root), space])}` : `${indexKey}:${rootKey(root)}`
export function safeFile(path: string): boolean {
  return Boolean(path) && !absolute(path) && !path.includes('\0') && !path.split(/[\\/]/).some(s => s === '..' || !s || s === '.')
}
export function mergeFolders(folders: Summary[], roots: string[]): Summary[] {
  const next = new Map<string, Summary>()
  for (const item of folders) {
    const root = text(item?.root)
    if (absolute(root)) next.set(rootKey(root), { root, name: text(item.name), count: Math.max(0, coordinate(item.count)) })
  }
  for (const root of roots) {
    if (absolute(root) && !next.has(rootKey(root))) next.set(rootKey(root), { root, name: '', count: 0 })
  }
  return [...next.values()]
}
export function loadCatalog(roots: string[]): Catalog {
  let stored: Catalog | null = null
  try { stored = JSON.parse(localStorage.getItem(indexKey) || 'null') } catch { /* storage is optional */ }
  const folders = mergeFolders(Array.isArray(stored?.folders) ? stored.folders : [], roots)
  const current = folders.find(f => f.root === stored?.current)?.root ?? folders[0]?.root ?? ''
  return { current, folders }
}
export function loadBoard(root: string, space?: string): Board {
  const empty = newBoard(root)
  try {
    const raw: Board = JSON.parse(localStorage.getItem(boardKey(root, space)) || 'null')
    if (!raw || rootKey(raw.root) !== rootKey(root) || !Array.isArray(raw.cards)) return empty
    const ids = new Set<string>()
    const unsupported = new Set<string>()
    const cards: Card[] = []
    for (const item of raw.cards) {
      const id = text(item?.id)
      if (!id || id === inkId || ids.has(id)) continue
      if (item.kind === 'team') {
        if (!text(item.managerId).trim() || (item.workerId != null && !text(item.workerId).trim())) continue
      } else if (!kinds.includes(item.kind)) {
        unsupported.add(id)
        continue
      }
      ids.add(id)
      const url = text(item.url)
      cards.push({
        id, kind: item.kind, ...point(item), z: coordinate(item.z, cards.length + 1),
        title: text(item.title).slice(0, 200), name: text(item.name).slice(0, 100),
        width: clamp(coordinate(item.width, 480), minSize.width, 4000),
        height: clamp(coordinate(item.height, 320), minSize.height, 4000),
        ...(item.kind === 'browser' && item.managed === true ? { managed: true } : {}),
        ...(item.kind === 'browser' && !item.managed && url ? { url: normalizeDevPreviewUrlInput(url) || undefined } : {}),
        ...(item.kind === 'file' && safeFile(text(item.path)) ? { path: text(item.path) } : {}),
        ...(item.kind === 'team' ? { managerId: item.managerId, workerId: text(item.workerId) || undefined } : {}),
        ...(item.kind === 'agent' && text(item.branchOf) && item.branchOf !== id ? { branchOf: text(item.branchOf), ...(item.collapsed === true ? { collapsed: true } : {}) } : {}),
        ...(item.kind === 'agent' ? { threadId: text(item.threadId) || undefined, draft: text(item.draft) } : {})
      })
    }
    // Keep sessions and drafts from retired windows as standalone cards.
    if (unsupported.size) for (const card of cards) {
      if (!card.branchOf || !unsupported.has(card.branchOf) || ids.has(card.branchOf)) continue
      delete card.branchOf
      delete card.collapsed
    }
    const groups: Group[] = []
    const assigned = new Set<string>()
    if (Array.isArray(raw.groups)) for (const group of raw.groups) {
      const id = text(group?.id), name = text(group?.name).trim().slice(0, 80)
      if (!id || !name || !Array.isArray(group.members) || groups.some(g => g.id === id)) continue
      const members = group.members.filter(key => {
        if (!ids.has(key) || assigned.has(key)) return false
        assigned.add(key)
        return true
      })
      if (members.length) groups.push({ id, name, members, collapsed: group.collapsed === true,
        icon: Array.from(text(group.icon).trim()).slice(0, 6).join('') || '✦',
        color: groupColors.includes(group.color) ? group.color : groupColors[0] })
    }
    const managed = new Set(cards.filter(c => c.managed).map(c => c.id))
    const strokes: Stroke[] = []
    const strokeIds = new Set<string>()
    if (Array.isArray(raw.strokes)) for (const s of raw.strokes) {
      if (!text(s?.id) || strokeIds.has(s.id) || !Array.isArray(s.points) || !s.points.length || (s.anchor && !ids.has(s.anchor))) continue
      strokeIds.add(s.id)
      strokes.push({ id: s.id, points: s.points.map(point), ...inkStyle(s),
        anchor: text(s.anchor) || undefined, page: s.anchor && managed.has(s.anchor) ? undefined : text(s.page) || undefined })
    }
    // v1 embedded quotes are already in the user's draft. Never reconstruct
    // an attachment by matching text, or restore a grant or a captured packet.
    const links: Reference[] = []
    if (Array.isArray(raw.links)) for (const l of raw.links) {
      if (!text(l?.id) || cards.some(c => c.kind === 'team' && c.id === l.from) || links.some(x => x.id === l.id) || l.from === l.to ||
          !cards.some(c => c.id === l.to && c.kind === 'agent') ||
          !(ids.has(l.from) || (l.from === inkId && strokes.some(s => !s.anchor))) ||
          links.filter(x => x.to === l.to).length >= 8) continue
      links.push({ id: l.id, from: l.from, to: l.to, mode: l.mode === 'follow' ? 'follow' : 'once',
        targetThread: text(l.targetThread) || undefined, paused: true, quote: '' })
    }
    return { root, ...(groups.length ? { groups } : {}), name: text(raw.name).slice(0, 100), cards, strokes, links,
      view: { ...point(raw.view), zoom: clamp(coordinate(raw.view?.zoom, 1), 0.05, 2.5) } }
  } catch { return empty }
}

// Store documents independently. Saving one directory must never rewrite the
// windows/drafts of another (including boards not mounted in this window).
export function saveBoard(board: Board, space?: string): void {
  if (!board.root) return
  const { inkHistory: _history, cards, links, strokes, ...layout } = board
  const managed = new Set(cards.filter(c => c.managed).map(c => c.id))
  const document = { ...layout,
    cards: cards.map(({ instance: _instance, ...card }) => card.managed ? { ...card, url: undefined, title: '' } : card),
    // Managed marks can be viewed on the empty restored card, never on a
    // different page. Do not leak the temporary URL through a stroke anchor.
    strokes: strokes.map(({ evidence: _version, ...stroke }) =>
      stroke.anchor && managed.has(stroke.anchor) ? { ...stroke, page: undefined } : stroke),
    links: links.filter(l => !l.detached).map(({ id, from, to, mode, targetThread }) =>
      ({ id, from, to, mode: mode === 'follow' ? mode : 'once', targetThread }))
  }
  localStorage.setItem(boardKey(board.root, space), JSON.stringify(document))
}
export function saveCatalog(catalog: Catalog): void {
  localStorage.setItem(indexKey, JSON.stringify(catalog))
}
