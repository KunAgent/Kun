import { useEffect, useState, type ReactElement } from 'react'
import { create } from 'zustand'
import { useCanvasViewportStore } from '../../../../design/canvas/canvas-viewport-store'
import type { CanvasShape, Rect } from '../../../../design/canvas/canvas-types'
import type { DesignReviewTarget } from '../../../../design/html-quality/types'
import type { DesignHtmlPreviewHostRenderProps } from '../../DesignHtmlPreviewHost'

// A request can precede the webview: moving the viewport to an offscreen board
// promotes it from a thumbnail to a live frame. Do not persist it in the document.
type Request = {
  workspaceRoot: string
  shapeId: string
  path: string
  target?: DesignReviewTarget
  code: string
}

type Location = { request: Request | null; status: 'waiting' | 'found' | 'missing' }
export const useReviewLocation = create<Location>(() => ({ request: null, status: 'waiting' }))

export function locateReviewFinding(shape: CanvasShape, request: Request): void {
  useCanvasViewportStore.getState().zoomToFit(shape, 44, { minZoom: 0.12, maxZoom: 1 })
  useReviewLocation.setState({ request, status: 'waiting' })
}

// The only guest operation is scrolling the matching element into view. The
// highlight itself belongs to the host, never to the preview or exported HTML.
function measureScript(target: DesignReviewTarget, fileUrl: string): string {
  return `(() => {
    const expected = new URL(${JSON.stringify(fileUrl)});
    if (location.protocol !== expected.protocol || location.host !== expected.host || location.pathname !== expected.pathname) return null;
    const target = ${JSON.stringify(target)};
    let node = document.body;
    for (const index of target.path) node = node?.children[index];
    if (!node || node.localName !== target.tag || node.id.trim() !== target.id ||
        (node.getAttribute('class') || '').trim() !== target.className || !node.getClientRects().length) return null;
    const style = getComputedStyle(node);
    if (style.visibility === 'hidden' || style.opacity === '0') return null;
    node.scrollIntoView({ block: 'nearest', inline: 'nearest', behavior: 'instant' });
    const r = node.getBoundingClientRect();
    return [Math.max(0, r.left), Math.max(0, r.top), Math.min(innerWidth, r.right), Math.min(innerHeight, r.bottom)];
  })()`
}

function clippedRect(value: unknown, shape: CanvasShape): Rect | null {
  if (!Array.isArray(value) || value.length !== 4 || !value.every(n => typeof n === 'number' && Number.isFinite(n))) return null
  const [x, y, right, bottom] = value
  const width = Math.min(shape.width, right) - x
  const height = Math.min(shape.height, bottom) - y
  return x >= 0 && y >= 0 && width > 0 && height > 0 ? { x, y, width, height } : null
}

type Props = Pick<DesignHtmlPreviewHostRenderProps, 'state' | 'executeScript' | 'webviewMountNonce'> & {
  workspaceRoot: string
  shape: CanvasShape
  zoom: number
}

export function HtmlFrameReviewLocation({ workspaceRoot, shape, zoom, state, executeScript, webviewMountNonce }: Props): ReactElement | null {
  const request = useReviewLocation(s => s.request)
  const [marker, setMarker] = useState<{ request: Request; revision: number; rect: Rect }>()
  const { relativePath, ready, renderState, fileUrl, revision, is3d } = state
  const matches = request?.workspaceRoot === workspaceRoot && request.shapeId === shape.id && request.path === relativePath
  useEffect(() => {
    if (!request || !matches || !ready || !fileUrl || is3d || renderState !== 'renderable') return
    let cancelled = false
    const mark = (rect: Rect | null): void => {
      if (cancelled || useReviewLocation.getState().request !== request) return
      if (rect) {
        if (request.target) {
          useCanvasViewportStore.getState().zoomToFit({ ...rect, x: shape.x + rect.x, y: shape.y + rect.y }, 80, { maxZoom: 1.3 })
        }
        setMarker({ request, revision, rect })
      }
      useReviewLocation.setState({ status: rect ? 'found' : 'missing' })
    }
    if (!request.target) mark({ x: 0, y: 0, width: shape.width, height: shape.height })
    else void Promise.resolve(executeScript(measureScript(request.target, fileUrl))).then(value => mark(clippedRect(value, shape)))
    return () => { cancelled = true }
  }, [request, matches, ready, renderState, fileUrl, revision, webviewMountNonce, is3d, shape, executeScript])

  if (!matches || !marker || marker.request !== request || marker.revision !== revision) return null
  const { x, y, width, height } = marker.rect
  return <div aria-hidden="true" data-canvas-review-location="true"
    className="pointer-events-none absolute z-20 border-2 border-accent bg-accent/10 ring-1 ring-inset ring-white/70"
    style={{ left: x * zoom, top: y * zoom, width: width * zoom, height: height * zoom }} />
}
