import { embeddedArtifactOf, isRunningAppFrame, type CanvasDocument, type CanvasShape, type Rect, type ViewBox } from '../../../../design/canvas/canvas-types'
import { getSelectionBounds } from '../../../../design/canvas/canvas-hit-test'
import { getCanvasDocumentContentBounds } from '../../../../design/canvas/canvas-placement'
import { useCanvasViewportStore } from '../../../../design/canvas/canvas-viewport-store'
import { hiddenBoardVersion, otherBoardPage, resolveBoardReview, type BoardReviewStatus } from '../../../../design/canvas/board-review'
import { designArtifactVersionLabel, type DesignArtifact, type DesignArtifactVersion } from '../../../../design/design-types'

export type Board = {
  shape: CanvasShape
  title: string
  path?: string
  artifact?: DesignArtifact
  version?: DesignArtifactVersion
  missing?: boolean
  unavailablePaths?: ReadonlySet<string>
  projected?: boolean
  status: BoardReviewStatus
}
export type BoardGroup = { id: string; title: string; boards: Board[] }
export const decisions = ['accepted', 'active', 'archived'] as const
export const reviewStatuses = ['direction', ...decisions] as const
export const decisionKeys = {
  direction: 'canvasNavAcceptedDirection',
  active: 'canvasNavPending', accepted: 'canvasNavAccepted', archived: 'canvasNavArchived'
} as const

/** Root paint order is stable even while a board is being dragged. Pages and
 * collapsed sections already use visibility; never change either to navigate. */
export function boardGroups(doc: CanvasDocument, artifacts: readonly DesignArtifact[]): BoardGroup[] {
  const byId = new Map(artifacts.map(a => [a.id, a]))
  const sections = new Map<string, NonNullable<CanvasDocument['sections']>[number]>()
  for (const section of doc.sections ?? []) {
    for (const id of section.memberIds) sections.set(id, section)
  }
  const all: BoardGroup = { id: 'all', title: '', boards: [] }
  const groups = new Map<string, BoardGroup>()
  for (const id of doc.objects[doc.rootId]?.children ?? []) {
    const shape = doc.objects[id]
    const section = sections.get(id)
    if (!shape?.visible || otherBoardPage(doc, shape) ||
      section?.collapsed || isRunningAppFrame(shape) ||
      (shape.type !== 'frame' && !(shape.type === 'image' && shape.imageUrl)) ||
      !(shape.width > 0 && shape.height > 0)) continue
    const ref = embeddedArtifactOf(shape)
    const artifact = ref ? byId.get(ref.id) : undefined
    const { version, missing, status } = resolveBoardReview(shape, artifact)
    if (hiddenBoardVersion(artifact, version)) continue
    const name = shape.name.trim() || artifact?.title || id
    const tag = version && artifact && designArtifactVersionLabel(version, artifact.versions.length - artifact.versions.indexOf(version))
    const board: Board = {
      shape, artifact, version, missing, status, title: tag && !name.endsWith(tag) ? `${name} · ${tag}` : name,
      path: missing ? undefined : version?.relativePath ?? artifact?.relativePath
    }
    const label = artifact?.boardSection?.trim()
    const direction = artifact?.direction
    const key = section ? `section:${section.id}` : label ? `row:${label}`
      : direction ? `direction:${direction.id}` : 'loose'
    const title = section?.title ?? (label || direction?.name || '')
    if (!groups.has(key)) groups.set(key, { id: key, title, boards: [] })
    groups.get(key)!.boards.push(board)
    all.boards.push(board)
  }
  if (!all.boards.length) return []
  if (groups.size === 1 && groups.has('loose')) return [all]
  return [all, ...groups.values()]
}

export function adjacentBoard(index: number, delta: number, count: number, pinned = -1): number {
  if (pinned < 0) return index < 0 ? (delta > 0 ? 0 : count - 1) : index + delta
  const next = (index + delta + count) % count
  return next === pinned ? (next + delta + count) % count : next
}

export function boardViewBox(bounds: Rect, width: number, height: number, wideTools: boolean, stacked: boolean): ViewBox {
  const left = wideTools ? 120 : 84
  const top = Math.min(height * 0.38, stacked ? 126 : 94)
  const bottom = Math.min(height * 0.37, 132)
  const zoom = Math.min(2, Math.max(0.02, Math.min((width - left - 20) / bounds.width,
    (height - top - bottom) / bounds.height)))
  return {
    x: bounds.x + bounds.width / 2 - (width + left - 20) / (2 * zoom),
    y: bounds.y + bounds.height / 2 - (height + top - bottom) / (2 * zoom),
    width: width / zoom,
    height: height / zoom
  }
}

/** Stop on the first external pan, zoom or resize, not just the next rail click. */
export function flyToBoards(doc: CanvasDocument, boards: Board[] | null, wideTools: boolean, stacked: boolean): () => void {
  const bounds = boards ? getSelectionBounds(doc.objects, new Set(boards.map(b => b.shape.id)))
    : getCanvasDocumentContentBounds(doc)
  const { vbox: start, containerWidth, containerHeight, setVbox } = useCanvasViewportStore.getState()
  if (!bounds) return () => {}
  const end = boardViewBox(bounds, containerWidth, containerHeight, wideTools, stacked)
  if (window.matchMedia?.('(prefers-reduced-motion: reduce)').matches || !window.requestAnimationFrame) {
    setVbox(end)
    return () => {}
  }
  const since = performance.now()
  let last = start
  let frame = requestAnimationFrame(tick)
  function tick(now: number): void {
    if (useCanvasViewportStore.getState().vbox !== last) return
    const t = Math.min(1, Math.max(0, (now - since) / 320))
    const interpolate = (key: keyof ViewBox): number => end[key] + (start[key] - end[key]) * (1 - t) ** 4
    last = { x: interpolate('x'), y: interpolate('y'), width: interpolate('width'), height: interpolate('height') }
    setVbox(last)
    if (t < 1) frame = requestAnimationFrame(tick)
  }
  return () => cancelAnimationFrame(frame)
}
