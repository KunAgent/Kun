import { embeddedArtifactOf, type CanvasDocument, type CanvasSection, type CanvasShape } from './canvas/canvas-types'
import type { DesignArtifact } from './design-types'

export const AGENT_SECTION_GAP = 400

let agentSectionCounter = 0
function createAgentSectionId(): string {
  return `sec_${Date.now().toString(36)}_a${(++agentSectionCounter).toString(36)}`
}

function titleKey(title: string): string {
  return title.trim().toLowerCase().replace(/\s+/gu, ' ')
}

/**
 * Puts newly added boards into the canvas section named by their artifact's
 * `boardSection` (an agent's design_open `section`), creating the section on
 * first use. Only frames added by this sync are touched, so a section the user
 * removed or a board they moved out stays that way.
 */
export function assignAgentBoardSections(
  doc: CanvasDocument,
  addedFrameIds: readonly string[],
  artifacts: readonly DesignArtifact[]
): CanvasDocument {
  const labels = new Map<string, string>()
  for (const artifact of artifacts) {
    const label = artifact.boardSection?.trim()
    if (label) labels.set(artifact.id, label)
  }
  if (labels.size === 0 || addedFrameIds.length === 0) return doc

  let sections: CanvasSection[] | null = null
  const current = (): CanvasSection[] => (sections ??= (doc.sections ?? []).map((section) => ({ ...section })))
  for (const frameId of addedFrameIds) {
    const shape = doc.objects[frameId]
    const artifactId = shape ? embeddedArtifactOf(shape)?.id : undefined
    const label = artifactId ? labels.get(artifactId) : undefined
    if (!shape || !label || shape.parentId !== doc.rootId) continue
    const list = current()
    if (list.some((section) => section.memberIds.includes(frameId))) continue
    const section = list.find((candidate) => titleKey(candidate.title) === titleKey(label))
    if (section) {
      if (section.collapsed) continue
      section.memberIds = [...section.memberIds, frameId]
    } else {
      list.push({ id: createAgentSectionId(), title: label.slice(0, 120), memberIds: [frameId] })
    }
  }
  return sections ? { ...doc, sections } : doc
}

/** A webview can measure far taller than the tool's initial size. Reconcile
 * generated rows from actual frame bounds, not the order of tool completion.
 * Only push down; never close a gap the user made or move a detached frame. */
export function separateAgentBoardRows(doc: CanvasDocument, artifacts: readonly DesignArtifact[]): {
  document: CanvasDocument
  moved: string[]
} {
  if (!doc.sections || doc.sections.length < 2) return { document: doc, moved: [] }
  const byId = new Map(artifacts.map((artifact) => [artifact.id, artifact]))
  const rows: CanvasShape[][] = []
  for (const section of doc.sections) {
    if (section.collapsed || !section.memberIds.length) continue
    const frames = section.memberIds.map((id) => doc.objects[id])
    const first = frames[0]
    if (!first || !frames.every((frame) => {
      if (!frame || frame.locked || !frame.visible || frame.rotation || frame.parentId !== doc.rootId ||
          frame.pageId !== first.pageId || Math.abs(frame.y - first.y) > 1) return false
      const ref = embeddedArtifactOf(frame)
      if (!ref) return false
      const artifact = byId.get(ref.id)
      return artifact?.kind === 'html' && artifact.boardSection &&
        titleKey(artifact.boardSection) === titleKey(section.title) &&
        artifact.node?.sizeMode === 'manual-width-auto-height' &&
        (!ref.versionId || ref.versionId === `${artifact.id}-v1`)
    })) continue
    rows.push(frames)
  }
  rows.sort((a, b) => a[0].y - b[0].y)
  let next = doc
  const moved: string[] = []
  const bottoms = new Map<string, number>()
  function translate(id: string, dy: number): void {
    const shape = doc.objects[id]
    if (!shape) return
    if (next === doc) next = { ...doc, objects: { ...doc.objects } }
    next.objects[id] = {
      ...shape, y: shape.y + dy,
      ...(shape.points ? { points: shape.points.map((p) => ({ ...p, y: p.y + dy })) } : {})
    }
    for (const child of shape.children) translate(child, dy)
  }
  for (const frames of rows) {
    const first = frames[0]
    // Sections arranged side by side deliberately do not form a single stack.
    const column = `${first.pageId ?? ''}:${Math.round(Math.min(...frames.map((frame) => frame.x)))}`
    const bottom = bottoms.get(column)
    const dy = bottom === undefined ? 0 : Math.max(0, bottom + AGENT_SECTION_GAP - first.y)
    if (dy > 0) {
      for (const frame of frames) {
        translate(frame.id, dy)
        moved.push(frame.id)
      }
    }
    bottoms.set(column, Math.max(...frames.map((frame) => frame.y + frame.height)) + dy)
  }
  return { document: next, moved }
}
