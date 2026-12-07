import { describe, expect, it } from 'vitest'
import { storageWarning, storageWarningText } from './manager-storage-warning'

describe('Manager storage warning', () => {
  it('warns before exhaustion and rearms only after enough space is available', () => {
    const gb = 1024 ** 3
    expect(storageWarning(gb, undefined)).toBe('low')
    expect(storageWarning(2.5 * gb, undefined, 'low')).toBe('low')
    expect(storageWarning(3 * gb, { state: 'healthy' }, 'low')).toBeUndefined()
    expect(storageWarningText('low', true, gb)).toContain('1.0 GiB')
  })

  it('prioritizes an actual write failure and preserves it through an unavailable probe', () => {
    expect(storageWarning(0, { state: 'degraded', errorCode: 'ENOSPC' }, 'low')).toBe('full')
    expect(storageWarning(undefined, { state: 'degraded', errorCode: 'EDQUOT' })).toBe('full')
    expect(storageWarning(0, { state: 'degraded', errorCode: 'EIO' })).toBe('write')
    expect(storageWarning(undefined, undefined, 'full')).toBe('full')
    expect(storageWarning(5e9, { state: 'healthy' }, 'full')).toBeUndefined()
  })
})
