import { expect, it, vi, afterEach } from 'vitest'
import { createSettings } from './prompt-optimization-service.test-support'
import { cancelObservation, observeLesson } from './learning-observer-service'
import { configureRuntimeModelExecutor, type RuntimeModelExecutor } from './runtime-model-requests'
import { getKunRuntimeSettings, mergeKunRuntimeSettings } from '../../shared/app-settings'

const expected = { session: `on:${crypto.randomUUID()}`, providerId: 'provider', model: 'model' }
const input = { requestId: crypto.randomUUID(), request: '让列表滚到下面再取数据', answer: '已改好了', signals: ['IntersectionObserver'], expected }
const lesson = { phrase: '滚到下面', subject: '列表', term: '无限滚动', explanation: '接近列表末尾时加载下一页。', example: '给列表添加无限滚动。' }
function configured() {
  const settings = createSettings({ learningObserver: expected })
  settings.provider.providers.push({ ...settings.provider.providers[0], id: 'provider', name: 'Provider', models: ['model'] })
  return settings
}
let reset: (() => void) | undefined
afterEach(() => { reset?.() })
it('requires scoped consent, including after a route change, and rejects sensitive or unexpected data', async () => {
  const config = getKunRuntimeSettings(configured())
  expect(config.learningObserver).toEqual(expected)
  expect(mergeKunRuntimeSettings(config, { learningObserver: { model: 'other' } }).learningObserver.session).toBe('')
  const execute = vi.fn<RuntimeModelExecutor>()
  reset = configureRuntimeModelExecutor(execute)
  await observeLesson(1, input, async () => createSettings())
  for (const patch of [{ expected: { ...expected, model: 'other' } }, { answer: 'token=abc1234' }, { signals: ['some/path'] }, { path: '/priv' }]) {
    expect(await observeLesson(1, { ...input, ...patch }, async () => configured())).toBeNull()
  }
  expect(execute).not.toHaveBeenCalled()
})
it('only sends bounded content, accepts grounded language and rejects fabricated evidence or extra fields', async () => {
  const good = { ...lesson, evidence: input.signals[0] }
  const execute = vi.fn<RuntimeModelExecutor>()
  reset = configureRuntimeModelExecutor(execute)
  for (const item of [good, {}, { ...good, phrase: '下拉' }, { ...good, evidence: '未出现' }, { ...good, tool: 'run' }, { ...good, example: 'https://example.org' }]) {
    execute.mockResolvedValueOnce({ ok: true, text: JSON.stringify(item) })
    expect(await observeLesson(1, input, async () => configured())).toEqual(item === good ? lesson : null)
  }
  const call = execute.mock.calls[0][0]
  expect(call).toMatchObject({ purpose: 'learning-observer', model: 'model', providerId: 'provider', maxOutputTokens: 480 })
  expect(JSON.parse(call.messages[1].content)).toEqual({ request: input.request, answer: input.answer, signals: input.signals })
})
it('propagates cancellation and discards late replies', async () => {
  reset = configureRuntimeModelExecutor(async (_, options) => {
    cancelObservation(1, input.requestId)
    expect(options?.signal?.aborted).toBe(true)
    return { ok: true, text: JSON.stringify({ ...lesson, evidence: input.signals[0] }) }
  })
  expect(await observeLesson(1, input, async () => configured())).toBeNull()
})
