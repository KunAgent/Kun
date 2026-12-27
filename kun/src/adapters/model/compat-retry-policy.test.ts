import { describe, expect, it } from 'vitest'
import {
  exponentialRetryDelayMs,
  normalizeModelRequestRetryConfig,
  parseRetryAfterMs,
  retryDelayMs
} from './compat-retry-policy.js'

describe('compat retry policy', () => {
  it('defaults to ten retries after the initial request', () => {
    expect(normalizeModelRequestRetryConfig(undefined)).toEqual({
      maxAttempts: 10,
      initialDelayMs: 3_000,
      httpStatusCodes: [429, 500, 502, 503, 504]
    })
  })

  it('normalizes limits and retryable statuses', () => {
    expect(normalizeModelRequestRetryConfig({
      maxAttempts: 99,
      initialDelayMs: -5,
      httpStatusCodes: [503, 429, 503, 200]
    })).toEqual({ maxAttempts: 10, initialDelayMs: 0, httpStatusCodes: [429, 503] })
  })

  it('honors numeric and date Retry-After values', () => {
    expect(parseRetryAfterMs('2', 1_000)).toBe(2_000)
    expect(parseRetryAfterMs('Thu, 01 Jan 1970 00:00:03 GMT', 1_000)).toBe(2_000)
  })

  it('caps exponential backoff even after jitter without changing zero delays', () => {
    const { initialDelayMs, maxAttempts } = normalizeModelRequestRetryConfig(undefined)
    const delays = Array.from({ length: maxAttempts }, (_, attempt) =>
      exponentialRetryDelayMs(initialDelayMs, attempt, { random: () => 0.5 })
    )
    expect(delays).toEqual([3_000, 6_000, 12_000, 24_000, 30_000, 30_000, 30_000, 30_000, 30_000, 30_000])
    expect(exponentialRetryDelayMs(0, 9)).toBe(0)
    expect(exponentialRetryDelayMs(29_000, 0, { random: () => 1 })).toBe(30_000)
    expect(exponentialRetryDelayMs(3_000, 9, { random: () => 1 })).toBe(30_000)
    expect(exponentialRetryDelayMs(3_000, 9, { random: () => 0 })).toBe(24_000)
  })

  it('respects a longer configured initial delay without compounding it', () => {
    expect(exponentialRetryDelayMs(60_000, 0, { random: () => 0.5 })).toBe(60_000)
    expect(exponentialRetryDelayMs(60_000, 9, { random: () => 1 })).toBe(60_000)
    expect(exponentialRetryDelayMs(600_000, 9, { random: () => 1 })).toBe(600_000)
  })

  it('keeps Retry-After independent of the 30-second backoff cap', () => {
    const response = new Response('', { status: 503, headers: { 'Retry-After': '90' } })
    expect(retryDelayMs(response, 3_000, 9)).toBe(90_000)
    expect(parseRetryAfterMs('900')).toBe(600_000)
    expect(parseRetryAfterMs('Thu, 01 Jan 1970 00:15:00 GMT', 0)).toBe(600_000)
  })

  it('uses deterministic bounded jitter when Retry-After is absent', () => {
    const response = new Response('', { status: 503 })
    expect(retryDelayMs(response, 100, 1, { random: () => 0 })).toBe(160)
    expect(retryDelayMs(response, 100, 1, { random: () => 1 })).toBe(240)
  })
})
