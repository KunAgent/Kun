import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type RefObject } from 'react'
import { readingPosition, readingRecorder } from '../../write/work-reading-position'
import type { PDFDocumentProxy } from 'pdfjs-dist/build/pdf.mjs'
import type { PageText } from './WritePdfPage'
import { subscribeKnowledgeSourceNavigation } from '../../lib/knowledge-source-navigation'
import { workPdfPosition } from './work-pdf-position'
import { useWorkPdfIndex } from './use-work-pdf-index'

/**
 * Owns viewer navigation state: current page tracking (scroll-synced via the
 * page element refs), the page-number input, in-document text search with
 * match cycling, and external knowledge-source navigation requests.
 */
export function useWritePdfNavigation(input: {
  bookmarkRoot?: string
  filePath: string
  pdfDocument: PDFDocumentProxy | null
  pageCount: number
  pdfSha256?: string
  pageTexts: PageText[]
  scrollerRef: RefObject<HTMLDivElement | null>
  preservePosition?: boolean
  renderScale?: number
}): {
  currentPage: number
  sourceJump: { page: number; excerpt?: string } | null
  pageInput: string
  setPageInput: (value: string) => void
  searchQuery: string
  setSearchQuery: (value: string) => void
  searchMatches: number[]
  searchIndex: number
  pageRefs: RefObject<Map<number, HTMLDivElement>>
  scrollToPage: (page: number) => void
  schedulePageSync: () => void
  jumpSearch: (direction: 1 | -1) => void
  onPageViewport: (page: number, size: { width: number; height: number }) => void
} {
  const { filePath, pdfDocument, pageCount, pageTexts, scrollerRef, pdfSha256, preservePosition = false, renderScale = 1 } = input
  const { bookmarkRoot } = input
  const recorder = useMemo(() => bookmarkRoot ? readingRecorder(bookmarkRoot, filePath) : null, [bookmarkRoot, filePath])
  const pageRefs = useRef<Map<number, HTMLDivElement>>(new Map())
  const scrollRafRef = useRef<number | null>(null)
  const [pageInput, setPageInput] = useState('1')
  const [currentPage, setCurrentPage] = useState(1)
  const [searchQuery, setSearchQuery] = useState('')
  const [searchIndex, setSearchIndex] = useState(0)
  const [sourceJump, setSourceJump] = useState<{ page: number; excerpt?: string } | null>(null)
  const autoSearch = useRef('')
  const retained = useRef({ filePath, page: 1, offset: 0 })
  const pendingRestore = useRef<{ page: number; offset: number } | null>(null)
  const readyPages = useRef(new Set<number>())
  const programmaticTop = useRef<number | null>(null)
  const correctLayout = useRef(false)
  const restoreRaf = useRef<number | null>(null)
  const rendered = useRef<{ filePath: string; pdfDocument: PDFDocumentProxy | null; preservePosition: boolean } | null>(null)
  const currentFrame = useRef({ pdfDocument, renderScale })
  currentFrame.current = { pdfDocument, renderScale }

  const cancelScroll = useCallback(() => {
    if (scrollRafRef.current !== null) window.cancelAnimationFrame(scrollRafRef.current)
    scrollRafRef.current = null
  }, [])

  useLayoutEffect(() => {
    if (!recorder) return
    setSourceJump(null)
    autoSearch.current = ''
    const node = scrollerRef.current
    const cancel = (): void => {
      correctLayout.current = false
      pendingRestore.current = null
      programmaticTop.current = null
      autoSearch.current = ''
    }
    const events = ['wheel', 'pointerdown', 'keydown', 'touchstart']
    events.forEach((event) => node?.addEventListener(event, cancel, true))
    window.addEventListener('pagehide', recorder.flush)
    return () => {
      events.forEach((event) => node?.removeEventListener(event, cancel, true))
      window.removeEventListener('pagehide', recorder.flush)
      recorder.flush()
      cancelScroll()
    }
  }, [recorder, scrollerRef, pdfDocument, cancelScroll])

  useLayoutEffect(() => {
    programmaticTop.current = null
    correctLayout.current = false
    const previous = rendered.current
    rendered.current = { filePath, pdfDocument, preservePosition }
    if (bookmarkRoot && pdfDocument) {
      cancelScroll()
      readyPages.current.clear()
      const sameDocument = previous?.filePath === filePath && previous.pdfDocument === pdfDocument
      const anchor = sameDocument ? retained.current : readingPosition(bookmarkRoot, filePath)
      if (anchor?.page) {
        const page = Math.min(anchor.page, pdfDocument.numPages)
        const offset = anchor.offset ?? 0
        retained.current = { filePath, page, offset }
        pendingRestore.current = { page, offset }
        setPageInput(String(page))
        setCurrentPage(page)
        return
      }
    }
    if (!preservePosition && previous?.filePath === filePath && previous.pdfDocument === pdfDocument && !previous.preservePosition) return
    readyPages.current.clear()
    if (preservePosition && retained.current.filePath === filePath) {
      const page = Math.max(1, Math.min(pdfDocument?.numPages ?? retained.current.page, retained.current.page))
      retained.current.page = page
      pendingRestore.current = { page, offset: retained.current.offset }
      setCurrentPage(page)
      setPageInput(String(page))
      return
    }
    retained.current = { filePath, page: 1, offset: 0 }
    pendingRestore.current = null
    setPageInput('1')
    setCurrentPage(1)
  }, [bookmarkRoot, filePath, pdfDocument, preservePosition, renderScale, cancelScroll])

  const alignAnchor = useCallback((scroller: HTMLDivElement, node: HTMLDivElement, offset: number): boolean => {
    const rect = node.getBoundingClientRect()
    const frame = scroller.getBoundingClientRect()
    if (rect.height <= 0 || frame.height <= 0) return false
    const uiScale = scroller.clientHeight > 0 ? frame.height / scroller.clientHeight : 1
    const before = scroller.scrollTop
    scroller.scrollTop += (rect.top - frame.top + offset * rect.height) / uiScale
    if (recorder && before !== scroller.scrollTop) programmaticTop.current = scroller.scrollTop
    return true
  }, [recorder])

  const scheduleRestore = useCallback((): void => {
    if (restoreRaf.current !== null) window.cancelAnimationFrame(restoreRaf.current)
    restoreRaf.current = window.requestAnimationFrame(() => {
      restoreRaf.current = null
      const anchor = pendingRestore.current
      const scroller = scrollerRef.current
      if (!anchor || !scroller) return
      // Work keeps sized placeholders for unmounted pages. LaTeX still needs
      // every predecessor measured after recompilation.
      for (let number = recorder ? anchor.page : 1; number <= anchor.page; number++) {
        if (!readyPages.current.has(number)) return
      }
      const node = pageRefs.current.get(anchor.page)
      if (node && alignAnchor(scroller, node, anchor.offset)) {
        pendingRestore.current = null
        correctLayout.current = true
      }
    })
  }, [scrollerRef, recorder, alignAnchor])

  useLayoutEffect(() => () => {
    if (restoreRaf.current !== null) window.cancelAnimationFrame(restoreRaf.current)
    restoreRaf.current = null
  }, [pdfDocument, renderScale, recorder])

  const onPageViewport = useCallback((page: number, _size: { width: number; height: number }): void => {
    if ((!preservePosition && !recorder) || !pdfDocument || currentFrame.current.pdfDocument !== pdfDocument || currentFrame.current.renderScale !== renderScale) return
    const firstMeasurement = !readyPages.current.has(page)
    readyPages.current.add(page)
    if (pendingRestore.current) {
      scheduleRestore()
    } else if (recorder && correctLayout.current && firstMeasurement && page <= retained.current.page) {
      // A newly measured placeholder above the reader can change the target's
      // top after restore. Re-align in layout, before any scroll event fires.
      const anchor = retained.current
      const scroller = scrollerRef.current
      const target = pageRefs.current.get(anchor.page)
      if (scroller && target) alignAnchor(scroller, target, anchor.offset)
    }
  }, [pdfDocument, recorder, preservePosition, renderScale, scheduleRestore, scrollerRef, alignAnchor])

  useEffect(() => {
    if ((!preservePosition && !recorder) || !scrollerRef.current || typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(scheduleRestore)
    observer.observe(scrollerRef.current)
    return () => observer.disconnect()
  }, [recorder, pdfDocument, preservePosition, scrollerRef, scheduleRestore])

  const indexedTexts = useWorkPdfIndex(recorder ? pdfDocument : null, !!searchQuery.trim(), pageTexts)
  const searchMatches = useMemo(() => {
    const query = searchQuery.trim().toLowerCase()
    if (!query) return []
    return indexedTexts
      .filter((page) => page.text.toLowerCase().includes(query))
      .map((page) => page.page)
      .sort((a, b) => a - b)
  }, [indexedTexts, searchQuery])

  const scrollToPage = useCallback((page: number): void => {
    if (!Number.isFinite(page)) return
    const clamped = Math.max(1, Math.min(pageCount || 1, Math.round(page)))
    setCurrentPage(clamped)
    setPageInput(String(clamped))
    retained.current = { filePath, page: clamped, offset: 0 }
    pendingRestore.current = null
    const node = pageRefs.current.get(clamped)
    if (!recorder) {
      node?.scrollIntoView({ block: 'start', behavior: 'smooth' })
      return
    }
    cancelScroll()
    correctLayout.current = true
    autoSearch.current = ''
    setSourceJump(null)
    // Jump directly, without rendering/recording intermediate pages. Refine
    // against the actual viewport if this is still an estimated placeholder.
    if (!readyPages.current.has(clamped)) pendingRestore.current = { page: clamped, offset: 0 }
    const scroller = scrollerRef.current
    const before = scroller?.scrollTop
    node?.scrollIntoView?.({ block: 'start', behavior: 'instant' })
    programmaticTop.current = scroller && before !== scroller.scrollTop ? scroller.scrollTop : null
    if (pageCount) recorder.record({ page: clamped, pages: pageCount, offset: 0,
      ratio: (clamped - 1) / Math.max(1, pageCount - 1) })
  }, [pageCount, filePath, recorder, cancelScroll, scrollerRef])

  useEffect(() => subscribeKnowledgeSourceNavigation(filePath, (location) => {
    if (location.kind !== 'pdf' || !pdfDocument) return false
    // A racing file replacement must never reuse a verified old page anchor.
    if (location.expectedSha256 && !pdfSha256) return false
    if (location.expectedSha256 && location.expectedSha256 !== pdfSha256) return true
    scrollToPage(location.pageStart)
    if (recorder) setSourceJump({ page: Math.max(1, Math.min(pageCount, location.pageStart)), excerpt: location.excerpt })
    return true
  }), [filePath, pdfDocument, scrollToPage, pdfSha256, recorder, pageCount])

  const updateCurrentPageFromScroll = useCallback((): void => {
    const scroller = scrollerRef.current
    if (recorder) {
      const { page } = retained.current
      setCurrentPage(page)
      setPageInput(String(page))
      return
    }
    if (!scroller || pageRefs.current.size === 0 || (preservePosition && (!pdfDocument || pendingRestore.current))) return
    const scrollerRect = scroller.getBoundingClientRect()
    if (preservePosition && scrollerRect.height <= 0) return
    const targetY = scrollerRect.top + scrollerRect.height * 0.42
    let bestPage = 1
    let bestDistance = Number.POSITIVE_INFINITY

    pageRefs.current.forEach((node, page) => {
      const rect = node.getBoundingClientRect()
      const distance = targetY >= rect.top && targetY <= rect.bottom
        ? 0
        : Math.min(Math.abs(targetY - rect.top), Math.abs(targetY - rect.bottom))
      if (distance < bestDistance) {
        bestDistance = distance
        bestPage = page
      }
    })

    setCurrentPage((value) => value === bestPage ? value : bestPage)
    setPageInput((value) => value === String(bestPage) ? value : String(bestPage))
    const rect = pageRefs.current.get(bestPage)?.getBoundingClientRect()
    retained.current = { filePath, page: bestPage, offset: rect && rect.height > 0 ? (scrollerRect.top - rect.top) / rect.height : 0 }
  }, [recorder, scrollerRef, filePath, pdfDocument, preservePosition])

  const schedulePageSync = useCallback((): void => {
    // Sample even when a frame is already queued. By layout cleanup the old
    // page refs can be detached or represent the next file / zoom level.
    if (recorder) {
      const node = scrollerRef.current
      if (!node || !pdfDocument || pendingRestore.current) return
      // At the end of the file the browser may clamp the jump, leaving a
      // different page at 42% of the viewport. This isn't a user scroll.
      const expected = programmaticTop.current
      programmaticTop.current = null
      if (expected === node.scrollTop) return
      const position = workPdfPosition(node, pageRefs.current, pageCount)
      if (!position) return
      correctLayout.current = true
      retained.current = { filePath, page: position.page, offset: position.offset }
      if (node.scrollHeight > node.clientHeight) recorder.record(position)
    }
    if (scrollRafRef.current != null) return
    scrollRafRef.current = window.requestAnimationFrame(() => {
      scrollRafRef.current = null
      updateCurrentPageFromScroll()
    })
  }, [updateCurrentPageFromScroll, recorder, filePath, pageCount, pdfDocument, scrollerRef])

  const jumpSearch = useCallback((direction: 1 | -1): void => {
    if (searchMatches.length === 0) return
    const nextIndex = (searchIndex + direction + searchMatches.length) % searchMatches.length
    setSearchIndex(nextIndex)
    scrollToPage(searchMatches[nextIndex])
  }, [searchIndex, searchMatches, scrollToPage])

  useEffect(() => {
    if (recorder && (!autoSearch.current || autoSearch.current !== searchQuery.trim())) return
    setSearchIndex(0)
    if (searchMatches.length > 0) scrollToPage(searchMatches[0])
  }, [scrollToPage, searchMatches, recorder, searchQuery])

  useEffect(() => cancelScroll, [cancelScroll])

  return {
    currentPage,
    sourceJump,
    pageInput,
    setPageInput,
    searchQuery,
    setSearchQuery: (value) => {
      autoSearch.current = value.trim()
      setSearchQuery(value)
    },
    searchMatches,
    searchIndex,
    pageRefs,
    scrollToPage,
    schedulePageSync,
    jumpSearch,
    onPageViewport
  }
}
