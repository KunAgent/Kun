import { placeRectInViewportAvoiding } from './canvas/canvas-placement'
import { useCanvasShapeStore } from './canvas/canvas-shape-store'
import { shapeGeometry } from './canvas/canvas-types'
import { useCanvasViewportStore } from './canvas/canvas-viewport-store'
import type { DesignArtifactNode } from './design-types'

// Each version owns its own frame. Leave the previous one in place.
export function modelNode(onCanvas: boolean, previous?: DesignArtifactNode): DesignArtifactNode {
  const size = previous ? { width: previous.width, height: previous.height } : { width: 1100, height: 750 }
  const { document, documentKey } = useCanvasShapeStore.getState()
  // A library save may have no mounted canvas. Its default viewport is not
  // the drawing: do not move a saved board to the origin.
  if (previous && !documentKey) return previous
  const rect = onCanvas ? placeRectInViewportAvoiding(
    size, useCanvasViewportStore.getState().vbox,
    Object.values(document.objects)
      .filter(shape => shape.visible && shape.id !== document.rootId)
      .map(shape => shapeGeometry(shape).selrect)
  ) : { ...size, x: 0, y: 0 }
  return { ...previous, ...rect, sizeMode: 'manual', viewMode: 'preview' }
}
