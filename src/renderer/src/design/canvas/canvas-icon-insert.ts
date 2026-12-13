import { currentCanvasOccupiedRects } from './canvas-occupied-regions'
import { placeRectInViewportAvoiding } from './canvas-placement'
import { useCanvasSelectionStore } from './canvas-selection-store'
import { useCanvasShapeStore } from './canvas-shape-store'
import { createDefaultShape } from './canvas-types'
import { useCanvasUndoStore } from './canvas-undo-store'
import { useCanvasViewportStore } from './canvas-viewport-store'

/** Only receives the bundled picker's exported SVG. This creates a sibling layer, never edits HTML. */
export function insertCanvasIcon(revision: number, svg: string, id: string, size: number): boolean {
  const store = useCanvasShapeStore.getState()
  if (store.documentLoadRevision !== revision || !store.documentKey || !Number.isFinite(size) || size <= 0) return false
  const viewport = useCanvasViewportStore.getState()
  const box = viewport.vbox
  const { x, y } = placeRectInViewportAvoiding({ width: size, height: size }, box, currentCanvasOccupiedRects(), 24)
  const shape = createDefaultShape('image', x, y)
  shape.name = id
  shape.width = shape.height = size
  shape.imageUrl = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`
  useCanvasUndoStore.getState().withGroup(id, () => {
    store.addShape(shape)
    useCanvasSelectionStore.getState().select([shape.id])
  })
  viewport.setActiveTool('select')
  // A board can cover the whole viewport. Reveal its neighbor without changing zoom.
  const inset = box.width / Math.max(1, viewport.containerWidth) * 96
  if (x < box.x || y < box.y + inset || x + size > box.x + box.width || y + size > box.y + box.height - inset) {
    viewport.setVbox({ ...box, x: x + (size - box.width) / 2, y: y + (size - box.height) / 2 })
  }
  return true
}
