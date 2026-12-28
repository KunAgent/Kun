import { boardFileAvailable } from '../../../../design/canvas/board-files'
import { boardReviewPatch, resolveBoardReview } from '../../../../design/canvas/board-review'
import { placeRectNearAnchorAvoiding } from '../../../../design/canvas/canvas-placement'
import { useCanvasSelectionStore } from '../../../../design/canvas/canvas-selection-store'
import { useCanvasShapeStore } from '../../../../design/canvas/canvas-shape-store'
import { createHtmlFrameShape, embeddedArtifactOf, isSvgFrame, shapeGeometry, type CanvasShape } from '../../../../design/canvas/canvas-types'
import { useCanvasUndoStore } from '../../../../design/canvas/canvas-undo-store'
import { designArtifactVersionLabel, type DesignDirectionStatus } from '../../../../design/design-types'
import { useDesignWorkspaceStore } from '../../../../design/design-workspace-store'
import type { Board } from './board-navigation'

export type Slot = { id: string; versionId?: string }
export const slot = (board: Board): Slot => ({ id: board.shape.id, versionId: board.version?.id })
export function sameRevision(a: Board, b: Board): boolean {
  return a.artifact && b.artifact && a.version && b.version
    ? a.artifact.id === b.artifact.id && a.version.id === b.version.id
    : a.shape.id === b.shape.id
}

// A projection's preview pin is not the binding it was projected from.
type Revision = Board & { sourcePin?: string }

/** The timeline is a projection. Browsing even an unmounted revision must not
 * switch the document's current file, revive deleted frames or mutate selection. */
export function revisions(board: Revision, all: Board[]): Revision[] {
  const { artifact, shape } = board
  const ref = embeddedArtifactOf(shape)
  if (!artifact || !ref || artifact.kind !== ref.kind) return []
  const mounted = new Map(all.filter(b => b.artifact?.id === artifact.id && b.version).map(b => [b.version!.id, b]))
  return artifact.versions.map((version, i) => {
    const existing = mounted.get(version.id)
    if (existing) return existing
    const source = { ...shape, embeddedArtifact: { ...ref, versionId: version.id }, reviewStatus: undefined,
      reviewVersions: ref.kind === 'svg' ? shape.reviewVersions : undefined }
    const missing = board.unavailablePaths?.has(version.relativePath)
    const tag = designArtifactVersionLabel(version, artifact.versions.length - i)
    return {
      shape: source, artifact, version, path: version.relativePath, projected: true,
      missing, unavailablePaths: board.unavailablePaths,
      sourcePin: board.projected ? board.sourcePin : ref.versionId,
      status: missing ? 'active' : resolveBoardReview(source, artifact).status, title: `${artifact.title} · ${tag}`
    }
  })
}

export function resolveSlot(ref: Slot, boards: Board[], all: Board[]): Board | undefined {
  const base = boards.find(b => b.shape.id === ref.id)
  if (!base || !ref.versionId || ref.versionId === base.version?.id) return base
  return revisions(base, all).find(b => b.version?.id === ref.versionId)
}

function beside(shape: CanvasShape) {
  const { document: doc } = useCanvasShapeStore.getState()
  const occupied = doc.objects[doc.rootId].children.map(id => doc.objects[id]).filter(s => s?.visible).map(s => shapeGeometry(s).selrect)
  return placeRectNearAnchorAvoiding(shape, shapeGeometry(shape).selrect, occupied)
}

// Keep the read and the subsequent synchronous mutation together. A workspace,
// document or frame switch during IPC makes the original action stale.
async function readable(board: Board): Promise<boolean> {
  if (board.missing) return false
  if (!board.artifact) return !embeddedArtifactOf(board.shape)
  const { workspaceRoot, activeDocumentId } = useDesignWorkspaceStore.getState()
  const { document, documentKey } = useCanvasShapeStore.getState()
  if (!board.path || !await boardFileAvailable(workspaceRoot, board.path)) return false
  const live = useDesignWorkspaceStore.getState()
  const canvas = useCanvasShapeStore.getState()
  return live.workspaceRoot === workspaceRoot && live.activeDocumentId === activeDocumentId &&
    canvas.documentKey === documentKey && canvas.document === document &&
    live.artifacts.some(item => item.id === board.artifact?.id && item.kind === board.artifact.kind &&
      item.createdAt === board.artifact.createdAt && (board.version
        ? item.versions.some(v => v.id === board.version?.id && v.relativePath === board.path)
        : item.relativePath === board.path))
}

/** Return the actual canvas frame, never the frame used to size a projection.
 * A hidden/collapsed or other-page frame must not be duplicated or unhidden. */
export async function materialize(board: Revision, restore = false, decision?: DesignDirectionStatus): Promise<Board | undefined> {
  if (!await readable(board)) return
  const target = mountRevision(board, restore)
  if (!target || (decision && !applyDecision(target, decision))) return
  return target
}

function mountRevision(board: Revision, restore: boolean): Board | undefined {
  const { artifact, version } = board
  const store = useCanvasShapeStore.getState()
  const shape = store.document.objects[board.shape.id]
  if (!shape?.visible || board.missing) return
  if (!artifact || !version) return board.projected ? undefined : board
  const state = useDesignWorkspaceStore.getState()
  const live = state.artifacts.find(a => a.id === artifact.id && a.kind === artifact.kind)
  if (!live || version.relativePath !== board.path ||
    live.versions.find(v => v.id === version.id)?.relativePath !== board.path) return
  if ((board.projected || restore) && shape.locked) return
  const binding = embeddedArtifactOf(shape)
  if (binding?.id !== live.id || binding.kind !== live.kind ||
      (board.projected ? board.sourcePin !== binding.versionId : resolveBoardReview(shape, live).version?.id !== version.id)) return
  if (live.kind === 'svg') {
    const canvas = store.document
    const ref = embeddedArtifactOf(shape)
    const current = resolveBoardReview(shape, live)
    if (!isSvgFrame(shape) || ref?.id !== live.id || current.missing ||
      !canvas.objects[canvas.rootId]?.children.includes(shape.id) ||
      (canvas.activePageId && shape.pageId && shape.pageId !== canvas.activePageId) ||
      canvas.sections?.some(s => s.collapsed && s.memberIds.includes(shape.id))) return
    if (!board.projected && current.version?.id !== version.id) return
    if (!board.projected && !restore) return { ...board, shape, artifact: live, ...current }

    // Check both bindings before writing: selectArtifactVersion acts on the
    // active document, and the unpinned frame will resolve by path, not id.
    const doc = state.documents.find(d => d.id === state.activeDocumentId)
    const pin = board.projected ? board.sourcePin : embeddedArtifactOf(board.shape)?.versionId
    if (ref.versionId !== pin || artifact.relativePath !== live.relativePath ||
      doc?.artifacts.find(a => a.id === live.id) !== live ||
      live.versions.find(v => v.relativePath === board.path)?.id !== version.id) return

    // Bind a pre-versioning decision to the old file before switching away.
    const legacy = shape.reviewStatus && !shape.reviewVersions?.length
      ? boardReviewPatch(shape, live, shape.reviewStatus) : undefined
    if (live.relativePath !== board.path) state.selectArtifactVersion(live.id, version.id)
    const selected = useDesignWorkspaceStore.getState().artifacts.find(a => a.id === live.id)
    if (!selected || selected.relativePath !== board.path) return
    // An explicit switch rejoins the current file, including future AI versions.
    if (ref.versionId || legacy) {
      store.updateShape(shape.id, { ...legacy, embeddedArtifact: { kind: 'svg', id: live.id } })
    }
    const target = useCanvasShapeStore.getState().document.objects[shape.id]
    return { ...board, shape: target, artifact: selected, projected: false, ...resolveBoardReview(target, selected) }
  }
  let target = shape
  if (board.projected && artifact.kind === 'html') {
    if (Object.values(store.document.objects).some(s => {
      const ref = embeddedArtifactOf(s)
      return ref?.id === artifact.id && ref.versionId === version.id
    })) return
    const rect = beside(shape)
    target = { ...createHtmlFrameShape(board.title, rect.x, rect.y, artifact.id, shape.devicePreset, version.id),
      ...rect, pageId: shape.pageId }
    store.addShape(target)
    target = useCanvasShapeStore.getState().document.objects[target.id]
    if (!target) return
    const hidden = live.node?.boardHiddenVersionIds
    if (hidden?.includes(version.id)) state.updateArtifactNode(artifact.id, { boardHiddenVersionIds: hidden.filter(id => id !== version.id) })
  }
  if (restore && version.relativePath !== live.relativePath) state.selectArtifactVersion(artifact.id, version.id)
  return { ...board, shape: target, projected: false }
}

export async function setDecision(board: Board, status: DesignDirectionStatus): Promise<boolean> {
  return await readable(board) && applyDecision(board, status)
}

function applyDecision(board: Board, status: DesignDirectionStatus): boolean {
  const store = useCanvasShapeStore.getState()
  const shape = store.document.objects[board.shape.id]
  if (!shape?.visible || shape.locked || board.missing || board.projected) return false
  const ref = embeddedArtifactOf(shape)
  const artifact = ref ? useDesignWorkspaceStore.getState().artifacts.find(a => a.id === ref.id) : undefined
  const resolved = resolveBoardReview(shape, artifact)
  if (resolved.missing || resolved.version?.id !== board.version?.id) return false
  if (board.artifact && (ref?.id !== board.artifact.id ||
    (resolved.version?.relativePath ?? artifact?.relativePath) !== board.path)) return false
  store.updateShape(shape.id, boardReviewPatch(shape, artifact, status))
  return true
}

export async function duplicateBoard(board: Board): Promise<void> {
  const { shape, artifact, version } = board
  if (shape.locked || !await readable(board)) return
  const { x, y } = beside(shape)
  if (artifact) {
    await useDesignWorkspaceStore.getState().duplicateArtifact(artifact.id, {
      versionId: version?.id, position: { x, y }, keepBoard: true
    })
    return
  }
  useCanvasUndoStore.getState().withGroup('duplicate-board', () => {
    const id = useCanvasShapeStore.getState().duplicateShape(shape.id, { offset: { x: x - shape.x, y: y - shape.y } })
    if (id) useCanvasSelectionStore.getState().select([id])
  })
}
