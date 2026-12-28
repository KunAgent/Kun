import { describe, expect, it, vi } from 'vitest'
import type { ThreadRow } from './hybrid-thread-index-mapping.js'
import { summariesFromRows } from './hybrid-thread-list-page.js'

describe('thread list readability batches', () => {
  it('limits file checks and preserves keyset order across batches and stale entries', async () => {
    const rows = Array.from({ length: 21 }, (_, index) => ({ id: 'thread_' + index } as ThreadRow))
    const stale = new Set(['thread_2', 'thread_9'])
    let active = 0
    let peak = 0
    const deleted: string[] = []
    const repaired: string[] = []
    const result = await summariesFromRows({
      async rowHasReadableJsonl(row: ThreadRow) {
        peak = Math.max(peak, ++active)
        await Promise.resolve()
        if (row === rows[0]) await Promise.resolve()
        active--
        return !stale.has(row.id)
      },
      async ensureRowAgentSurface(row: ThreadRow) {
        repaired.push(row.id)
        return row
      },
      deleteIndexRow(id: string) { deleted.push(id) }
    }, rows)
    const expected = rows.map(row => row.id).filter(id => !stale.has(id))
    expect(peak).toBeGreaterThan(1)
    expect(peak).toBeLessThanOrEqual(8)
    expect(deleted).toEqual([...stale])
    expect(repaired).toEqual(expected)
    expect(result.map(summary => summary.id)).toEqual(expected)
  })

  it('propagates a failed probe without treating it as a missing thread', async () => {
    const deleteIndexRow = vi.fn()
    await expect(summariesFromRows({
      async rowHasReadableJsonl() { throw new Error('probe failed') },
      deleteIndexRow
    }, [{ id: 'thread_1' } as ThreadRow])).rejects.toThrow('probe failed')
    expect(deleteIndexRow).not.toHaveBeenCalled()
  })
})
