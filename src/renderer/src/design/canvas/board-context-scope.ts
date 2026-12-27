import type { DesignArtifact } from '../design-types'
import { boardReferenceScope, hiddenBoardVersion, otherBoardPage } from './board-review'
import { embeddedArtifactOf, shapeGeometry, type CanvasDocument } from './canvas-types'
import type { CanvasPlacementFrame } from './canvas-snapshot'

/** Project the shape tree before computing graph, motion, bindings and placement.
 * Filtering only review rows leaves file names and child content in the prompt.
 * Keep anonymous occupied rectangles so new screens don't cover archived work. */
export function scopedCanvasContext(
  doc: CanvasDocument,
  artifacts: DesignArtifact[] | undefined,
  selected?: ReadonlySet<string>,
  excluded?: ReadonlySet<string>
) {
  const allowed = boardReferenceScope(doc, excluded)
  const byId = new Map(artifacts?.map(a => [a.id, a]))
  const omitted = new Set<string>()
  const blocked = new Set<string>()
  const included = new Set<string>()
  const occupied: CanvasPlacementFrame[] = []
  const root = doc.objects[doc.rootId]
  for (const id of root?.children ?? []) {
    const shape = doc.objects[id]
    if (!shape) continue
    const ref = embeddedArtifactOf(shape)
    const artifact = ref && byId.get(ref.id)
    // Running previews are not design references; keep their normal local context.
    const visible = shape.visible && !otherBoardPage(doc, shape)
    if (!excluded?.has(id) && (selected?.has(id) || (visible && (shape.runningApp || allowed(shape, artifact ?? undefined))))) {
      if (ref) included.add(ref.id)
      continue
    }
    if (ref) blocked.add(ref.id)
    if (visible && shape.type === 'frame') {
      const rect = shapeGeometry(shape).selrect
      occupied.push({ id: `occupied-${occupied.length}`, name: 'Occupied', x: rect.x, y: rect.y, w: rect.width, h: rect.height })
    }
    const pending = [id]
    while (pending.length) {
      const child = pending.pop()!
      if (omitted.has(child) || child === doc.rootId) continue
      omitted.add(child)
      for (const nested of doc.objects[child]?.children ?? []) pending.push(nested)
    }
  }
  const scopedArtifacts = artifacts?.filter(artifact => included.has(artifact.id) ||
    (!excluded?.has(`${artifact.kind}-artifact:${artifact.id}`) && !blocked.has(artifact.id) && artifact.direction?.status !== 'archived' &&
      !hiddenBoardVersion(artifact, artifact.versions.find(v => v.relativePath === artifact.relativePath))))
  if (!omitted.size) return { document: doc, artifacts: scopedArtifacts, occupied }
  const objects = { ...doc.objects, [doc.rootId]: { ...root, children: root.children.filter(id => !omitted.has(id)) } }
  for (const id of omitted) delete objects[id]
  const document: CanvasDocument = {
    ...doc, objects,
    codeBindings: doc.codeBindings?.filter(binding => !omitted.has(binding.designObjectId)),
    operationJournal: doc.operationJournal?.filter(entry => !entry.affectedIds.some(id => omitted.has(id))),
    motion: doc.motion && {
      ...doc.motion,
      timelines: Object.fromEntries(Object.entries(doc.motion.timelines)
        .filter(([, timeline]) => !omitted.has(timeline.frameId))
        .map(([id, timeline]) => [id, { ...timeline, tracks: timeline.tracks.filter(track => !omitted.has(track.targetShapeId)) }]))
    }
  }
  return { document, artifacts: scopedArtifacts, occupied }
}
