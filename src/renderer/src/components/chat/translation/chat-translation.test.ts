// @vitest-environment jsdom
import { act, createElement as h, useRef, useState, type ReactElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { chatTranslationSettings, translationRoute, type ChatTranslationSettings, type ChatTranslationRequest, type ChatTranslationResult } from '@shared/chat-translation'
import type { AppSettingsV1 } from '@shared/app-settings'
import i18n from '../../../i18n'
import { emitRendererSettingsChanged } from '../../../lib/keyboard-shortcut-settings'
import { useChatStore } from '../../../store/chat-store'
import { useComposerPromptEnhance } from '../use-composer-prompt-enhance'
import { ComposerPromptEnhanceButton, ComposerPromptEnhanceStatus } from '../ComposerPromptEnhance'
import { MessageTimeline } from '../MessageTimeline'
import { prepareAssistantMarkdownRenderer } from '../../../lib/assistant-markdown-loader'
import type { ChatBlock } from '../../../agent/types'
import { MessageSelectionToolbar } from '../MessageSelectionToolbar'
import { ChatTranslationHost } from './chat-translation'
import { ReadingSession } from './ReadingSession'
import { AnswerTranslation } from './AnswerTranslation'
import { readingParagraphs } from './reading-text'

const free = chatTranslationSettings({ backend: 'mymemory' })
const llm = chatTranslationSettings({ backend: 'llm', providerId: 'configured', model: 'text-chat' })
const settings = (chatTranslation: ChatTranslationSettings) => ({ agents: { kun: { chatTranslation } } }) as AppSettingsV1
const translate = vi.fn<(request: ChatTranslationRequest) => Promise<ChatTranslationResult>>()
const cancel = vi.fn(async (_input: { requestId: string }) => undefined)
const clipboard = vi.fn(async (_value: string) => undefined)
const runtimeRequest = vi.fn(async () => ({ ok: true, status: 200, body: JSON.stringify({
  schemaVersion: 1, revision: 1, providers: [
    { id: 'configured', name: 'Work account', kind: 'http', configured: true, models: ['text-chat', 'text-embedding-3-large'] },
    { id: 'missing', name: 'Missing', kind: 'http', configured: false, models: ['text-chat'] },
    { id: 'agent', name: 'Agent', kind: 'agent-sdk', configured: true, models: ['text-chat'] }
  ]
}) }))
const save = vi.fn(async (patch: AppSettingsV1) => patch)
const oldState = useChatStore.getState()
const priorGui = window.kunGui
let root: Root
let host: HTMLDivElement
let config: ChatTranslationSettings

function Draft({ thread = 'a' }: { thread?: string }) {
  const [input, setInput] = useState('解释重试')
  const textareaRef = useRef<HTMLTextAreaElement>(null)
  const enhance = useComposerPromptEnhance({
    available: true, editable: true, input, setInput, textareaRef, setCursor: () => undefined, activeThreadId: thread,
    providerId: 'unrelated', model: 'a-different-model', kunHarness: false, agentLabel: 'Agent'
  })
  return h('div', null,
    h('textarea', { ref: textareaRef, value: input, readOnly: enhance.running, onChange: () => undefined, onKeyDown: enhance.handleKeyDown }),
    h('button', { onClick: () => setInput('更新后的草稿'), id: 'edit' }, 'Edit'),
    h(ComposerPromptEnhanceButton, { enhance, t: i18n.t }),
    h(ComposerPromptEnhanceStatus, { enhance, t: i18n.t }))
}
function Reply({ id }: { id: string }) {
  const ref = useRef<HTMLDivElement>(null)
  return h('section', { 'data-timeline-block-id': id },
    h('div', { ref, className: 'ds-markdown ds-chat-answer' },
      h('p', { id: 'sentence-' + id }, 'Retry with jitter. Keep a delay.'),
      h('pre', null, h('code', null, 'private(code)')),
      h('p', null, 'Try ', h('code', null, 'x()'), ' next.')),
    h(AnswerTranslation, { root: ref, source: id, blockId: id, turnId: id }))
}
function Reader({ thread = 'thread', live = null, done = false }: { thread?: string; live?: string | null; done?: boolean }) {
  const containerRef = useRef<HTMLDivElement>(null)
  return h(ReadingSession, { threadId: thread, liveTurnId: live, children:
    h('div', { ref: containerRef }, h(Reply, { id: 'past' }), done && h(Reply, { id: 'new' }), h(MessageSelectionToolbar, { containerRef, surface: 'main' })) })
}
async function render(child: ReactElement) {
  await act(async () => root.render(h(ChatTranslationHost, { children: child })))
}
const button = (label: string) => [...document.querySelectorAll('button')].find((el) => el.textContent?.trim() === label || el.ariaLabel === label)!
const click = async (el: HTMLElement) => { expect(el).toBeTruthy(); await act(async () => el.click()) }
const draft = () => host.querySelector('textarea')!
const trigger = () => host.querySelector<HTMLButtonElement>('.ds-draft-translate')!
const writingOptions = () => document.querySelector<HTMLElement>('[role="dialog"][aria-label="Writing options and translation settings"]')
async function openWritingOptions() {
  const event = new MouseEvent('contextmenu', { bubbles: true, cancelable: true, button: 2 })
  await act(async () => { trigger().dispatchEvent(event) })
  expect(event.defaultPrevented).toBe(true)
  expect(writingOptions()).not.toBeNull()
}
async function choose(select: HTMLSelectElement, value: string) {
  await act(async () => { select.value = value; select.dispatchEvent(new Event('change', { bubbles: true })) })
}
async function selectJitter() {
  const range = document.createRange()
  const text = document.querySelector('#sentence-past')!.firstChild!
  range.setStart(text, 11); range.setEnd(text, 17)
  range.getClientRects = () => [new DOMRect(30, 40, 80, 20)] as unknown as DOMRectList
  const selection = window.getSelection()!
  selection.removeAllRanges(); selection.addRange(range)
  await act(async () => {
    window.dispatchEvent(new Event('pointerdown')); window.dispatchEvent(new Event('pointerup'))
    await new Promise((resolve) => setTimeout(resolve, 10))
  })
}

beforeEach(async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  await i18n.changeLanguage('en')
  config = free
  vi.clearAllMocks()
  translate.mockReset().mockResolvedValue({ ok: true, text: 'Explain retries' })
  Object.assign(window, { kunGui: { chatTranslation: { translate, cancel }, runtimeRequest, platform: 'darwin',
    getSettings: async () => settings(config), saveSettingsSilent: save } })
  Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: clipboard } })
  useChatStore.setState({ route: 'chat', activeThreadId: 'thread', runtimeConnection: 'ready', workspaceRoot: '/tmp' })
  host = document.createElement('div'); document.body.appendChild(host); root = createRoot(host)
})
afterEach(async () => {
  await act(async () => root.unmount())
  host.remove(); window.getSelection()?.removeAllRanges(); useChatStore.setState(oldState, true)
  Object.assign(window, { kunGui: priorGui })
  Reflect.deleteProperty(navigator, 'clipboard')
  vi.unstubAllGlobals()
})

describe('chat translation controls', () => {
  it('requires a choice, saves only the translation patch and uses a configured model, not the composer model', async () => {
    config = chatTranslationSettings()
    await render(h(Draft))
    await click(trigger())
    await act(async () => { await import('./TranslationSettingsDialog') })
    expect(translate).not.toHaveBeenCalled()
    expect(button('Save').disabled).toBe(true)
    expect(document.querySelector('input[type=radio]:checked')).toBeNull()
    await click(document.querySelector<HTMLInputElement>('[value=mymemory]')!)
    expect(button('Save').disabled).toBe(false)
    await click(document.querySelector<HTMLInputElement>('[role=switch]:nth-of-type(1)[type=checkbox]')!)
    await click(document.querySelector<HTMLInputElement>('[value=llm]')!)
    expect(runtimeRequest).toHaveBeenCalledWith('/v1/model-connections', 'GET', undefined)
    const [provider, model] = document.querySelectorAll('select')
    expect([...provider.options].map((item) => item.value)).toEqual(['', 'configured'])
    await choose(provider, 'configured')
    expect([...model.options].map((item) => item.value)).toEqual(['', 'text-chat'])
    await choose(model, 'text-chat')
    await click(button('Save'))
    expect(save).toHaveBeenCalledWith(settings({ ...llm, draftShortcut: false }))
    expect(translate).not.toHaveBeenCalled()
    await click(trigger())
    expect(translate).toHaveBeenCalledWith(expect.objectContaining({ kind: 'draft', expectedRoute: translationRoute(llm) }))
  })
  it('changes the composer-only shortcut, excluding occupied keys and ignoring the previous chord and IME', async () => {
    Object.assign(window.kunGui, { platform: 'win32' })
    await render(h(Draft))
    await openWritingOptions()
    await click(button('Translation settings'))
    await act(async () => { await import('./TranslationSettingsDialog') })
    const shortcut = document.querySelector<HTMLSelectElement>('select[aria-label="Composer shortcut"]')!
    expect(shortcut.value).toBe('E')
    expect(shortcut.querySelector<HTMLOptionElement>('[value=I]')!.disabled).toBe(true)
    await choose(shortcut, 'T')
    await click(button('Save'))
    expect(save).toHaveBeenCalledWith(settings({ ...free, draftShortcutKey: 'T' }))
    expect(trigger().title).toContain('Ctrl+Alt+T')
    const keydown = (key: string, isComposing = false) => act(async () => {
      draft().dispatchEvent(new KeyboardEvent('keydown', { key, isComposing, altKey: true, ctrlKey: true, bubbles: true }))
    })
    await keydown('e'); await keydown('t', true)
    expect(translate).not.toHaveBeenCalled()
    await keydown('t')
    expect(translate).toHaveBeenCalledTimes(1)
  })
  it('opens writing options without translating, and restores focus on Escape', async () => {
    await render(h(Draft))
    expect(host.querySelectorAll('[data-draft-actions] button')).toHaveLength(1) // optimization not enabled
    expect(trigger().title).toBe('Translate to English ⌥⌘E')
    await openWritingOptions()
    expect(trigger().getAttribute('aria-expanded')).toBe('true')
    expect(document.activeElement).toBe(writingOptions()!.querySelector('button'))
    await act(async () => { window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' })) })
    expect(writingOptions()).toBeNull()
    expect(document.activeElement).toBe(trigger())
    await act(async () => { trigger().dispatchEvent(new KeyboardEvent('keydown', { key: 'F10', shiftKey: true, bubbles: true })) })
    expect(writingOptions()).not.toBeNull()
    await act(async () => { draft().dispatchEvent(new Event('pointerdown', { bubbles: true })) })
    expect(writingOptions()).toBeNull()
    expect(translate).not.toHaveBeenCalled()
  })
  it('translates without sending, shows the source and restores the draft on undo', async () => {
    await render(h(Draft))
    expect(trigger().textContent).toBe('')
    expect(trigger().hasAttribute('data-ready')).toBe(true)
    await click(trigger())
    expect(trigger().hasAttribute('data-ready')).toBe(false)
    expect(trigger().textContent).toBe('')
    expect(trigger().ariaLabel).toBe('Translate to English')
    expect(translate).toHaveBeenCalledWith(expect.objectContaining({ kind: 'draft', target: 'en', text: '解释重试', expectedRoute: 'mymemory' }))
    expect(draft().value).toBe('Explain retries')
    expect(document.activeElement).toBe(draft())
    await click(button('View original'))
    expect(host.textContent).toContain('解释重试')
    await act(async () => { draft().dispatchEvent(new KeyboardEvent('keydown', { key: 'z', ctrlKey: true, bubbles: true })) })
    expect(draft().value).toBe('解释重试')
  })
  it('supports polishing with the selected model only, no implicit paid request on free', async () => {
    await render(h(Draft))
    await openWritingOptions()
    await click([...document.querySelectorAll('button')].find((el) => el.textContent?.includes('Polish and translate'))!)
    expect(translate).not.toHaveBeenCalled()
    expect(document.querySelector('form[role=dialog]')).not.toBeNull()
    await click(button('Cancel'))
    await act(async () => emitRendererSettingsChanged(settings(llm)))
    await openWritingOptions()
    await click([...document.querySelectorAll('button')].find((el) => el.textContent?.includes('Polish and translate'))!)
    expect(translate).toHaveBeenCalledWith(expect.objectContaining({ kind: 'polish', expectedRoute: translationRoute(llm) }))
  })
  it.each(['cancel', 'cancel-icon', 'switch', 'thread', 'edit'])('discards a late draft after %s', async (change) => {
    let finish!: (r: ChatTranslationResult) => void
    translate.mockImplementationOnce(() => new Promise((resolve) => { finish = resolve }))
    await render(h(Draft))
    await act(async () => { draft().dispatchEvent(new KeyboardEvent('keydown', { key: 'e', altKey: true, metaKey: true, bubbles: true })) })
    expect(draft().readOnly).toBe(true)
    expect(trigger().textContent).toBe('')
    expect(trigger().ariaLabel).toBe('Cancel')
    if (change === 'cancel-icon') {
      await act(async () => { trigger().dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, button: 2 })) })
      expect(writingOptions()).toBeNull()
      await click(trigger())
    }
    if (change === 'switch') await act(async () => emitRendererSettingsChanged(settings(llm)))
    if (change === 'cancel') await act(async () => { draft().dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })) })
    if (change === 'thread') await render(h(Draft, { thread: 'b' }))
    if (change === 'edit') await click(host.querySelector('#edit')!)
    await act(async () => finish({ ok: true, text: 'Late' }))
    if (change !== 'edit') expect(cancel).toHaveBeenCalledWith({ requestId: translate.mock.calls[0][0].requestId })
    expect(draft().value).toBe(change === 'edit' ? '更新后的草稿' : '解释重试')
    expect(draft().readOnly).toBe(false)
  })
  it('keeps the draft on failure and only retries on request', async () => {
    translate.mockResolvedValueOnce({ ok: false, code: 'quota' })
    await render(h(Draft)); await click(trigger())
    expect(draft().value).toBe('解释重试')
    expect(host.textContent).toContain('Free quota')
    expect(translate).toHaveBeenCalledTimes(1)
    await click(button('Retry'))
    expect(draft().value).toBe('Explain retries')
  })
})

describe('reading without modifying the source', () => {
  it.each(['mymemory', 'llm'])('word and sentence via %s: only LLM gets context', async (backend) => {
    config = backend === 'llm' ? llm : free
    await render(h(Reader)); await selectJitter()
    expect(translate).not.toHaveBeenCalled()
    await click(button('Translate'))
    const lookup = translate.mock.calls[0][0]
    expect(lookup.text).toBe('jitter')
    expect(lookup.context).toBe(backend === 'llm' ? 'Retry with jitter.' : undefined)
    await click(button('Translate sentence'))
    expect(translate.mock.calls[1][0].text).toBe('Retry with jitter.')
    expect(translate.mock.calls[1][0].context).toBeUndefined()
    await click(button('Translate entire reply'))
    expect(host.querySelectorAll('[data-reading-output]')).toHaveLength(2)
    expect(host.querySelector('pre')!.textContent).toBe('private(code)')
  })
  it('shows the contextual word meaning but only copies the translation', async () => {
    config = llm
    translate.mockResolvedValueOnce({ ok: true, text: '抖动', partOfSpeech: 'n.', explanation: '重试前的随机等待。' })
    await render(h(Reader)); await selectJitter(); await click(button('Translate'))
    const card = document.querySelector('[data-selection-translation]')!
    expect(card.getAttribute('data-selection-translation')).toBe('word')
    expect(card.textContent).toContain('n.')
    expect(card.textContent).toContain('重试前的随机等待。')
    await click(button('Copy translation'))
    expect(clipboard).toHaveBeenCalledWith('抖动')
    translate.mockResolvedValueOnce({ ok: true, text: '使用随机抖动重试。' })
    await click(button('Translate sentence'))
    expect(card.getAttribute('data-selection-translation')).toBe('sentence')
    expect(card.textContent).not.toContain('重试前的随机等待。')
    expect(card.querySelector('strong')?.textContent).toBe('抖动')
    await click(button('Copy translation'))
    expect(clipboard).toHaveBeenLastCalledWith('使用随机抖动重试。')
  })
  it('keeps quote actions available in auto-selection mode, and closes on Esc', async () => {
    config = { ...free, autoSelection: true }
    await render(h(Reader)); await selectJitter()
    expect(translate).toHaveBeenCalledTimes(1)
    expect(document.querySelector('[data-message-quote-action="reply"]')).not.toBeNull()
    await act(async () => { window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' })) })
    expect(document.querySelector('[data-message-selection-toolbar]')).toBeNull()
  })
  it('handles partially failed replies; reuses successful paragraphs, copies translations only and collapses', async () => {
    translate.mockResolvedValueOnce({ ok: true, text: '第一段' }).mockResolvedValueOnce({ ok: false, code: 'failed' })
      .mockResolvedValueOnce({ ok: true, text: '第二段' })
    await render(h(Reader))
    await click(button('Bilingual'))
    expect(translate.mock.calls.map(([request]) => request.text)).toEqual(['Retry with jitter. Keep a delay.', 'Try `x()` next.'])
    await click(button('Retry'))
    expect(translate).toHaveBeenCalledTimes(3)
    await click(button('Copy translation'))
    expect(clipboard).toHaveBeenCalledWith('第一段\n\n第二段')
    await click(button('Hide translation'))
    expect(host.querySelectorAll('[data-reading-output]')).toHaveLength(0)
    expect(host.querySelector('#sentence-past')?.textContent).toBe('Retry with jitter. Keep a delay.')
  })
  it('changes the reading language from the menu without translating history or carrying over automatic mode', async () => {
    await render(h(Reader))
    await click(button('Bilingual'))
    expect(host.querySelectorAll('[data-reading-output]')).toHaveLength(2)
    await click(button('Bilingual options'))
    await click(document.querySelector<HTMLButtonElement>('button[role=switch]')!)
    await click(button('Bilingual options'))
    save.mockResolvedValueOnce(settings({ ...free, readingLanguage: 'en' }))
    await choose(document.querySelector('select')!, 'en')
    expect(save).toHaveBeenCalledWith({ agents: { kun: { chatTranslation: { readingLanguage: 'en' } } } })
    expect(host.querySelectorAll('[data-reading-output]')).toHaveLength(0)
    await click(button('Bilingual options'))
    expect(document.querySelector('select')?.value).toBe('en')
    expect(document.querySelector('button[role=switch]')?.getAttribute('aria-checked')).toBe('false')
    expect(translate).toHaveBeenCalledTimes(2)
  })
  it('shows a failed language save in place and keeps the active language and translation', async () => {
    await render(h(Reader)); await click(button('Bilingual')); await click(button('Bilingual options'))
    save.mockRejectedValueOnce(new Error('Unavailable'))
    await choose(document.querySelector('select')!, 'en')
    expect(document.querySelector('[role=alert]')?.textContent).toContain('Could not save')
    expect(document.querySelector('select')?.value).toBe('zh')
    expect(host.querySelectorAll('[data-reading-output]')).toHaveLength(2)
    expect(translate).toHaveBeenCalledTimes(2)
  })
  it('only auto-translates a newly settled live turn and resets on thread change', async () => {
    await render(h(Reader)); await click(button('Bilingual options'))
    await click(document.querySelector<HTMLButtonElement>('button[role=switch]')!)
    await render(h(Reader, { live: 'new' }))
    expect(translate).not.toHaveBeenCalled()
    await render(h(Reader, { done: true }))
    expect(translate).toHaveBeenCalledTimes(2)
    expect(host.querySelector('#sentence-past [data-reading-output]')).toBeNull()
    expect(host.querySelector('#sentence-new [data-reading-output]')).not.toBeNull()
    await render(h(Reader, { thread: 'other', live: 'new' }))
    await render(h(Reader, { thread: 'other', done: true }))
    expect(translate).toHaveBeenCalledTimes(2)
    expect(host.querySelector('[data-reading-output]')).toBeNull()
  })
  it('only translates a hovered paragraph with the modifier and closes on Esc', async () => {
    config = { ...free, hoverParagraph: true }
    await render(h(Reader))
    await act(async () => {
      host.querySelector('p')?.dispatchEvent(new MouseEvent('mousemove', { altKey: true, bubbles: true }))
      await new Promise((resolve) => setTimeout(resolve, 320))
    })
    expect(translate).toHaveBeenCalledTimes(1)
    expect(host.querySelector('[data-reading-output]')).not.toBeNull()
    await act(async () => { window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' })) })
    expect(host.querySelector('[data-reading-output]')).toBeNull()
  })
  it('skips code, UI and nested duplicates, and filters already-localized paragraphs', () => {
    host.innerHTML = '<p>中文 API 文档</p><pre><code>secret</code></pre><li>Read <code>x</code><ul><li>Next</li></ul></li><p>Text<button>Ignore</button><span data-reading-output>译文</span></p>'
    expect(readingParagraphs(host, 'zh', true).map((x) => x.text)).toEqual(['Read `x`', 'Next', 'Text'])
  })
})


it('renders bilingual Markdown on the desktop timeline after a live reply completes, keeping original code and history intact', async () => {
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} unobserve() {} })
  vi.stubGlobal('IntersectionObserver', class { observe() {} disconnect() {} unobserve() {} })
  await prepareAssistantMarkdownRenderer()
  useChatStore.setState({ threadLoadingId: null, busy: false, busyUnconfirmed: false, currentTurnId: null })
  const timeline = (blocks: ChatBlock[]) => render(h(MessageTimeline, {
    blocks, liveReasoning: '', live: '', activeThreadId: 'thread', runtimeConnection: 'ready',
    onRetryConnection: vi.fn(), onOpenSettings: vi.fn(), messageSelectionToolbar: true
  }))
  const past: ChatBlock = { kind: 'assistant', id: 'past', turnId: 't1', text: 'Hello.' }
  const user: ChatBlock = { kind: 'user', id: 'u', turnId: 't2', text: 'Please help' }
  const answer: ChatBlock = { kind: 'assistant', id: 'final', turnId: 't2', text: 'Hello **again**.\n\n```js\nprivateCode()\n```\n\nNow try `fetch()`.' }
  await timeline([past])
  await click(button('Bilingual options'))
  await click(document.querySelector<HTMLButtonElement>('button[role=switch]')!)
  await act(async () => useChatStore.setState({ busy: true, currentTurnId: 't2', currentTurnUserId: 'u' }))
  await timeline([past, user, answer])
  expect(translate).not.toHaveBeenCalled()
  await act(async () => useChatStore.setState({ busy: false, currentTurnId: null, currentTurnUserId: null }))
  expect(translate.mock.calls.map(([req]) => req.text)).toEqual(['Hello again.', 'Now try `fetch()`.'])
  const bubble = host.querySelector('[data-timeline-block-id="final"]')!
  expect(bubble.querySelectorAll('[data-reading-output]')).toHaveLength(2)
  const emphasis = bubble.querySelector('[data-streamdown="strong"]')
  expect(emphasis?.textContent).toBe('again')
  await click(button('Hide translation'))
  expect(bubble.querySelector('[data-reading-output]')).toBeNull()
  expect(bubble.querySelector('[data-streamdown="strong"]')).toBe(emphasis)
  expect(bubble.textContent).toContain('privateCode()')
  expect(translate).toHaveBeenCalledTimes(2)
})
