import type { Terminal } from '@xterm/xterm'

type Point = Pick<MouseEvent, 'clientX' | 'clientY'>

// xterm 6 subtracts the screen's viewport origin, but divides by unscaled
// cell sizes. Adapt only this instance, including drags outside the card;
// never rewrite DOM events that the surrounding canvas also receives.
function localPoint(event: Point, screen: HTMLElement): Point {
  const rect = screen.getBoundingClientRect()
  const width = parseFloat(screen.style.width) || screen.offsetWidth
  const height = parseFloat(screen.style.height) || screen.offsetHeight
  if (!rect.width || !rect.height || !width || !height) return event
  return {
    clientX: rect.left + (event.clientX - rect.left) * width / rect.width,
    clientY: rect.top + (event.clientY - rect.top) * height / rect.height
  }
}

// There is no public coordinate hook. Keep the version-specific access here
// and fall back to native handling if xterm changes its internal services.
export function adaptCanvasTerminalMouse(term: Terminal): void {
  const core = (term as Terminal & { _core?: {
    screenElement?: HTMLElement
    _mouseService?: {
      getCoords: (event: Point, element: HTMLElement, cols: number, rows: number, selection?: boolean) => unknown
      getMouseReportCoords: (event: Point, element: HTMLElement) => unknown
    }
    _selectionService?: { _getMouseEventScrollAmount: (event: Point) => number }
  } })._core
  const mouse = core?._mouseService
  if (mouse?.getCoords && mouse.getMouseReportCoords) {
    const coords = mouse.getCoords.bind(mouse)
    const report = mouse.getMouseReportCoords.bind(mouse)
    mouse.getCoords = (event, element, ...args) => coords(localPoint(event, element), element, ...args)
    mouse.getMouseReportCoords = (event, element) => report(localPoint(event, element), element)
  }
  const screen = core?.screenElement
  const selection = core?._selectionService
  if (screen && selection?._getMouseEventScrollAmount) {
    const scroll = selection._getMouseEventScrollAmount.bind(selection)
    selection._getMouseEventScrollAmount = (event) => scroll(localPoint(event, screen))
  }
}
