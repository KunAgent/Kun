// @vitest-environment jsdom
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { WriteInlineAgent } from '../WriteInlineAgent'

const fake = vi.hoisted(() => ({ auto: false, translate: vi.fn() }))
vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }))
vi.mock('../../../write/write-workspace-store', () => {
  const getState = () => ({ paperMode: { translate: { targetLanguage: 'zh', autoTranslateSelection: fake.auto } } })
  return { useWriteWorkspaceStore: Object.assign((select: (s: ReturnType<typeof getState>) => unknown) => select(getState()), { getState }) }
})
vi.mock('../../../paper/paper-translate-actions', () => ({ PAPER_SELECTION_LIMIT: 2000, translatePaperText: fake.translate }))
vi.mock('../../paper/reader/PaperTranslateSettingsDialog', () => ({ PaperTranslateSettingsDialog: () => null }))
vi.mock('../write-workspace-view-utils', () => ({
  inlineAgentPlacement: () => ({ left: 12, top: 16, maxHeight: 600, origin: 'top-center', constrained: false })
}))

const action = { left: 80, width: 280, anchorTop: 60, anchorBottom: 78, anchorLeft: 160, anchorRight: 280, coordinateScale: 1 }
const chat = vi.fn(), dismiss = vi.fn(), release = vi.fn(), quick = vi.fn(), highlight = vi.fn(), quote = vi.fn(), annotate = vi.fn()
const skill = { id: 'terms', label: 'Terms', mode: 'chat' as const, prompt: 'List terms' }
let root: Root, host: HTMLElement
function render(text: string, pdf = false): void {
  act(() => root.render(createElement(WriteInlineAgent, {
    action, readingActions: true, editEnabled: false, focusMode: true,
    readingText: pdf ? undefined : text, pdfText: pdf ? text : undefined,
    onHighlight: highlight, onAnnotate: annotate, onQuoteSelection: quote, onDismiss: dismiss,
    onAskChat: chat, onAskEdit: vi.fn(), onQuickAction: quick, quickActions: [skill], onReleaseSelection: release
  })))
}
function click(id: string): void {
  act(() => host.querySelector<HTMLButtonElement>(`[data-selection-action="${id}"]`)!.click())
}
function escape(): KeyboardEvent {
  const event = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })
  act(() => { document.body.dispatchEvent(event) })
  return event
}
beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.useFakeTimers()
  fake.auto = true
  fake.translate.mockResolvedValue({ ok: true, translation: '译文' })
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
  vi.useRealTimers()
  vi.unstubAllGlobals()
  vi.resetAllMocks()
})

describe('Work reading selection', () => {
  it.each([false, true])('opens only the five primary actions; More holds chat skills and typed prompts (PDF: %s)', (pdf) => {
    render('Example', pdf)
    expect(Array.from(host.querySelectorAll<HTMLElement>('button'), (b) => b.dataset.selectionAction))
      .toEqual(['highlight', 'annotate', 'translate', 'quote', 'more'])
    expect(host.querySelector('input')).toBeNull()
    click('more')
    expect(release).not.toHaveBeenCalled()
    expect(host.querySelector('[data-selection-action="more"]')?.getAttribute('aria-expanded')).toBe('true')
    click('explain')
    expect(chat).toHaveBeenCalledWith('writeQuickActionExplainPrompt')
    act(() => host.querySelector<HTMLButtonElement>('[aria-label="Terms"]')!.click())
    expect(quick).toHaveBeenCalledWith(skill)
    const input = host.querySelector('input')!
    act(() => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, '  Why?  ')
      input.dispatchEvent(new Event('input', { bubbles: true }))
    })
    act(() => { input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })) })
    expect(chat).toHaveBeenLastCalledWith('Why?')
    click('highlight'); click('annotate'); click('quote')
    for (const fn of [highlight, annotate, quote]) expect(fn).toHaveBeenCalledOnce()
  })

  it('never auto-sends Markdown, and unwinds More, translation and selection separately', async () => {
    render('Local draft')
    await act(async () => { await vi.advanceTimersByTimeAsync(1000) })
    expect(fake.translate).not.toHaveBeenCalled()
    await act(async () => click('translate'))
    expect(fake.translate).toHaveBeenCalledWith('Local draft')
    expect(host.textContent).toContain('译文')
    click('more')
    expect(escape().defaultPrevented).toBe(true)
    expect(host.querySelector('input')).toBeNull()
    expect(host.textContent).toContain('译文')
    expect(escape().defaultPrevented).toBe(true)
    expect(host.querySelector('[data-paper-translation]')).toBeNull()
    expect(dismiss).not.toHaveBeenCalled()
    expect(escape().defaultPrevented).toBe(true)
    expect(dismiss).toHaveBeenCalledOnce()
  })

  it('debounces opt-in PDF translation, ignores old requests and honors length and dismissal', async () => {
    let finish!: (result: unknown) => void
    fake.translate.mockReturnValueOnce(new Promise((resolve) => { finish = resolve }))
    render('A', true)
    await act(async () => { await vi.advanceTimersByTimeAsync(250) })
    render('B', true)
    await act(async () => { await vi.advanceTimersByTimeAsync(310) })
    expect(fake.translate.mock.calls).toEqual([['B']])
    render('C', true)
    await act(async () => { await vi.advanceTimersByTimeAsync(310); finish({ ok: true, translation: 'stale' }) })
    expect(host.textContent).not.toContain('stale')
    expect(host.textContent).toContain('译文')
    click('translate')
    await act(async () => { await vi.advanceTimersByTimeAsync(500) })
    render('x'.repeat(2001), true)
    click('translate')
    expect(host.textContent).toContain('writePaperReaderTranslateTooLong')
    fake.auto = false
    render('D', true)
    await act(async () => { await vi.advanceTimersByTimeAsync(1000) })
    expect(fake.translate.mock.calls).toEqual([['B'], ['C']])
  })
})
