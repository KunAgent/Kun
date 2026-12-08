import { describe, expect, it } from 'vitest'
import { asRecord, errorMessage, isRecord } from './value-utils.js'

describe('value-utils', () => {
  it('narrows plain records and rejects primitives, null, and arrays', () => {
    expect(isRecord({ a: 1 })).toBe(true)
    expect(isRecord({})).toBe(true)
    expect(isRecord(null)).toBe(false)
    expect(isRecord(undefined)).toBe(false)
    expect(isRecord([])).toBe(false)
    expect(isRecord('str')).toBe(false)
    expect(isRecord(42)).toBe(false)

    expect(asRecord({ ok: true })).toEqual({ ok: true })
    expect(asRecord(null)).toBeUndefined()
    expect(asRecord(['x'])).toBeUndefined()
  })

  it('formats error values consistently', () => {
    expect(errorMessage(new Error('boom'))).toBe('boom')
    expect(errorMessage('plain')).toBe('plain')
    expect(errorMessage(404)).toBe('404')
  })
})
