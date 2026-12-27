import { useEffect, useMemo, useRef, useState } from 'react'
import type { PDFDocumentProxy, TextContent } from 'pdfjs-dist/build/pdf.mjs'
import type { PageText } from './WritePdfPage'

export function pdfText(content: TextContent): string {
  return content.items.map((item) => typeof item.str === 'string' ? item.str : '').filter(Boolean).join(' ').trim()
}

/** One text-only scan on demand. Publish in page order so discovering more
 * pages neither reorders a selected match nor jumps back to the first hit. */
export function useWorkPdfIndex(pdf: PDFDocumentProxy | null, searching: boolean, rendered: PageText[]): PageText[] {
  const cache = useMemo(() => pdf ? new Map<number, PageText>() : null, [pdf])
  const [index, setIndex] = useState<{ pdf: PDFDocumentProxy; pages: PageText[] } | null>(null)
  const active = useRef<Promise<void> | null>(null)
  useEffect(() => {
    if (cache) for (const page of rendered) cache.set(page.page, page)
  }, [cache, rendered])

  useEffect(() => {
    if (!pdf) setIndex(null)
    if (!pdf || !cache || !searching) return
    let stopped = false
    const scan = async (): Promise<void> => {
      // Do not accumulate concurrent getTextContent calls on clear / retype.
      await active.current
      const pages: PageText[] = []
      for (let n = 1; n <= pdf.numPages && !stopped; n++) {
        let item = cache.get(n)
        if (!item) {
          try {
            const page = await pdf.getPage(n)
            if (stopped) return
            item = { page: n, text: pdfText(await page.getTextContent()) }
            cache.set(n, item)
          } catch {
            // A broken page must not hide later matches.
            item = { page: n, text: '' }
          }
        }
        if (stopped) return
        pages.push(item)
        if (n === pdf.numPages || n % 32 === 0) setIndex({ pdf, pages: pages.slice() })
      }
    }
    active.current = scan()
    return () => { stopped = true }
  }, [pdf, cache, searching])
  return pdf && searching ? (index?.pdf === pdf ? index.pages : []) : rendered
}
