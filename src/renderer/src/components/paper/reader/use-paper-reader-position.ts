import { useEffect, useRef } from 'react'
import type { PDFDocumentProxy } from 'pdfjs-dist/build/pdf.mjs'
import { usePaperModeStore } from '../../../paper/paper-mode-store'
import type { PaperLibraryEntry } from '@shared/paper/paper-library-types'
import {
  paperReaderAutoMarkReading,
  paperReaderRecordOpened,
  paperReaderRecordPage
} from '../../../paper/paper-reader-actions'

const PAGE_RECORD_DEBOUNCE_MS = 1200

/** The translated mirror never restores or records position; global readers do not publish Work context. */
export function usePaperReaderPosition({
  pdfDocument, unitDir, workspaceRoot, libraryEntry, currentPage, pageCount,
  scrollToPage, enabled = true, publishContext = true
}: {
  pdfDocument: PDFDocumentProxy | null
  unitDir: string
  workspaceRoot: string
  libraryEntry: PaperLibraryEntry | undefined
  currentPage: number
  pageCount: number
  scrollToPage: (page: number) => void
  enabled?: boolean
  publishContext?: boolean
}): void {
  const session = useRef<{ move: (page: number) => void } | null>(null)
  const initialPage = useRef(currentPage)
  initialPage.current = currentPage
  useEffect(() => {
    if (!enabled || !pdfDocument || !pageCount) return
    let page = initialPage.current
    let moved = false
    let pending = false
    let active = true
    let timer: number | undefined
    const flush = (): void => {
      window.clearTimeout(timer)
      if (!pending) return
      pending = false
      void paperReaderRecordPage(unitDir, page, pageCount, workspaceRoot)
    }
    const schedule = (): void => {
      if (page < 1 || page > pageCount) return
      pending = true
      window.clearTimeout(timer)
      timer = window.setTimeout(flush, PAGE_RECORD_DEBOUNCE_MS)
    }
    session.current = { move(next) {
      if (next === page) return
      moved = true
      page = next
      schedule()
    } }
    void paperReaderRecordOpened(unitDir, workspaceRoot)
    if (typeof window.kunGui?.paperLocalStateRead === 'function') {
      void window.kunGui.paperLocalStateRead({ libraryRoot: workspaceRoot }).then((state) => {
        // Neither a late read nor the initial page-1 placeholder may replace a deliberate jump.
        if (!active || moved) return
        const lastPage = state.units[unitDir]?.lastPage
        if (lastPage && lastPage > 1) {
          page = Math.min(lastPage, pageCount)
          scrollToPage(page)
        }
        schedule()
      }).catch(() => undefined)
    } else schedule()
    window.addEventListener('pagehide', flush)
    return () => {
      active = false
      session.current = null
      window.removeEventListener('pagehide', flush)
      flush()
    }
  }, [enabled, pdfDocument, scrollToPage, unitDir, workspaceRoot, pageCount])

  useEffect(() => {
    if (enabled && pdfDocument && libraryEntry) void paperReaderAutoMarkReading(libraryEntry, workspaceRoot)
  }, [enabled, pdfDocument, libraryEntry, workspaceRoot])

  useEffect(() => { session.current?.move(currentPage) }, [currentPage])

  useEffect(() => {
    if (!enabled || !publishContext || !currentPage) return
    usePaperModeStore.getState().setReaderPage({ unitDir, page: currentPage, pageCount })
  }, [enabled, publishContext, currentPage, pageCount, unitDir])
  useEffect(() => {
    if (!enabled || !publishContext) return
    return () => usePaperModeStore.getState().setReaderPage(null)
  }, [enabled, publishContext, unitDir])
}
