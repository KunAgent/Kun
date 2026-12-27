import { describe, expect, it } from 'vitest'
import type { HistoryPage } from './history-reference-api'
import { updatePreviewWindow, visiblePreviewPage } from './preview-window'

const page = (n: number, itemBytes = 5000): HistoryPage => ({
  hasMore: true, nextCursor: `before-${n}`, status: 'available', warnings: [], itemBytes,
  turns: [{ id: `turn-${n}`, threadId: 'preview', status: 'completed', prompt: '', createdAt: '2026-01-01T00:00:00Z', items: [] }]
})

describe('local history preview window', () => {
  it('evicts page bodies and can page back to the latest, including its undefined cursor', () => {
    let window = updatePreviewWindow(undefined, page(0))
    for (let i = 1; i < 100; i++) {
      window = updatePreviewWindow(window, page(i), visiblePreviewPage(window).nextCursor, 'earlier')
      expect(window.pages.length).toBeLessThanOrEqual(5)
    }
    expect(visiblePreviewPage(window).turns.map(turn => turn.id)).toEqual(['turn-99', 'turn-98', 'turn-97', 'turn-96', 'turn-95'])
    for (let i = 94; i >= 0; i--) {
      const cursor = window.newer.at(-1)
      expect(cursor).toBe(i === 0 ? undefined : `before-${i - 1}`)
      window = updatePreviewWindow(window, page(i), cursor, 'later')
    }
    expect(window.newer).toEqual([])
    expect(visiblePreviewPage(window).nextCursor).toBe('before-4')
    expect(visiblePreviewPage(window).turns.at(-1)?.id).toBe('turn-0')
  })

  it('also respects the byte budget and discards old cursors on a new session', () => {
    let window = updatePreviewWindow(undefined, page(0, 1500000))
    window = updatePreviewWindow(window, page(1, 1500000), 'before-0', 'earlier')
    expect(window.pages).toHaveLength(1)
    expect(window.newer).toHaveLength(1)
    expect(updatePreviewWindow(window, page(2)).newer).toEqual([])
  })
})
