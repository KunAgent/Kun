import { describe, expect, it } from 'vitest'
import { settingsPatchSchema } from './app-ipc-schemas'

describe('app-ipc-schemas runtime tuning', () => {
  it('validates ChatGPT transport selection at the settings boundary', () => {
    const patch = (codexTransport: string) => ({ agents: { kun: { runtimeTuning: { codexTransport } } } })
    expect(settingsPatchSchema.parse(patch('auto'))).toMatchObject(patch('auto'))
    expect(settingsPatchSchema.parse(patch('websocket'))).toMatchObject(patch('websocket'))
    expect(settingsPatchSchema.safeParse(patch('invalid')).success).toBe(false)
  })

  it('accepts a configurable stream idle timeout in runtime tuning patches', () => {
    const payload = settingsPatchSchema.parse({
      agents: {
        kun: {
          runtimeTuning: {
            streamIdleTimeoutMs: 300000
          }
        }
      }
    })

    expect(payload.agents?.kun?.runtimeTuning?.streamIdleTimeoutMs).toBe(300000)
  })

  it('accepts a configurable maximum turn duration in runtime tuning patches', () => {
    const payload = settingsPatchSchema.parse({
      agents: {
        kun: {
          runtimeTuning: {
            maxWallTimeMs: 7_200_000
          }
        }
      }
    })

    expect(payload.agents?.kun?.runtimeTuning?.maxWallTimeMs).toBe(7_200_000)
  })

  it('accepts the maximum concurrent turns cap in runtime tuning patches', () => {
    const payload = settingsPatchSchema.parse({
      agents: {
        kun: {
          runtimeTuning: {
            maxConcurrentTurns: 256
          }
        }
      }
    })

    expect(payload.agents?.kun?.runtimeTuning?.maxConcurrentTurns).toBe(256)
  })

  it('rejects an out-of-range maximum turn duration', () => {
    expect(() =>
      settingsPatchSchema.parse({
        agents: { kun: { runtimeTuning: { maxWallTimeMs: 86_400_001 } } }
      })
    ).toThrow()
  })

  it('rejects an out-of-range maximum concurrent turns cap', () => {
    expect(() =>
      settingsPatchSchema.parse({
        agents: { kun: { runtimeTuning: { maxConcurrentTurns: 257 } } }
      })
    ).toThrow()
  })

  it('rejects an out-of-range stream idle timeout', () => {
    expect(() =>
      settingsPatchSchema.parse({
        agents: { kun: { runtimeTuning: { streamIdleTimeoutMs: -1 } } }
      })
    ).toThrow()
  })
})
