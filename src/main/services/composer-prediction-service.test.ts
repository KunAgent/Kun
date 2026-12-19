import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  defaultKunRuntimeSettings,
  getModelProviderPreset,
  mergeKunRuntimeSettings,
  modelProviderTokenPlanProfile
} from '../../shared/app-settings'
import type { ComposerPredictionRequest } from '../../shared/kun-gui-api'
import { composerPredictionPayloadSchema } from '../ipc/app-ipc-schemas/runtime'
import { cancelComposerPrediction, predictComposerMessage } from './composer-prediction-service'
import { createSettings } from './prompt-optimization-service.test-support'
import { configureRuntimeModelExecutor, type RuntimeModelExecutor } from './runtime-model-requests'

const request: ComposerPredictionRequest = { requestId: 'request', messages: [
  { role: 'user', text: '先验证 Windows' }, { role: 'assistant', text: 'Windows 通过，手机尚待验证。' }
] }

function configured() {
  const settings = createSettings({ composerPrediction: { enabled: true, providerId: 'provider', model: 'model' } })
  settings.provider.providers.push({ ...settings.provider.providers[0], id: 'provider', name: 'Provider', models: ['model'] })
  return settings
}

afterEach(() => vi.useRealTimers())

describe('composer prediction model utility', () => {
  it('starts off for fresh and legacy installations and preserves settings across partial patches', () => {
    expect(defaultKunRuntimeSettings().composerPrediction).toEqual({ enabled: false, providerId: '', model: '' })
    const previousVersion = createSettings()
    delete (previousVersion.agents.kun as Partial<typeof previousVersion.agents.kun>).composerPrediction
    expect(mergeKunRuntimeSettings(previousVersion.agents.kun, undefined).composerPrediction.enabled).toBe(false)
    const updated = mergeKunRuntimeSettings(configured().agents.kun, { composerPrediction: { enabled: false } })
    expect(updated.composerPrediction).toEqual({ enabled: false, providerId: 'provider', model: 'model' })
    expect(updated.promptOptimization.enabled).toBe(true)
  })

  it('validates the transcript and accepts neither provider overrides nor attachments over IPC', () => {
    expect(composerPredictionPayloadSchema.safeParse(request).success).toBe(true)
    expect(composerPredictionPayloadSchema.safeParse({ ...request, providerId: 'other' }).success).toBe(false)
    expect(composerPredictionPayloadSchema.safeParse({ ...request, messages: [...request.messages].reverse() }).success).toBe(false)
    expect(composerPredictionPayloadSchema.safeParse({ ...request, messages: [
      { role: 'user', text: 'x'.repeat(6000) }, request.messages[1]
    ] }).success).toBe(false)
    expect(composerPredictionPayloadSchema.safeParse({ ...request, messages: [
      { ...request.messages[0], attachments: [] }, request.messages[1]
    ] }).success).toBe(false)
  })

  it('uses only the selected provider/model and limits the request', async () => {
    const execute = vi.fn<RuntimeModelExecutor>(async () => ({ ok: true, text: '  接下来验证手机。\n  ' }))
    const restore = configureRuntimeModelExecutor(execute)
    try {
      expect(await predictComposerMessage(1, request, async () => configured())).toEqual({ suggestion: '接下来验证手机。' })
      expect(execute).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
        purpose: 'composer-prediction', providerId: 'provider', model: 'model', timeoutMs: 15_000, maxOutputTokens: 512
      }), { signal: expect.any(AbortSignal) })
      expect(execute.mock.calls[0][0].messages.at(-1)?.content).toBe(JSON.stringify(request.messages))
      expect(await predictComposerMessage(1, request, async () => createSettings())).toEqual({ suggestion: null })
      const missing = configured()
      missing.provider.providers.pop()
      expect(await predictComposerMessage(1, request, async () => missing)).toEqual({ suggestion: null })
      expect(execute).toHaveBeenCalledTimes(1)
    } finally { restore() }
  })

  it('picks lowest reasoning effort and thinking token budget for MiniMax-M3.1-Flash and disables thinking when supported', async () => {
    const minimax = modelProviderTokenPlanProfile(getModelProviderPreset('minimax')!, 'sk-test')!
    const minimaxSettings = createSettings({
      composerPrediction: { enabled: true, providerId: minimax.id, model: 'MiniMax-M3.1-Flash' }
    })
    minimaxSettings.provider.providers.push(minimax)

    const offCapableSettings = createSettings({
      composerPrediction: { enabled: true, providerId: minimax.id, model: 'MiniMax-M3' }
    })
    offCapableSettings.provider.providers.push(minimax)

    const execute = vi.fn<RuntimeModelExecutor>(async () => ({ ok: true, text: '<think>reasoning</think>\n接下来验证手机。' }))
    const restore = configureRuntimeModelExecutor(execute)
    try {
      expect(await predictComposerMessage(1, request, async () => minimaxSettings)).toEqual({ suggestion: '接下来验证手机。' })
      expect(execute).toHaveBeenNthCalledWith(1, expect.objectContaining({
        providerId: minimax.id,
        model: 'MiniMax-M3.1-Flash',
        reasoningEffort: 'low',
        maxOutputTokens: 1_536,
        timeoutMs: 15_000
      }), { signal: expect.any(AbortSignal) })

      expect(await predictComposerMessage(1, request, async () => offCapableSettings)).toEqual({ suggestion: '接下来验证手机。' })
      expect(execute).toHaveBeenNthCalledWith(2, expect.objectContaining({
        providerId: minimax.id,
        model: 'MiniMax-M3',
        reasoningEffort: 'off',
        maxOutputTokens: 256,
        timeoutMs: 15_000
      }), { signal: expect.any(AbortSignal) })
    } finally { restore() }
  })

  it('rejects unclosed think tags and logs redacted failure diagnostics without message content', async () => {
    const info = vi.fn()
    const error = vi.fn()
    const execute = vi.fn<RuntimeModelExecutor>()
      .mockResolvedValueOnce({ ok: true, text: '<think>unclosed draft' })
      .mockResolvedValueOnce({ ok: false, message: 'Model response stopped before completion (length).' })
    const restore = configureRuntimeModelExecutor(execute)
    try {
      expect(await predictComposerMessage(1, request, async () => configured(), { log: { info, error } })).toEqual({ suggestion: null })
      expect(info).toHaveBeenCalledWith('composer-prediction', 'Composer prediction filtered', expect.objectContaining({
        providerId: 'provider', model: 'model', rawChars: 21
      }))
      expect(JSON.stringify(info.mock.calls)).not.toContain('unclosed draft')
      expect(JSON.stringify(info.mock.calls)).not.toContain('先验证 Windows')

      expect(await predictComposerMessage(1, request, async () => configured(), { log: { info, error } })).toEqual({ suggestion: null })
      expect(error).toHaveBeenCalledWith('composer-prediction', 'Composer prediction failed', expect.objectContaining({
        providerId: 'provider', model: 'model', message: 'Model response stopped before completion (length).'
      }))
    } finally { restore() }
  })

  it('discards late results when the model configuration changes', async () => {
    const restore = configureRuntimeModelExecutor(async () => ({ ok: true, text: 'Next step' }))
    const stale = configured()
    const load = vi.fn().mockResolvedValueOnce(stale).mockResolvedValueOnce(createSettings())
    try {
      expect(await predictComposerMessage(1, request, load)).toEqual({ suggestion: null })
    } finally { restore() }
  })

  it.each(['cancel', 'timeout'] as const)('aborts the runtime request on %s', async (mode) => {
    vi.useFakeTimers()
    let upstreamSignal: AbortSignal | undefined
    const restore = configureRuntimeModelExecutor(async (_, options) => {
      upstreamSignal = options?.signal
      return new Promise((resolve) => upstreamSignal?.addEventListener('abort', () => resolve({ ok: false, message: 'cancelled' })))
    })
    try {
      const pending = predictComposerMessage(1, request, async () => configured())
      await vi.advanceTimersByTimeAsync(0)
      expect(upstreamSignal?.aborted).toBe(false)
      cancelComposerPrediction(2, request.requestId)
      expect(upstreamSignal?.aborted).toBe(false)
      if (mode === 'cancel') cancelComposerPrediction(1, request.requestId)
      else await vi.advanceTimersByTimeAsync(15_000)
      expect(await pending).toEqual({ suggestion: null })
      expect(upstreamSignal?.aborted).toBe(true)
    } finally { restore() }
  })
})
