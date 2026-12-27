// @vitest-environment jsdom
import { act, createElement, useRef } from 'react'
import { createRoot } from 'react-dom/client'
import type { PDFDocumentProxy } from 'pdfjs-dist/build/pdf.mjs'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { readingPosition, saveReadingPosition } from '../../write/work-reading-position'
import { useMarkdownBookmark } from './use-markdown-bookmark'
import { useWritePdfNavigation } from './use-write-pdf-navigation'

const host = document.createElement('div')
let root: ReturnType<typeof createRoot>
let frame: FrameRequestCallback
beforeEach(() => {
  root = createRoot(host)
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => { frame = callback; return 1 })
  vi.stubGlobal('cancelAnimationFrame', vi.fn())
})
afterEach(() => {
  act(() => root.unmount())
  localStorage.clear()
  vi.unstubAllGlobals()
})
function Markdown({ plain }: { plain: boolean }) {
  const pane = useRef<HTMLDivElement>(null)
  useMarkdownBookmark(pane, '/w', 'a.md', plain ? 'plain' : 'document')
  return createElement('div', { ref: pane, className: 'write-codemirror-host' },
    createElement('div', { className: plain ? 'cm-scroller' : 'write-rich-host' }))
}
it.each([false, true])('resumes Markdown and flushes a new position on close, plain=%s', (plain) => {
  saveReadingPosition('/w', 'a.md', { ratio: 0.35 })
  act(() => root.render(createElement(Markdown, { plain })))
  const node = host.querySelector('div > div > div') as HTMLElement
  Object.defineProperties(node, { scrollHeight: { value: 1200 }, clientHeight: { value: 200 } })
  frame(0)
  expect(node.scrollTop).toBe(350)
  node.scrollTop = 750
  node.dispatchEvent(new Event('scroll'))
  act(() => root.render(null))
  expect(readingPosition('/w', 'a.md')?.ratio).toBe(0.75)
  expect(readingPosition('/other', 'a.md')).toBeUndefined()
})
const pdf = { numPages: 3 } as PDFDocumentProxy
let nav: ReturnType<typeof useWritePdfNavigation>
function Viewer({ filePath = 'b.pdf', scale = 1 }: { filePath?: string; scale?: number }) {
  const scrollerRef = useRef<HTMLDivElement>(null)
  nav = useWritePdfNavigation({ scrollerRef, bookmarkRoot: '/w', filePath, renderScale: scale, pdfDocument: pdf, pageCount: 3, pageTexts: [] })
  return createElement('div', { ref: scrollerRef })
}
it.each([true, false])('restores PDF page and offset unless the user moves first: %s', (interrupted) => {
  saveReadingPosition('/w', 'b.pdf', { page: 2, pages: 3, ratio: 0.5, offset: 0.25 })
  act(() => root.render(createElement(Viewer)))
  const node = host.firstElementChild as HTMLElement
  node.getBoundingClientRect = () => new DOMRect(0, 0, 200, 100)
  const page = document.createElement('div')
  page.getBoundingClientRect = () => new DOMRect(0, 400, 200, 400)
  nav.pageRefs.current.set(2, page)
  if (interrupted) node.dispatchEvent(new Event('wheel'))
  for (const n of [2, 1]) nav.onPageViewport(n, { width: 200, height: 400 })
  if (!interrupted) frame(0)
  expect(node.scrollTop).toBe(interrupted ? 0 : 500)
})

function scrollPastSecondPage() {
  act(() => root.render(createElement(Viewer)))
  const node = host.firstElementChild as HTMLDivElement
  node.getBoundingClientRect = () => new DOMRect(0, 20, 200, 200)
  Object.defineProperties(node, { scrollHeight: { value: 1200 }, clientHeight: { value: 200 } })
  for (let n = 1; n <= 3; n++) {
    const page = document.createElement('div')
    page.getBoundingClientRect = () => new DOMRect(0, 20 + (n - 1) * 400 - node.scrollTop, 200, 400)
    nav.pageRefs.current.set(n, page)
  }
  node.scrollTop = 400
  nav.schedulePageSync()
  act(() => frame(0))
  expect(nav.currentPage).toBe(2)
  node.scrollTop = 800
  nav.schedulePageSync()
  node.scrollTop = 900
  nav.schedulePageSync()
  return node
}

it.each(['close', 'switch', 'pagehide'])('saves the last scroll within a queued frame on %s', (action) => {
  scrollPastSecondPage()
  if (action === 'close') act(() => root.render(null))
  if (action === 'switch') act(() => root.render(createElement(Viewer, { filePath: 'c.pdf' })))
  if (action === 'pagehide') window.dispatchEvent(new Event('pagehide'))
  expect(readingPosition('/w', 'b.pdf')).toEqual({ page: 3, pages: 3, ratio: 0.9, offset: 0.25 })
  expect(readingPosition('/w', 'c.pdf')).toBeUndefined()
})

it('does not replay a queued scroll over explicit navigation', () => {
  scrollPastSecondPage()
  act(() => nav.scrollToPage(2))
  window.dispatchEvent(new Event('pagehide'))
  expect(readingPosition('/w', 'b.pdf')).toMatchObject({ page: 2, offset: 0 })
})

it('ignores the browser scroll from a clamped jump, but records the next user scroll', () => {
  const node = scrollPastSecondPage()
  nav.onPageViewport(3, { width: 200, height: 400 })
  nav.pageRefs.current.get(3)!.scrollIntoView = () => { node.scrollTop = 600 }
  act(() => nav.scrollToPage(3))
  nav.schedulePageSync()
  window.dispatchEvent(new Event('pagehide'))
  expect(readingPosition('/w', 'b.pdf')).toMatchObject({ page: 3, offset: 0 })
  node.scrollTop = 500
  nav.schedulePageSync()
  window.dispatchEvent(new Event('pagehide'))
  expect(readingPosition('/w', 'b.pdf')).toMatchObject({ page: 2, offset: 0.25 })
})

it('keeps the restored offset as a preceding placeholder gets its actual height', () => {
  saveReadingPosition('/w', 'b.pdf', { page: 3, pages: 3, ratio: 0.9, offset: 0.25 })
  act(() => root.render(createElement(Viewer)))
  const node = host.firstElementChild as HTMLDivElement
  node.getBoundingClientRect = () => new DOMRect(0, 0, 200, 200)
  const target = document.createElement('div')
  let top = 800
  target.getBoundingClientRect = () => new DOMRect(0, top - node.scrollTop, 200, 400)
  nav.pageRefs.current.set(3, target)
  nav.onPageViewport(3, { width: 200, height: 400 })
  act(() => frame(0))
  expect(node.scrollTop).toBe(900)
  top -= 100
  nav.onPageViewport(2, { width: 200, height: 300 })
  expect(node.scrollTop).toBe(800)
})

it('zooms from the last sampled offset, without waiting on earlier pages', () => {
  const node = scrollPastSecondPage()
  act(() => root.render(createElement(Viewer, { scale: 2 })))
  node.scrollTop = 0
  nav.pageRefs.current.get(3)!.getBoundingClientRect = () => new DOMRect(0, 1620, 400, 800)
  nav.schedulePageSync()
  nav.onPageViewport(3, { width: 400, height: 800 })
  act(() => frame(0))
  expect(node.scrollTop).toBe(1800)
  expect(nav.currentPage).toBe(3)
})
