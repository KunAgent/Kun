import { afterEach, expect, it, vi } from 'vitest'
import { renderPdfThumbnail } from './render-pdf-thumbnail'

const { getDocument, release } = vi.hoisted(() => ({ getDocument: vi.fn(), release: vi.fn() }))
vi.mock('pdfjs-dist/build/pdf.mjs', () => ({ getDocument, PDFWorker: vi.fn(), GlobalWorkerOptions: {} }))
vi.mock('pdfjs-dist/build/pdf.worker.mjs?url', () => ({ default: 'worker' }))
vi.mock('./pdf-worker-pool', () => ({ acquireSharedPdfWorker: () => ({ worker: {}, release }) }))

afterEach(() => {
  vi.clearAllMocks()
  vi.unstubAllGlobals()
})

it('unblocks a cancelled load even if the worker never resolves the document', async () => {
  const controller = new AbortController()
  const destroy = vi.fn()
  getDocument.mockReturnValueOnce({ promise: new Promise(() => {}), destroy })
  const result = renderPdfThumbnail('AQID', 1, 400, controller.signal)
  await vi.waitFor(() => expect(getDocument).toHaveBeenCalledOnce())
  controller.abort()
  expect(await result).toBe('')
  expect(destroy).toHaveBeenCalledOnce()
  expect(release).toHaveBeenCalledOnce()
})

it('cancels the page render without encoding a stale image or destroying the shared worker', async () => {
  const controller = new AbortController()
  const destroy = vi.fn(), cancel = vi.fn(), toDataURL = vi.fn()
  const render = vi.fn(() => ({ promise: new Promise(() => {}), cancel }))
  const getPage = vi.fn(async () => ({ getViewport: () => ({ width: 400, height: 500 }), render }))
  getDocument.mockReturnValueOnce({ promise: Promise.resolve({ numPages: 4, getPage }), destroy })
  vi.stubGlobal('document', { createElement: () => ({ getContext: () => ({ fillRect: vi.fn() }), toDataURL }) })
  const result = renderPdfThumbnail('AQID', 8, 400, controller.signal)
  await vi.waitFor(() => expect(render).toHaveBeenCalledOnce())
  controller.abort()
  expect(await result).toBe('')
  expect(getPage).toHaveBeenCalledWith(4)
  expect(cancel).toHaveBeenCalledOnce()
  expect(toDataURL).not.toHaveBeenCalled()
  expect(destroy).toHaveBeenCalledOnce()
  expect(release).toHaveBeenCalledOnce()
})
