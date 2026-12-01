import { describe, expect, it, vi } from 'vitest'
import { dayWriteGuard, writeNoteDayChange } from './day-write'

describe('day write guard', () => {
  it('blocks writes while the draft is not clean', () => {
    expect(dayWriteGuard({ pageStatus: 'saved' })).toBe('ok')
    expect(dayWriteGuard({ pageStatus: 'saving' })).toBe('dirty')
    expect(dayWriteGuard({ pageStatus: 'error' })).toBe('dirty')
    expect(dayWriteGuard({ pending: true })).toBe('dirty')
    expect(dayWriteGuard({ pageStatus: 'conflict' })).toBe('conflict')
    expect(dayWriteGuard({ identityMismatch: true })).toBe('identity-mismatch')
  })
})

describe('writeNoteDayChange', () => {
  it('skips the save when the change is a no-op', async () => {
    const save = vi.fn(async () => ({ status: 'saved' as const }))
    await expect(writeNoteDayChange({ markdown: '- [ ] A', change: () => null, save }))
      .resolves.toEqual({ result: 'unchanged', markdown: '- [ ] A' })
    expect(save).not.toHaveBeenCalled()
  })

  it('saves through the real compare-and-swap and keeps the saved text', async () => {
    const save = vi.fn(async () => ({ status: 'saved' as const, markdown: '- [x] A\n' }))
    await expect(writeNoteDayChange({
      markdown: '- [ ] A',
      change: markdown => markdown.replace('[ ]', '[x]'),
      save
    })).resolves.toEqual({ result: 'saved', markdown: '- [x] A\n' })
    expect(save).toHaveBeenCalledWith('- [x] A')
  })

  it('reports a conflict or a failure instead of retrying blindly', async () => {
    const conflict = await writeNoteDayChange({
      markdown: '- [ ] A',
      change: () => '- [x] A',
      save: async () => ({ status: 'conflict' as const })
    })
    expect(conflict).toEqual({ result: 'conflict', markdown: '- [ ] A' })

    const failed = await writeNoteDayChange({
      markdown: '- [ ] A',
      change: () => '- [x] A',
      save: async () => { throw new Error('ipc down') }
    })
    expect(failed).toEqual({ result: 'failed', markdown: '- [ ] A' })
  })
})
