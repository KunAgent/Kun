import { afterEach, describe, expect, it, vi } from 'vitest'
import { getKunRuntimeSettings, mergeKunRuntimeSettings, type AppSettingsV1 } from '../../shared/app-settings'
import { chatTranslationSettings, translationRoute, type ChatTranslationRequest } from '../../shared/chat-translation'
import { settingsPatchSchema } from '../ipc/app-ipc-schemas'
import { configureRuntimeModelExecutor } from './runtime-model-requests'
import { cancelChatTranslation, translateChat } from './chat-translation-service'
import { maskTranslationText, translationChunks } from './chat-translation-text'

const free = chatTranslationSettings({ backend: 'mymemory' })
const llm = chatTranslationSettings({ backend: 'llm', providerId: 'account-2', model: 'text-a' })
const settings = (chatTranslation = free) => ({ agents: { kun: { chatTranslation } } }) as AppSettingsV1
const request: ChatTranslationRequest = {
  requestId: 'r1', expectedRoute: translationRoute(free), target: 'en', kind: 'draft', text: '你好'
}
const response = (translatedText: string) => Response.json({ responseStatus: 200, responseData: { translatedText } })
let restore: (() => void) | undefined
afterEach(() => { restore?.(); restore = undefined; vi.unstubAllGlobals() })

describe('chat translation', () => {
  it('round trips preferences, starts unselected and rejects credentials or arbitrary endpoints in settings', () => {
    expect(getKunRuntimeSettings({} as AppSettingsV1).chatTranslation.backend).toBe('unset')
    const patch = settingsPatchSchema.parse(settings(llm))
    const initial = getKunRuntimeSettings(patch as AppSettingsV1)
    expect(initial.chatTranslation).toEqual(llm)
    expect(mergeKunRuntimeSettings(initial, { providerId: 'other' }).chatTranslation).toEqual(llm)
    expect(settingsPatchSchema.safeParse(settings({ ...llm, apiKey: 'not-here' } as typeof llm)).success).toBe(false)
    expect(settingsPatchSchema.safeParse(settings({ ...free, url: 'https://example.org' } as typeof free)).success).toBe(false)
  })
  it('changes just the reading language without resetting the shortcut, service or composer settings', () => {
    const initial = getKunRuntimeSettings(settings({ ...llm, draftShortcutKey: 'T', hoverParagraph: true }))
    const patch = settingsPatchSchema.parse({ agents: { kun: { chatTranslation: { readingLanguage: 'en' } } } })
    const chatTranslation = patch.agents?.kun?.chatTranslation
    expect(chatTranslation).toEqual({ readingLanguage: 'en' })
    expect(mergeKunRuntimeSettings(initial, { chatTranslation }).chatTranslation).toEqual({
      ...initial.chatTranslation, readingLanguage: 'en'
    })
  })
  it('does not guess the provider, silently polish for free or follow stale routes', async () => {
    const transport = vi.fn(); vi.stubGlobal('fetch', transport); restore = configureRuntimeModelExecutor(transport)
    expect(await translateChat(1, request, async () => settings(chatTranslationSettings()))).toMatchObject({ code: 'config' })
    expect(await translateChat(1, request, async () => settings(llm))).toMatchObject({ code: 'changed' })
    expect(await translateChat(1, { ...request, kind: 'polish' }, async () => settings())).toMatchObject({ code: 'config' })
    expect(transport).not.toHaveBeenCalled()
  })
  it('masks literals and preserves whitespace without submitting code or context to MyMemory', async () => {
    const fetch = vi.fn(async (url: URL) => {
      expect(url.origin + url.pathname).toBe('https://api.mymemory.translated.net/get')
      expect(url.searchParams.get('langpair')).toBe('zh-CN|en')
      expect(url.searchParams.get('q')).toBe('请解释 KUNREF0X')
      expect([...url.searchParams.keys()]).toEqual(['q', 'langpair'])
      return response('Explain KUNREF0X &amp; more')
    })
    vi.stubGlobal('fetch', fetch)
    const fence = '\n```ts\nconst x = "中文"\n```\n'
    const result = await translateChat(1, { ...request, text: '  请解释 `src/api.ts`  ' + fence, context: 'private' }, async () => settings())
    expect(result).toEqual({ ok: true, text: '  Explain `src/api.ts` & more  ' + fence })
    expect(fetch).toHaveBeenCalledTimes(1)
    const masked = maskTranslationText('用 @hello 查看 src/test.ts 和 https://example.dev/t')
    expect(masked.text).toBe('用 KUNREF0X 查看 KUNREF1X 和 KUNREF2X')
    expect(masked.restore('KUNREF0X KUNREF1X KUNREF0X')).toBeNull()
    expect(masked.restore('missing')).toBeNull()
  })
  it('splits on UTF-8 boundaries without breaking a marker, losing emoji or dropping whitespace', async () => {
    const text = '测'.repeat(165) + 'KUNREF42X' + '中😀文。'.repeat(150) + '\r\nHello!'
    const chunks = translationChunks(text, 500)
    expect(chunks.join('')).toBe(text)
    expect(chunks.some((s) => s.includes('KUNREF42X'))).toBe(true)
    expect(chunks.every((s) => Buffer.byteLength(s) <= 500 && Buffer.from(s).toString() === s)).toBe(true)
    const fetch = vi.fn(async () => response('hello'))
    vi.stubGlobal('fetch', fetch)
    const result = await translateChat(2, { ...request, text: '早'.repeat(180) }, async () => settings())
    expect(result).toEqual({ ok: true, text: 'hellohello' })
    expect(fetch).toHaveBeenCalledTimes(2)
  })
  it('never falls back to the model on quota, malformed response or timeout', async () => {
    const model = vi.fn(); restore = configureRuntimeModelExecutor(model)
    vi.stubGlobal('fetch', vi.fn().mockResolvedValueOnce(Response.json({ quotaFinished: true }))
      .mockResolvedValueOnce(response('MYMEMORY WARNING: QUOTA')).mockResolvedValueOnce(Response.json({}))
      .mockRejectedValueOnce(new Error('sensitive query')))
    for (const code of ['quota', 'quota', 'failed', 'failed']) {
      expect(await translateChat(3, request, async () => settings())).toEqual({ ok: false, code })
    }
    expect(model).not.toHaveBeenCalled()
  })
  it('uses the existing model utility and only the configured connection; selection context is data', async () => {
    const model = vi.fn(async () => ({ ok: true as const, text: '随机抖动' }))
    restore = configureRuntimeModelExecutor(model)
    const network = vi.fn(); vi.stubGlobal('fetch', network)
    const result = await translateChat(4, { ...request, text: 'jitter', kind: 'selection', target: 'zh',
      context: 'Retry with jitter.', expectedRoute: translationRoute(llm) }, async () => settings(llm))
    expect(result).toEqual({ ok: true, text: '随机抖动' })
    expect(model).toHaveBeenCalledWith(expect.objectContaining({ purpose: 'chat-translation', providerId: 'account-2', model: 'text-a',
      messages: [expect.objectContaining({ role: 'system' }), { role: 'user', content: JSON.stringify({ selection: 'jitter', sentence: 'Retry with jitter.' }) }] }), { signal: expect.any(AbortSignal) })
    expect(network).not.toHaveBeenCalled()
  })
  it('reads optional dictionary details from the same model call, without retrying malformed output', async () => {
    const model = vi.fn().mockResolvedValueOnce({ ok: true, text: '```json\n{"translation":"抖动","partOfSpeech":"n.","explanation":"在重试前增加一段随机等待。"}\n```' })
      .mockResolvedValueOnce({ ok: true, text: '{"partOfSpeech":"n."}' })
    restore = configureRuntimeModelExecutor(model)
    const lookup = () => translateChat(4, { ...request, text: 'jitter', kind: 'selection', target: 'zh',
      context: 'Retry with jitter.', expectedRoute: translationRoute(llm) }, async () => settings(llm))
    expect(await lookup()).toEqual({ ok: true, text: '抖动', partOfSpeech: 'n.', explanation: '在重试前增加一段随机等待。' })
    expect(model.mock.calls[0][0].messages[0].content).toContain('partOfSpeech')
    expect(await lookup()).toEqual({ ok: false, code: 'failed' })
    expect(model).toHaveBeenCalledTimes(2)
  })
  it('only sends a sentence with a word lookup, never with an ordinary selection or a draft', async () => {
    const model = vi.fn().mockResolvedValue({ ok: true, text: '重试。' })
    restore = configureRuntimeModelExecutor(model)
    for (const kind of ['selection', 'draft'] as const) {
      await translateChat(4, { ...request, text: 'Try again.', kind, target: 'zh', context: 'Other sentence.',
        expectedRoute: translationRoute(llm) }, async () => settings(llm))
    }
    expect(model.mock.calls.map(([r]) => r.messages[1].content)).toEqual(['Try again.', 'Try again.'])
  })
  it('aborts before settings resolve, scoped to the requesting window', async () => {
    const fetch = vi.fn(async () => response('hello')); vi.stubGlobal('fetch', fetch)
    const pending = translateChat(1, request, async () => settings())
    const other = translateChat(2, request, async () => settings())
    cancelChatTranslation(1, 'r1')
    expect(await pending).toEqual({ ok: false, code: 'cancelled' })
    expect(await other).toEqual({ ok: true, text: 'hello' })
    expect(fetch).toHaveBeenCalledTimes(1)
  })
})
