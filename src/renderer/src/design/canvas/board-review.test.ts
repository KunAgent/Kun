import { afterEach, describe, expect, it } from 'vitest'
import { boardReviewPatch, resolveBoardReview } from './board-review'
import { createDefaultShape, createEmptyDocument, createHtmlFrameShape, createSvgFrameShape } from './canvas-types'
import { parseCanvasDocument, serializeCanvasDocument } from './canvas-persistence'
import { useCanvasShapeStore } from './canvas-shape-store'
import { snapshotCanvas } from './canvas-snapshot'
import type { DesignArtifact } from '../design-types'

const artifact: DesignArtifact = {
  id: 'A', kind: 'html', title: 'Home', relativePath: 'A/v2.html', createdAt: '', updatedAt: '',
  versions: [2, 1].map(n => ({ id: `A-v${n}`, relativePath: `A/v${n}.html`, createdAt: '', summary: 'NOT A PROMPT' })),
  direction: { id: 'd', name: 'Shop', status: 'archived' }, boardSection: 'Catalog'
}
const frame = createHtmlFrameShape('Home', 0, 0, 'A', 'mobile', 'A-v1')

function fixture() {
  const doc = createEmptyDocument()
  doc.objects[frame.id] = { ...frame, parentId: doc.rootId }
  doc.objects[doc.rootId].children.push(frame.id)
  return doc
}

afterEach(() => useCanvasShapeStore.getState().resetDocument())

describe('board review', () => {
  it('honors legacy decisions, including active, without projecting direction acceptance onto a version', () => {
    expect(resolveBoardReview(frame, artifact)).toMatchObject({ status: 'archived', version: artifact.versions[1], missing: false })
    expect(resolveBoardReview({ ...frame, reviewStatus: 'active' }, artifact).status).toBe('active')
    expect(resolveBoardReview({ ...frame, reviewStatus: 'accepted' }, artifact).status).toBe('accepted')
    expect(snapshotCanvas(fixture(), undefined, { artifacts: [artifact] }).boardReviews).toBeUndefined()
    const snap = snapshotCanvas(fixture(), new Set([frame.id]), { artifacts: [artifact] })
    expect(snap.boardReviews?.[0]).toMatchObject({ direction: artifact.direction, group: 'Catalog', path: 'A/v1.html' })
    expect(snap.boardReviews?.[0]).not.toHaveProperty('reviewStatus')
    expect(boardReviewPatch(createDefaultShape('image', 0, 0), undefined, 'accepted')).toEqual({ reviewStatus: 'accepted' })
  })

  it('never substitutes a missing pin, even when the artifact still has a current version', () => {
    const doc = fixture()
    const gone = { ...artifact, versions: artifact.versions.slice(0, 1) }
    const shape = doc.objects[frame.id]
    shape.reviewStatus = 'accepted'
    expect(resolveBoardReview(shape, gone)).toMatchObject({ missing: true, version: undefined, status: 'active' })
    expect(resolveBoardReview(shape).missing).toBe(true)
    const row = snapshotCanvas(doc, new Set([frame.id]), { artifacts: [gone] }).boardReviews?.[0]
    expect(row).toMatchObject({ missing: true, selected: true, versionId: 'A-v1' })
    expect(row).not.toHaveProperty('path')
    expect(row).not.toHaveProperty('reviewStatus')
  })

  it('keeps each decision across version changes and new revisions of a floating SVG frame', () => {
    const svg = { ...artifact, kind: 'svg' as const }
    const shape = createSvgFrameShape('Mark', 0, 0, svg.id)
    Object.assign(shape, boardReviewPatch(shape, svg, 'accepted'))
    const previous = { ...svg, relativePath: svg.versions[1].relativePath }
    expect(resolveBoardReview(shape, previous).status).toBe('active')
    Object.assign(shape, boardReviewPatch(shape, previous, 'archived'))
    expect(resolveBoardReview(shape, svg).status).toBe('accepted')
    expect(resolveBoardReview(shape, previous).status).toBe('archived')
    const next = { ...svg.versions[0], id: 'A-v3', relativePath: 'A/v3.svg' }
    expect(resolveBoardReview(shape, { ...svg, versions: [next, ...svg.versions], relativePath: next.relativePath }).status).toBe('active')
  })

  it('round trips and undoes/redoes the whole patch, not just the compatibility mirror', () => {
    const store = useCanvasShapeStore.getState()
    store.loadDocument(fixture())
    store.updateShape(frame.id, boardReviewPatch(frame, artifact, 'accepted'))
    const read = () => useCanvasShapeStore.getState().document
    const restored = parseCanvasDocument(serializeCanvasDocument(read()))!.objects[frame.id]
    expect(restored.reviewVersions).toEqual([{ id: 'A-v1', status: 'accepted' }])
    expect(resolveBoardReview({ ...restored, embeddedArtifact: { id: 'A', kind: 'html', versionId: 'A-v2' } }, artifact).status).toBe('active')
    store.undo()
    expect(read().objects[frame.id].reviewStatus).toBeUndefined()
    expect(read().objects[frame.id].reviewVersions).toBeUndefined()
    store.redo()
    expect(read().objects[frame.id].reviewVersions).toEqual(restored.reviewVersions)
  })

  it('prioritizes selection and decisions independently of shape truncation, with a hard review budget', () => {
    const doc = fixture()
    for (let i = 0; i < 100; i++) {
      const id = `image-${i}`
      doc.objects[id] = { ...createDefaultShape('image', i * 100, 0), parentId: doc.rootId, id,
        name: 'x'.repeat(500), imageUrl: 'data:image/png;base64,SECRET', reviewStatus: i === 99 ? 'archived' : 'active' }
      doc.objects[doc.rootId].children.push(id)
    }
    doc.objects[frame.id].reviewStatus = 'accepted'
    const snap = snapshotCanvas(doc, new Set(['image-99']), { artifacts: [{ ...artifact, direction: undefined }], maxShapes: 1 })
    expect(snap.shapes.map(s => s.id)).toEqual(['image-99'])
    expect(snap.boardReviews?.[0]).toMatchObject({ selected: true, shapeId: 'image-99' })
    expect(snap.boardReviews?.[1]).toMatchObject({ reviewStatus: 'accepted', path: 'A/v1.html' })
    expect(snap.boardReviews!.length).toBeLessThanOrEqual(16)
    expect(JSON.stringify(snap.boardReviews).length).toBeLessThan(6000)
    expect(JSON.stringify(snap.boardReviews)).not.toMatch(/SECRET|NOT A PROMPT/)
  })
})
