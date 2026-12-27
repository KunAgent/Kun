// @vitest-environment jsdom
import { act, createElement as h } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { PDFDocumentProxy } from 'pdfjs-dist/build/pdf.mjs'
import { PaperAbstract } from './PaperAbstract'
import { PaperSelectionMenu } from './PaperSelectionMenu'
import { PaperTranslateCard } from './PaperTranslateCard'
import { PaperParallelReading } from './PaperParallelReading'
import { usePaperPageTranslate } from './use-paper-page-translate'
import type { PendingPaperSelection } from './use-paper-selection'

const fake = vi.hoisted(() => ({
  settings: { targetLanguage: 'zh', autoTranslateSelection: false, inheritModel: false, providerId: 'my-model', model: 'academic' },
  mark: vi.fn(), translate: vi.fn(), blocks: vi.fn()
}))
vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }))
vi.mock('../../../write/write-workspace-store', () => {
  const state = { paperMode: { translate: fake.settings } }
  return { useWriteWorkspaceStore: Object.assign((select: (s: typeof state) => unknown) => select(state), { getState: () => state }) }
})
vi.mock('../../../paper/paper-marks-store', () => ({
  nextPaperMarkId: () => 'translation',
  usePaperMarksStore: { getState: () => ({ workspaceRoot: '/root', unitDir: 'one' }), setState: fake.mark }
}))
vi.mock('./PaperTranslateSettingsDialog', () => ({ PaperTranslateSettingsDialog: () => null }))
vi.mock('../../../paper/pdf-text-blocks', () => ({ extractPdfTextBlocks: () => [
  { id: 'b', text: 'Results', kind: 'heading' }, { id: 'reference', text: 'Bibliography', kind: 'reference' }
] }))
const selection: PendingPaperSelection = {
  workspaceRoot: '/root', unitDir: 'one', page: 1, text: 'token', sentence: 'Another token.',
  rects: [[0, 0, 0.1, 0.1]], localRects: [], anchor: { x: 8, y: 8 }
}
const ok = { ok: true, translation: '词元', model: 'academic' }
let host: HTMLDivElement, root: Root
function button(key: string): HTMLButtonElement {
  const found = Array.from(host.querySelectorAll('button')).find((node) => node.textContent === key || node.getAttribute('aria-label') === key)
  if (!found) throw Error(`Missing ${key}: ${host.textContent}`)
  return found
}
const advance = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms) })
beforeEach(() => {
  vi.useFakeTimers()
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal('kunGui', { paperTranslateSelection: fake.translate, paperTranslateBlocks: fake.blocks })
  fake.settings.autoTranslateSelection = false
  fake.settings.targetLanguage = 'zh'
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
  vi.unstubAllGlobals()
  vi.resetAllMocks()
  vi.useRealTimers()
})

describe('Work paper reading', () => {
  it('only sends the selected occurrence, then its own sentence, without writing to an unrelated paper', async () => {
    fake.translate.mockResolvedValue(ok)
    const text = 'First token. Another token.'
    act(() => root.render(h(PaperAbstract, { text, expanded: true })))
    expect(fake.translate).not.toHaveBeenCalled()
    const p = host.querySelector('p')!
    const start = text.lastIndexOf('token')
    window.getSelection()!.setBaseAndExtent(p.firstChild!, start, p.firstChild!, start + 5)
    act(() => { p.dispatchEvent(new MouseEvent('mouseup', { bubbles: true })) })
    await act(async () => button('writePaperReaderTranslate').click())
    expect(fake.translate).toHaveBeenCalledWith({ text: 'token', targetLanguage: 'zh', providerId: 'my-model', model: 'academic' })
    await act(async () => button('chatTr.sentence').click())
    expect(fake.translate).toHaveBeenLastCalledWith(expect.objectContaining({ text: 'Another token.' }))
    await act(async () => button('paperTranslateAbstract').click())
    expect(fake.translate).toHaveBeenLastCalledWith(expect.objectContaining({ text }))
    expect(fake.mark).not.toHaveBeenCalled()
    expect(p.textContent).toBe(text)
  })

  it('keeps a translated passage and its original ask action until dismissed', async () => {
    fake.translate.mockResolvedValue(ok)
    const ask = vi.fn()
    act(() => root.render(h(PaperSelectionMenu, {
      selection, containerRef: { current: host }, onAsk: ask, onAnnotate: vi.fn(), onHighlight: vi.fn(),
      onAddToChat: vi.fn(), onClose: vi.fn(), t: ((key: string) => key) as never
    })))
    await act(async () => button('writePaperReaderTranslate').click())
    await advance(5000)
    expect(host.textContent).toContain('词元')
    expect(host.textContent).toContain('token')
    expect(fake.mark).toHaveBeenCalledOnce()
    await act(async () => button('chatTr.sentence').click())
    expect(fake.mark).toHaveBeenCalledOnce()
    act(() => button('writePaperReaderAsk').click())
    expect(ask).toHaveBeenCalledOnce()
  })

  it('cancels auto-translate on annotation and ignores a stale response after changing selections', async () => {
    fake.settings.autoTranslateSelection = true
    act(() => root.render(h(PaperSelectionMenu, {
      selection, containerRef: { current: host }, onAsk: vi.fn(), onAnnotate: vi.fn(), onHighlight: vi.fn(),
      onAddToChat: vi.fn(), onClose: vi.fn(), t: ((key: string) => key) as never
    })))
    act(() => button('writePaperReaderAnnotate').click())
    await advance(500)
    expect(fake.translate).not.toHaveBeenCalled()
    let answer!: (result: typeof ok) => void
    fake.translate.mockReturnValueOnce(new Promise((resolve) => { answer = resolve })).mockResolvedValueOnce(ok)
    act(() => root.render(h(PaperTranslateCard, { key: '1', text: selection.text, selection })))
    await advance(320)
    act(() => root.render(h(PaperTranslateCard, { key: '2', text: 'new' })))
    await advance(320)
    await act(async () => answer({ ...ok, translation: 'stale' }))
    expect(host.textContent).not.toContain('stale')
    expect(host.textContent).toContain('词元')
    expect(fake.mark).not.toHaveBeenCalled()
    await act(async () => button('chatTr.collapse').click())
    await advance(500)
    expect(fake.translate).toHaveBeenCalledTimes(2)
  })

  it('allows retry and skips overlong automatic requests', async () => {
    fake.settings.autoTranslateSelection = true
    fake.translate.mockRejectedValueOnce(Error('offline')).mockResolvedValueOnce(ok)
    act(() => root.render(h(PaperTranslateCard, { key: 'long', text: 'a'.repeat(2001) })))
    await advance(500)
    expect(fake.translate).not.toHaveBeenCalled()
    act(() => root.render(h(PaperTranslateCard, { key: 'short', text: 'short' })))
    await advance(500)
    await act(async () => button('paperWorkspaceRetry').click())
    expect(host.textContent).toContain('词元')
  })

  it('only translates settled pages, keeps original visible, ignores old papers and invalidates on language changes', async () => {
    const pdf = { numPages: 4, getPage: async () => ({ getTextContent: () => ({ items: [] }), getViewport: () => ({ width: 600, height: 850 }) }) } as unknown as PDFDocumentProxy
    let reader!: ReturnType<typeof usePaperPageTranslate>
    function Reader({ unitDir, page }: { unitDir: string; page: number }) {
      reader = usePaperPageTranslate({ pdfDocument: pdf, unitDir, workspaceRoot: '/root' })
      return h(PaperParallelReading, { key: unitDir + page, page, translation: reader, onClose: vi.fn(), onSettings: vi.fn() })
    }
    let resolveOld!: (value: unknown) => void
    fake.blocks.mockReturnValueOnce(new Promise((resolve) => { resolveOld = resolve }))
      .mockResolvedValue({ ok: true, translations: { b: '结果' } })
    await act(async () => root.render(h(Reader, { unitDir: 'old', page: 1 })))
    await advance(200)
    await act(async () => root.render(h(Reader, { unitDir: 'old', page: 2 })))
    await advance(460)
    expect(fake.blocks).toHaveBeenCalledOnce()
    expect(fake.blocks.mock.calls[0][0].blocks).toEqual([{ id: 'b', text: 'Results' }])
    await act(async () => root.render(h(Reader, { unitDir: 'new', page: 2 })))
    await advance(460)
    await act(async () => resolveOld({ ok: true, translations: { b: 'stale' } }))
    expect(host.textContent).toContain('结果')
    expect(host.textContent).not.toContain('stale')
    expect(reader.statusByPage.get(2)).toBe('hidden')
    fake.settings.targetLanguage = 'en'
    await act(async () => root.render(h(Reader, { unitDir: 'new', page: 2 })))
    expect(host.textContent).not.toContain('结果')
    await advance(460)
    expect(fake.blocks).toHaveBeenLastCalledWith(expect.objectContaining({ targetLanguage: 'en', unitDir: 'new' }))
  })
})
