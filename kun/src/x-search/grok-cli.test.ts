import { describe, expect, it } from 'vitest'
import { grokCliSupportsX } from './grok-cli.js'

describe('X Grok CLI version gate', () => {
  it('accepts stock 1.x builds at or above the minimum and unified 2.x builds', () => {
    expect(grokCliSupportsX('grok 1.0.97')).toBe(true)
    expect(grokCliSupportsX('grok 1.0.116 (d45bc0d81417)')).toBe(true)
    expect(grokCliSupportsX('grok 2.0.25 (d45bc0d81417, public 1.0.116) [unified]')).toBe(true)
  })

  it('rejects builds that are too old or not identified as unified', () => {
    expect(grokCliSupportsX('grok 1.0.96')).toBe(false)
    expect(grokCliSupportsX('grok 2.0.25 (d45bc0d81417)')).toBe(false)
    expect(grokCliSupportsX('not a version')).toBe(false)
  })
})
