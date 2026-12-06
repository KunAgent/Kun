import { describe, expect, it } from 'vitest'
import { defaultKunRuntimeSettings, mergeKunRuntimeSettings } from './app-settings'

describe('mergeKunRuntimeSettings runtime tuning', () => {
  it('can switch ChatGPT transport back to observation and preserve unrelated tuning', () => {
    const original = defaultKunRuntimeSettings()
    const trial = mergeKunRuntimeSettings(original, { runtimeTuning: { codexTransport: 'websocket' } })
    expect(trial.runtimeTuning.codexTransport).toBe('websocket')
    const next = mergeKunRuntimeSettings(trial, { runtimeTuning: { codexTransport: 'observe' } })
    expect(next.runtimeTuning).toEqual({ ...original.runtimeTuning, codexTransport: 'observe' })
    expect(mergeKunRuntimeSettings(next, { runtimeTuning: { codexTransport: 'http' } })
      .runtimeTuning.codexTransport).toBe('http')
  })

  it('normalizes the maximum turn duration', () => {
    const current = defaultKunRuntimeSettings()
    expect(current.runtimeTuning.maxWallTimeMs).toBe(86_400_000)

    const set = mergeKunRuntimeSettings(current, {
      runtimeTuning: { maxWallTimeMs: 7_200_000 }
    })
    expect(set.runtimeTuning.maxWallTimeMs).toBe(7_200_000)
    expect(set.runtimeTuning.toolStorm).toEqual(current.runtimeTuning.toolStorm)

    expect(
      mergeKunRuntimeSettings(current, { runtimeTuning: { maxWallTimeMs: 0 } })
        .runtimeTuning.maxWallTimeMs
    ).toBe(86_400_000)
    expect(
      mergeKunRuntimeSettings(current, { runtimeTuning: { maxWallTimeMs: 999_999_999 } })
        .runtimeTuning.maxWallTimeMs
    ).toBe(86_400_000)
  })

  it('normalizes maximum concurrent turns to the supported range', () => {
    const current = defaultKunRuntimeSettings()
    expect(current.runtimeTuning.maxConcurrentTurns).toBe(256)

    expect(
      mergeKunRuntimeSettings(current, { runtimeTuning: { maxConcurrentTurns: 32 } })
        .runtimeTuning.maxConcurrentTurns
    ).toBe(32)
    expect(
      mergeKunRuntimeSettings(current, { runtimeTuning: { maxConcurrentTurns: 0 } })
        .runtimeTuning.maxConcurrentTurns
    ).toBe(256)
    expect(
      mergeKunRuntimeSettings(current, { runtimeTuning: { maxConcurrentTurns: 257 } })
        .runtimeTuning.maxConcurrentTurns
    ).toBe(256)
  })

  it('normalizes the stream idle timeout (0 disables, out-of-range clamps)', () => {
    const current = defaultKunRuntimeSettings()
    expect(current.runtimeTuning.streamIdleTimeoutMs).toBe(450000)

    const set = mergeKunRuntimeSettings(current, {
      runtimeTuning: { streamIdleTimeoutMs: 300000 }
    })
    expect(set.runtimeTuning.streamIdleTimeoutMs).toBe(300000)
    // Other knobs are untouched by a timeout-only patch.
    expect(set.runtimeTuning.toolStorm).toEqual(current.runtimeTuning.toolStorm)

    // 0 means "disabled" and is preserved rather than coerced to the default.
    expect(
      mergeKunRuntimeSettings(current, { runtimeTuning: { streamIdleTimeoutMs: 0 } })
        .runtimeTuning.streamIdleTimeoutMs
    ).toBe(0)

    // Negative falls back to the default; absurdly large clamps to the cap.
    expect(
      mergeKunRuntimeSettings(current, { runtimeTuning: { streamIdleTimeoutMs: -5 } })
        .runtimeTuning.streamIdleTimeoutMs
    ).toBe(450000)
    expect(
      mergeKunRuntimeSettings(current, { runtimeTuning: { streamIdleTimeoutMs: 999_999_999 } })
        .runtimeTuning.streamIdleTimeoutMs
    ).toBe(3_600_000)
  })
})
