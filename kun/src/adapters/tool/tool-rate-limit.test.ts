import { describe, expect, it } from 'vitest'
import { isStructuredChildToolOutput, normalizeRateLimitedToolOutput } from './tool-rate-limit.js'

describe('normalizeRateLimitedToolOutput', () => {
  it('does not wrap completed structured tool outputs that merely quote rate-limit text', () => {
    const output = {
      status: 'completed',
      childId: 'child_mxh6liy2_fx5op2',
      launcher: 'fast_context',
      evidencePack: {
        version: 1,
        tasks: [{
          index: 0,
          title: 'Quota adapters',
          query: 'Check rate limit headers and HTTP 429 handling',
          evidence: [{ path: 'src/quota.ts', ranges: [[1, 10]], excerpt: 'if (res.status === 429) throw new Error("quota exceeded")' }],
          uncertainties: []
        }],
        uncertainties: []
      }
    }
    expect(isStructuredChildToolOutput(output)).toBe(true)
    expect(normalizeRateLimitedToolOutput(output)).toEqual({
      output,
      isError: false,
      rateLimited: false
    })
  })

  it('still normalizes genuine rate-limit error payloads with retry-after metadata', () => {
    const raw = { status: 'failed', error: 'HTTP 429 Too Many Requests; retry-after: 30s' }
    expect(normalizeRateLimitedToolOutput(raw)).toEqual({
      output: {
        code: 'rate_limited',
        rate_limited: true,
        error: 'status: failed error: HTTP 429 Too Many Requests; retry-after: 30s',
        retry_after_seconds: 30,
        original: raw
      },
      isError: true,
      rateLimited: true
    })
  })
})
