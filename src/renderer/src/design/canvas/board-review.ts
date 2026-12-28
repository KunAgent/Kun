import { designArtifactVersionLabel, type DesignArtifact, type DesignArtifactVersion, type DesignDirectionStatus } from '../design-types'
import { embeddedArtifactOf, type CanvasDocument, type CanvasShape } from './canvas-types'

// Inherited acceptance is a display state, never a persisted version decision.
export type BoardReviewStatus = DesignDirectionStatus | 'direction'

export function resolveBoardReview(shape: CanvasShape, artifact?: DesignArtifact): {
  status: BoardReviewStatus
  decision?: DesignDirectionStatus
  version?: DesignArtifactVersion
  missing: boolean
} {
  const ref = embeddedArtifactOf(shape)
  const source = ref && artifact?.id === ref.id && artifact.kind === ref.kind ? artifact : undefined
  const version = source?.versions.find(v => ref?.versionId ? v.id === ref.versionId : v.relativePath === source.relativePath)
  // design-board gives versionless legacy HTML a synthetic frame id. It is not
  // an alias for the latest snapshot once real versions exist.
  const legacy = source?.kind === 'html' && !source.versions.length && ref?.versionId === `${source.id}-current`
  const missing = !!ref && (!source || (!!ref.versionId && !version && !legacy))
  const id = ref?.versionId ?? version?.id ?? source?.relativePath
  // Once the frame tracks versions, reviewStatus is only a compatibility
  // mirror of the last edit. An unseen revision starts undecided.
  const decision = missing ? undefined : shape.reviewVersions?.length
    ? shape.reviewVersions.find(entry => entry.id === id)?.status
    : shape.reviewStatus
  const inherited = missing || version?.baseVersionId || shape.reviewVersions?.length ? undefined : source?.direction?.status
  const status = decision ?? (inherited === 'accepted' ? 'direction' : inherited ?? 'active')
  return { status, decision, version, missing }
}

export function otherBoardPage(doc: CanvasDocument, shape: CanvasShape): string | undefined {
  if (!doc.activePageId || !shape.pageId || shape.pageId === doc.activePageId) return
  return doc.pages?.find(page => page.id === shape.pageId)?.name.trim() || shape.pageId
}

export function hiddenBoardVersion(artifact?: DesignArtifact, version?: DesignArtifactVersion): boolean {
  return !!((artifact?.node?.boardHidden && (!version || version.relativePath === artifact.relativePath)) ||
    (version && artifact?.node?.boardHiddenVersionIds?.includes(version.id)))
}

/** Implicit context only. A picked target is handled separately and labelled
 * with its page. Collapse tracks which members it hid, unlike manual hiding. */
export function boardReferenceScope(doc: CanvasDocument, excluded?: ReadonlySet<string>) {
  const collapsed = new Set<string>()
  const hiddenByCollapse = new Set<string>()
  const hiddenByPage = new Set(doc.pageHidden)
  for (const section of doc.sections ?? []) {
    if (!section.collapsed) continue
    for (const id of section.memberIds) collapsed.add(id)
    for (const id of section.hiddenByCollapse ?? []) hiddenByCollapse.add(id)
  }
  return (shape: CanvasShape, artifact?: DesignArtifact, review = resolveBoardReview(shape, artifact)): boolean => {
    // A single SVG frame can carry several independent accepted revisions.
    if (excluded?.has(reviewReferenceId(shape.id, review.version?.id ?? embeddedArtifactOf(shape)?.versionId))) return false
    if (shape.runningApp || otherBoardPage(doc, shape) || hiddenByPage.has(shape.id) ||
        (!shape.visible && !hiddenByCollapse.has(shape.id)) || hiddenBoardVersion(artifact, review.version) ||
        review.status === 'archived' || artifact?.direction?.status === 'archived') return false
    return !collapsed.has(shape.id) || review.decision === 'accepted'
  }
}

/** Apply in one updateShape call so history restores both decision and binding. */
export function boardReviewPatch(
  shape: CanvasShape,
  artifact: DesignArtifact | undefined,
  status: DesignDirectionStatus
): Partial<CanvasShape> {
  const ref = embeddedArtifactOf(shape)
  const { version, missing } = resolveBoardReview(shape, artifact)
  if (!ref) return { reviewStatus: status }
  const id = ref.versionId ?? version?.id ?? (!missing ? artifact?.relativePath : undefined)
  if (!id) return {}
  return {
    reviewStatus: status,
    reviewVersions: [{ id, status }, ...(shape.reviewVersions ?? []).filter(entry => entry.id !== id)]
  }
}

export type BoardReviewReference = {
  shapeId: string
  name: string
  selected?: true
  historical?: true
  page?: string
  group?: string
  direction?: { id: string; name: string; status?: DesignDirectionStatus }
  artifactId?: string
  versionId?: string
  version?: string
  path?: string
  missing?: true
  /** Only individual decisions; a direction is not a decision on each revision. */
  reviewStatus?: DesignDirectionStatus
}

/** Review chips are references, never target ids. Historical SVG decisions can
 * share a frame with the current selection, so suppress the revision, not its frame. */
export function reviewReferenceId(shapeId: string, versionId?: string): string {
  return `board-reference:${JSON.stringify([shapeId, versionId])}`
}

/** Independent of the geometry cap: a distant accepted board can still inform a turn. */
export function snapshotBoardReviews(
  doc: CanvasDocument,
  artifacts: readonly DesignArtifact[],
  selectedIds?: ReadonlySet<string>,
  excludedIds?: ReadonlySet<string>
): BoardReviewReference[] {
  const byId = new Map(artifacts.map(a => [a.id, a]))
  const sections = new Map<string, string>()
  for (const section of doc.sections ?? []) {
    for (const id of section.memberIds) sections.set(id, section.title)
  }
  const allowed = boardReferenceScope(doc, excludedIds)
  const buckets: BoardReviewReference[][] = [[], [], []]
  for (const id of doc.objects[doc.rootId]?.children ?? []) {
    const shape = doc.objects[id]
    const selected = selectedIds?.has(id)
    if (!shape || excludedIds?.has(id) || shape.runningApp ||
        !(shape.type === 'frame' || (shape.type === 'image' && shape.imageUrl))) continue
    const ref = embeddedArtifactOf(shape)
    const artifact = ref ? byId.get(ref.id) : undefined
    const review = resolveBoardReview(shape, artifact)
    const { version, missing, decision } = review
    const direction = artifact?.direction
    const group = sections.get(id) || artifact?.boardSection || direction?.name
    const page = otherBoardPage(doc, shape)
    if (id.length > 160) continue
    function add(revision: typeof version, status?: DesignDirectionStatus, historical = false): void {
      const currentSelection = selected && !historical
      const candidate: typeof review = historical ? { version: revision, decision: status, status: status ?? 'active', missing } : review
      if (!currentSelection && !allowed(shape, artifact, candidate)) return
      const bucket = buckets[currentSelection ? 0 : status === 'accepted' ? 1 : 2]
      if (bucket.length >= 16) return
      const path = missing ? undefined : revision?.relativePath ?? artifact?.relativePath ?? shape.imageUrl
      const versionId = revision?.id ?? ref?.versionId
      bucket.push({
        shapeId: id, name: shape.name.slice(0, 96),
        ...(currentSelection ? { selected: true } : {}),
        ...(page ? { page: page.slice(0, 80) } : {}),
        ...(historical ? { historical: true } : {}),
        ...(group ? { group: group.slice(0, 80) } : {}),
        ...(direction ? { direction: { id: direction.id.slice(0, 96), name: direction.name.slice(0, 80), status: direction.status } } : {}),
        ...(ref && ref.id.length <= 160 ? { artifactId: ref.id } : {}),
        ...(versionId && versionId.length <= 160 ? { versionId } : {}),
        ...(revision && artifact ? { version: designArtifactVersionLabel(revision, artifact.versions.length - artifact.versions.indexOf(revision)) } : {}),
        ...(missing ? { missing: true } : status ? { reviewStatus: status } : {}),
        ...(path && path.length <= 384 && !/^(?:data:|blob:|https?:|\/)|[\r\n]/i.test(path) ? { path } : {})
      })
    }
    if (selected || decision || group || direction || missing) add(version, decision)
    // Floating SVG frames hold decisions for more than one revision. Only the
    // displayed revision can supply selection or the live shape's status.
    if (ref?.kind === 'svg' && !ref.versionId && artifact?.kind === 'svg' && shape.reviewVersions?.length) {
      const revisions = new Map(artifact.versions.map(v => [v.id, v]))
      for (const entry of shape.reviewVersions) {
        if (entry.id === version?.id || entry.status === 'active') continue
        const prior = revisions.get(entry.id)
        if (prior) add(prior, entry.status, true)
      }
    }
  }
  let remaining = 6000
  return buckets.flat().filter(row => {
    const size = JSON.stringify(row, null, 2).length + 2
    if (size > remaining) return false
    remaining -= size
    return true
  }).slice(0, 16)
}
