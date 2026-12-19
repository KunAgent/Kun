// @vitest-environment jsdom
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { AssistantMarkdown } from './AssistantMarkdown'
import { StreamdownAssistant } from './StreamdownAssistant'
import { StreamProseMode } from './stream-prose-mode'
import { useAssistantTextReveal } from './use-assistant-text-reveal'

vi.mock('./use-assistant-text-reveal', () => ({ useAssistantTextReveal: vi.fn() }))
vi.mock('./streaming-text-effect-client', () => ({
  useStreamingTextEffect: () => 'blur-in',
  usePrefersReducedMotion: () => false
}))

let host: HTMLDivElement
let root: Root
const emoji = '👩🏽‍💻'
const visible = `${emoji} [link](https://invalid.test) ![alt](https://invalid.test/image) <img src="x">`
const text = `${visible} buffered`

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  host = document.createElement('div')
  root = createRoot(host)
  const now = performance.now()
  vi.mocked(useAssistantTextReveal).mockImplementation((source, streaming) => streaming
    ? { text: source === text ? visible : emoji, fade: { births: new Map([[0, now]]), fadeFrom: 0, now, fadeMs: 200 } }
    : { text: source, fade: null })
})

afterEach(async () => {
  await act(async () => root.unmount())
  vi.unstubAllGlobals()
  vi.clearAllMocks()
})

it.each(['plainText', 'safeMarkdown'] as const)('paces %s without exposing buffered or active content', async (mode) => {
  const render = (streaming: boolean, decode: boolean) => createElement(AssistantMarkdown, {
    text, streaming, decode, plainText: mode === 'plainText', safeMarkdown: mode === 'safeMarkdown'
  })
  await act(async () => root.render(render(true, false)))
  // The Suspense fallback also paces text. Wait for the actual safe renderer.
  if (mode === 'safeMarkdown') await act(async () => { await vi.dynamicImportSettled() })
  expect(useAssistantTextReveal).toHaveBeenCalledWith(text, true, { unit: 'grapheme' })
  expect(host.querySelector('.ds-stream-char')?.textContent).toBe(emoji)
  expect(host.textContent).not.toContain('buffered')
  expect(host.querySelector('img,a,script,iframe')).toBeNull()
  if (mode === 'safeMarkdown') expect(host.querySelector('.ds-passive-markdown')).not.toBeNull()
  else expect(host.textContent).toBe(visible)

  await act(async () => root.render(render(true, true)))
  expect(host.querySelector('[data-index="0"]')?.textContent).toBe(emoji)
  expect(host.querySelector('.ds-stream-char,img,a')).toBeNull()

  await act(async () => root.render(render(false, true)))
  expect(host.textContent).toContain('buffered')
  expect(host.querySelector('[data-decode],.ds-stream-char,img,a')).toBeNull()
})

it('uses word by default, phrase in long prose and grapheme without blur in process details', async () => {
  const text = `${emoji} prose`
  const reply = (decode = false) => createElement(StreamdownAssistant, { text, streaming: true, decode })
  await act(async () => root.render(reply()))
  expect(useAssistantTextReveal).toHaveBeenLastCalledWith(text, true, { unit: 'word' })
  await act(async () => root.render(createElement(StreamProseMode.Provider, { value: 'phrase' }, reply())))
  expect(useAssistantTextReveal).toHaveBeenLastCalledWith(text, true, { unit: 'phrase' })
  await act(async () => root.render(createElement(StreamProseMode.Provider, { value: 'phrase' }, reply(true))))
  expect(useAssistantTextReveal).toHaveBeenLastCalledWith(text, true, { unit: 'grapheme' })
  expect(host.querySelector('[data-index="0"]')?.textContent).toBe(emoji)
  expect(host.querySelector('.ds-stream-char')).toBeNull()
})
