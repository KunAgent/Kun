import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useState, type RefObject } from 'react'
import { useTranslation } from 'react-i18next'
import type { PDFDocumentProxy } from 'pdfjs-dist/build/pdf.mjs'
import type { WriteSelectionPageRect } from './WriteMarkdownEditor'
import { WritePdfPage, type PageText } from './WritePdfPage'
import { flashQuote } from '../../lib/work-quote-highlight'
import { workPdfQueue } from './work-pdf-queue'

type Size = { width: number; height: number }
type Props = {
  pdf: PDFDocumentProxy
  pageRefs: RefObject<Map<number, HTMLDivElement>>
  currentPage: number
  scale: number
  selection: Map<number, WriteSelectionPageRect[]>
  sourceJump: { page: number; excerpt?: string } | null
  onViewport: (page: number, size: Size) => void
  onPageText: (page: PageText) => void
}

const estimate = { width: 612, height: 792 }
const empty: WriteSelectionPageRect[] = []

// Keep the annotation target and the last measured geometry, not the bitmap
// or PDF.js text DOM. A selected page stays live until its selection clears.
const PageSlot = memo(function PageSlot({
  pdf, pageRefs, scale, onViewport, onPageText, sourceJump, page, active, queue, rects
}: Omit<Props, 'currentPage' | 'selection'> & {
  page: number; active: boolean; queue: ReturnType<typeof workPdfQueue>; rects: WriteSelectionPageRect[]
}) {
  const { t } = useTranslation('common')
  const ref = useCallback((node: HTMLDivElement | null) => {
    if (node) pageRefs.current.set(page, node)
    else pageRefs.current.delete(page)
  }, [page, pageRefs])
  const [measurement, setMeasurement] = useState<{ size: Size; scale: number } | null>(null)
  const factor = scale / (measurement?.scale ?? 1)
  const base = measurement?.size ?? estimate
  const size = { width: base.width * factor, height: base.height * factor }
  const measured = useCallback((_page: number, next: Size) => {
    setMeasurement({ size: next, scale })
  }, [scale])
  // Restore only after React has committed the measured size, not when
  // getPage resolves (which can precede that commit by more than a frame).
  useLayoutEffect(() => {
    if (measurement?.scale === scale) onViewport(page, measurement.size)
  }, [measurement, page, scale, onViewport])
  const [painted, setPainted] = useState(false)
  const onPaint = useCallback(() => setPainted(true), [])
  const [expired, setExpired] = useState<Props['sourceJump']>(null)
  useEffect(() => {
    if (!active || !sourceJump?.excerpt || sourceJump === expired) return
    const host = pageRefs.current.get(page)?.querySelector('.write-pdf-text-layer-host')
    if (!host) return
    const highlight = (): boolean => flashQuote(host, sourceJump.excerpt!)
    if (highlight()) return
    const observer = new MutationObserver(() => { if (highlight()) observer.disconnect() })
    observer.observe(host, { subtree: true, childList: true })
    return () => observer.disconnect()
  }, [active, sourceJump, pageRefs, page, expired, scale])
  useEffect(() => { setPainted(false) }, [active, scale, pdf])
  useEffect(() => {
    if (!sourceJump || sourceJump === expired) return
    // Keep the cue through a slow initial render. Bound it even on a failed page.
    const timer = window.setTimeout(() => setExpired(sourceJump), painted ? 2400 : 12000)
    return () => window.clearTimeout(timer)
  }, [sourceJump, expired, painted])

  return (
    <div ref={ref} className="relative">
      {active ? (
        <WritePdfPage document={pdf} pageNumber={page} scale={scale} queue={queue} initialSize={size}
          selectionRects={rects} onPageText={onPageText} onViewport={measured} onPaint={onPaint} />
      ) : (
        <div className="write-pdf-page" data-write-pdf-page={page} data-pdf-placeholder="" style={size} />
      )}
      {sourceJump && sourceJump !== expired && (
        <span aria-hidden="true" data-pdf-source-jump={page} className="pointer-events-none absolute left-0 top-0 z-10 rounded-md"
          style={{ ...size, background: 'rgba(250, 204, 21, .13)', boxShadow: 'inset 0 0 0 4px #e9a30b' }} />
      )}
      <div className="mt-1 select-none text-center text-[11px] text-ds-faint">
        {t('writePdfPageLabel', { page })}
      </div>
    </div>
  )
})

export const WorkPdfStack = memo(function WorkPdfStack({ currentPage, selection, sourceJump, ...props }: Props) {
  const queue = useMemo(workPdfQueue, [props.pdf])
  useLayoutEffect(() => { queue.prioritize(currentPage) }, [queue, currentPage])
  return Array.from({ length: props.pdf.numPages }, (_, index) => {
    const page = index + 1
    const rects = selection.get(page) ?? empty
    return <PageSlot key={page} {...props} page={page} queue={queue} rects={rects}
      active={Math.abs(currentPage - page) <= 2 || !!rects.length}
      sourceJump={sourceJump?.page === page ? sourceJump : null} />
  })
})
