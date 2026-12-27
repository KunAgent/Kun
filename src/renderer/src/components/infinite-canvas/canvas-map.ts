import { worldPoint, type Box, type Point, type Size, type View } from './canvas-model'

// Keep the viewport and all windows in the same frame, even after panning into empty space.
export function mapFrame(content: Box, view: View, area: Size, ratio: number) {
  const origin = worldPoint(view, { x: 0, y: 0 })
  const viewport = { ...origin, width: area.width / view.zoom, height: area.height / view.zoom }
  const left = Math.min(origin.x, content.x), top = Math.min(origin.y, content.y)
  const right = Math.max(origin.x + viewport.width, content.x + content.width)
  const bottom = Math.max(origin.y + viewport.height, content.y + content.height)
  const width = Math.max(right - left, (bottom - top) * ratio) * 1.12
  const height = width / ratio
  return { viewport, frame: { x: (left + right - width) / 2, y: (top + bottom - height) / 2, width, height } }
}

// Pointer deltas are fractions of the map at pointer-down, not the changing live bounds.
export function moveViewport(view: View, frame: Size, delta: Point): View {
  return { zoom: view.zoom, x: view.x - delta.x * frame.width * view.zoom, y: view.y - delta.y * frame.height * view.zoom }
}
