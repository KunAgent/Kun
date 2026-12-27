// @vitest-environment jsdom
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { requestKnowledgeSourceNavigation } from '../../lib/knowledge-source-navigation'
import { saveReadingPosition } from '../../write/work-reading-position'
import { WritePdfViewer } from './WritePdfViewer'
import { workPdfPosition } from './work-pdf-position'

vi.mock('../../write/write-workspace-store-helpers', () => ({ normalizePath: (path: string) => path }))
vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }))
vi.mock('../../lib/pdf-worker-pool', () => ({ acquireSharedPdfWorker: () => ({ release: vi.fn() }) }))
vi.mock('pdfjs-dist/build/pdf.worker.mjs?url', () => ({ default: '' }))
vi.mock('pdfjs-dist/build/pdf.mjs', () => ({
  GlobalWorkerOptions: {}, PDFWorker: class {},
  getDocument: () => ({ promise: Promise.resolve(pdf), destroy: vi.fn() })
}))
vi.mock('pdfjs-dist/web/pdf_viewer.mjs', () => ({
  TextLayerBuilder: class {
    div = document.createElement('div')
    render = vi.fn()
    cancel = vi.fn()
  }
}))

const host = document.createElement('div')
let root: ReturnType<typeof createRoot>
const painted: number[] = []
const release: Array<() => void> = []
const pdf = {
  numPages: 100,
  destroy: async () => {},
  getPage: vi.fn(async (page: number) => ({
    getViewport: ({ scale }: { scale: number }) => ({ width: scale * 400, height: scale * 600, scale, userUnit: 1 }),
    getTextContent: async () => ({ items: [{ str: page === 19 || page === 93 ? 'needle' : 'other' }] }),
    render: () => {
      painted.push(page)
      let done!: () => void
      const promise = new Promise<void>((resolve) => { done = resolve })
      release.push(done)
      return { promise, cancel: done }
    },
    cleanup: vi.fn()
  }))
}
const props = { filePath: '/w/a.pdf', workspaceRoot: '/w', rememberReading: true, dataBase64: '', size: 1, mtimeMs: 1, onSelectionChange: vi.fn() }
const jump = (page: number) => requestKnowledgeSourceNavigation({ filePath: props.filePath, location: { kind: 'pdf', pageStart: page, pageEnd: page } })
const canvases = () => Array.from(host.querySelectorAll('canvas'), (el) => Number(el.parentElement!.dataset.writePdfPage))

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({ setTransform: vi.fn() } as unknown as CanvasRenderingContext2D)
  root = createRoot(host)
  painted.length = release.length = 0
  pdf.getPage.mockClear()
  saveReadingPosition('/w', props.filePath, { page: 71, offset: 0.2, ratio: 0.7, pages: 100 })
})
afterEach(async () => {
  await act(async () => root.unmount())
  localStorage.clear()
  vi.useRealTimers()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

it('prioritizes restore, leaves lightweight annotation anchors and cancels obsolete renders on a jump', async () => {
  await act(async () => root.render(createElement(WritePdfViewer, props)))
  expect(canvases()).toEqual([69, 70, 71, 72, 73])
  expect(painted[0]).toBe(71)
  expect(pdf.getPage).toHaveBeenCalledTimes(2)
  expect(host.querySelectorAll('[data-write-pdf-page]')).toHaveLength(100)
  const old = host.querySelector('canvas')!
  await act(async () => jump(12))
  expect(canvases()).toEqual([10, 11, 12, 13, 14])
  expect(painted[2]).toBe(12)
  expect(old.width).toBe(0)
  expect(host.querySelector<HTMLElement>('[data-write-pdf-page="71"]')!.style.height).toBe('690px')
})

it('keeps a pending source jump over a saved bookmark through load and expires the highlight after paint', async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  jump(88)
  await act(async () => root.render(createElement(WritePdfViewer, props)))
  expect(painted[0]).toBe(88)
  expect(canvases()).toContain(88)
  act(() => vi.advanceTimersByTime(3000))
  expect(host.querySelector('[data-pdf-source-jump="88"]')).not.toBeNull()
  await act(async () => release[0]())
  act(() => vi.advanceTimersByTime(2500))
  expect(host.querySelector('[data-pdf-source-jump]')).toBeNull()
})

it('indexes offscreen matches only on demand without drawing the intervening pages', async () => {
  await act(async () => root.render(createElement(WritePdfViewer, props)))
  const search = host.querySelector<HTMLInputElement>('input[placeholder]')!
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(search, 'needle')
    search.dispatchEvent(new Event('input', { bubbles: true }))
  })
  expect(canvases()).toContain(19)
  const next = host.querySelector<HTMLButtonElement>('[aria-label="writePdfNextMatch"]')!
  await act(async () => next.click())
  expect(canvases()).toContain(93)
  await act(async () => release.slice().forEach((done) => done()))
  expect(canvases()).toContain(93)
  expect(painted).not.toContain(50)
})

it('locates a page in logarithmic layout reads, retaining a negative offset under UI zoom', () => {
  const scroller = document.createElement('div')
  scroller.getBoundingClientRect = () => new DOMRect(0, 50, 600, 400)
  const refs = new Map<number, HTMLDivElement>()
  let reads = 0
  for (let n = 1; n <= 1000; n++) {
    const node = document.createElement('div')
    node.getBoundingClientRect = () => { reads++; return new DOMRect(0, 150 + (n - 853) * 1000, 600, 1000) }
    refs.set(n, node)
  }
  expect(workPdfPosition(scroller, refs, 1000)).toMatchObject({ page: 853, offset: -0.1 })
  expect(reads).toBeLessThanOrEqual(11)
})
