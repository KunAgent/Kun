import { useCallback, useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { PDFDocumentProxy } from 'pdfjs-dist/build/pdf.mjs'
import { extractPdfTextBlocks, type PdfTextBlock } from '../../../paper/pdf-text-blocks'
import { maskBlockText } from '../../../paper/translate-mask'
import { useWriteWorkspaceStore } from '../../../write/write-workspace-store'

export type PageTranslateStatus = 'idle' | 'translating' | 'done' | 'hidden' | 'error'

export type PageBlocksResult = { blocks: PdfTextBlock[]; pageWidth: number }

/**
 * R2.2 per-page overlay translation: extracts text blocks via
 * `extractPdfTextBlocks`, masks math/URLs/citations, sends them through
 * `paper-reader:translate-blocks` (batched + cached main-side), restores the
 * ⟦n⟧ placeholders, and tracks per-page status for the 「译」 tab.
 * `reference` blocks are never translated (spec).
 */
export function usePaperPageTranslate({
  pdfDocument,
  unitDir,
  workspaceRoot
}: {
  pdfDocument: PDFDocumentProxy | null
  unitDir: string
  workspaceRoot: string
}): {
  statusByPage: ReadonlyMap<number, PageTranslateStatus>
  translationsByPage: ReadonlyMap<number, Record<string, string>>
  translatePage: (page: number, keepOriginal?: boolean) => Promise<void>
  togglePageOverlay: (page: number) => void
  /** Sequential whole-document flow: translate `fromPage`..`pageCount`. */
  translateAllFrom: (fromPage: number, pageCount: number) => void
  stopTranslateAll: () => void
  translatingAll: boolean
  /** Progress of the sequential sweep (`{done,total}`) while it runs. */
  allProgress: { done: number; total: number } | null
  getPageBlocks: (page: number) => Promise<PageBlocksResult>
} {
  const [statusByPage, setStatusByPage] = useState<Map<number, PageTranslateStatus>>(new Map())
  const [translationsByPage, setTranslationsByPage] = useState<Map<number, Record<string, string>>>(new Map())
  const [translatingAll, setTranslatingAll] = useState(false)
  const [allProgress, setAllProgress] = useState<{ done: number; total: number } | null>(null)
  const blocksCacheRef = useRef(new Map<number, Promise<PageBlocksResult>>())
  const sweep = useRef(0)
  const settings = useWriteWorkspaceStore((s) => s.paperMode.translate)
  const generation = useRef(0)
  const pending = useRef(new Set<number>())
  const invalidate = useCallback(() => {
    generation.current++
    sweep.current++
  }, [])
  useLayoutEffect(() => {
    blocksCacheRef.current = new Map()
    pending.current.clear()
    setStatusByPage(new Map())
    setTranslationsByPage(new Map())
    setTranslatingAll(false)
    setAllProgress(null)
    return invalidate
  }, [invalidate, pdfDocument, workspaceRoot, unitDir, settings.targetLanguage, settings.inheritModel, settings.providerId, settings.model])

  const getPageBlocks = useCallback(
    (page: number): Promise<PageBlocksResult> => {
      const cache = blocksCacheRef.current
      const cached = cache.get(page)
      if (cached) return cached
      const promise = (async () => {
        if (!pdfDocument) return { blocks: [], pageWidth: 1 }
        const pageProxy = await pdfDocument.getPage(page)
        const [content, viewport] = await Promise.all([
          pageProxy.getTextContent(),
          Promise.resolve(pageProxy.getViewport({ scale: 1 }))
        ])
        const items = content.items
          .filter((item) => item.str && item.transform)
          .map((item) => ({
            str: item.str ?? '',
            transform: item.transform ?? [],
            width: item.width,
            height: item.height,
            fontName: item.fontName
          }))
        return {
          blocks: extractPdfTextBlocks(items, page, viewport.width, viewport.height),
          pageWidth: viewport.width
        }
      })()
      promise.catch(() => cache.delete(page))
      cache.set(page, promise)
      return promise
    },
    [pdfDocument]
  )

  const setStatus = useCallback((page: number, status: PageTranslateStatus): void => {
    setStatusByPage((prev) => {
      const next = new Map(prev)
      next.set(page, status)
      return next
    })
  }, [])

  const translatePage = useCallback(
    async (page: number, keepOriginal = false): Promise<void> => {
      if (!pdfDocument || page < 1 || page > pdfDocument.numPages || pending.current.has(page)) return
      const status = statusByPage.get(page)
      if (status === 'done' || (keepOriginal && status === 'hidden')) return
      const version = generation.current
      pending.current.add(page)
      const complete = keepOriginal ? 'hidden' : 'done'
      setStatus(page, 'translating')
      try {
        const { blocks } = await getPageBlocks(page)
        if (generation.current !== version) return
        const translatable = blocks.filter(
          (block) => block.kind !== 'reference' && block.text.trim()
        )
        if (!translatable.length) {
          setStatus(page, complete)
          return
        }
        const masked = new Map(translatable.map((b) => [b.id, maskBlockText(b.text)]))
        const translate = useWriteWorkspaceStore.getState().paperMode.translate
        const result = await window.kunGui.paperTranslateBlocks({
          workspaceRoot,
          unitDir,
          blocks: translatable.map((b) => ({ id: b.id, text: masked.get(b.id)?.masked ?? b.text })),
          targetLanguage: translate.targetLanguage,
          providerId: translate.inheritModel ? undefined : translate.providerId || undefined,
          model: translate.inheritModel ? undefined : translate.model || undefined
        })
        if (generation.current !== version) return
        if (!result.ok) {
          setStatus(page, 'error')
          return
        }
        const restored: Record<string, string> = {}
        for (const block of translatable) {
          const raw = result.translations[block.id]
          if (raw) restored[block.id] = masked.get(block.id)?.restore(raw) ?? raw
        }
        setTranslationsByPage((prev) => new Map(prev).set(page, restored))
        setStatus(page, Object.keys(restored).length ? complete : 'error')
      } catch {
        if (generation.current === version) setStatus(page, 'error')
      } finally {
        if (generation.current === version) pending.current.delete(page)
      }
    },
    [pdfDocument, statusByPage, getPageBlocks, setStatus, workspaceRoot, unitDir]
  )

  const togglePageOverlay = useCallback(
    (page: number): void => {
      const status = statusByPage.get(page)
      if (status === 'done') setStatus(page, 'hidden')
      else if (status === 'hidden') setStatus(page, 'done')
      else void translatePage(page)
    },
    [statusByPage, setStatus, translatePage]
  )

  const translateAllFrom = useCallback(
    (fromPage: number, pageCount: number): void => {
      if (translatingAll) return
      const id = ++sweep.current
      setTranslatingAll(true)
      const total = pageCount - fromPage + 1
      setAllProgress({ done: 0, total })
      void (async () => {
        for (let page = fromPage; page <= pageCount; page += 1) {
          if (sweep.current !== id) return
          // Sequential per-page flow: each page shows as soon as it lands.
          await translatePage(page)
          if (sweep.current !== id) return
          setAllProgress((p) => (p ? { ...p, done: p.done + 1 } : p))
        }
        setTranslatingAll(false)
        setAllProgress(null)
      })()
    },
    [translatingAll, translatePage]
  )

  const stopTranslateAll = useCallback((): void => {
    sweep.current++
    setAllProgress(null)
    setTranslatingAll(false)
  }, [])

  return useMemo(
    () => ({
      statusByPage,
      translationsByPage,
      translatePage,
      togglePageOverlay,
      translateAllFrom,
      stopTranslateAll,
      translatingAll,
      allProgress,
      getPageBlocks
    }),
    [
      statusByPage,
      translationsByPage,
      translatePage,
      togglePageOverlay,
      translateAllFrom,
      stopTranslateAll,
      translatingAll,
      allProgress,
      getPageBlocks
    ]
  )
}
