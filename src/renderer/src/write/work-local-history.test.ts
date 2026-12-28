import { expect, it, vi } from 'vitest'
import { nextHistory, snapshotWorkText, type WorkSnapshot } from './work-local-history'

it('keeps the original baseline during an editing burst, but backs up before explicit restoration', () => {
  const rows = nextHistory([], 'a', 'original', 0, false)
  expect(nextHistory(rows, 'a', 'edit', 119999, false)).toBe(rows)
  expect(nextHistory(rows, 'a', 'edit', 120000, false)[0].content).toBe('edit')
  expect(nextHistory(rows, 'a', 'original', 120001, true)).toBe(rows)
  expect(nextHistory(rows, 'a', 'unsaved', 100, true).map((r) => r.content)).toEqual(['unsaved', 'original'])
  expect(nextHistory(rows, 'a', 'x'.repeat(500001), 100, true)).toBe(rows)
})

it('prunes oldest snapshots by file and global limits', () => {
  let rows: WorkSnapshot[] = []
  for (let n = 0; n < 23; n++) rows = nextHistory(rows, 'a', String(n), n, true)
  expect(rows).toHaveLength(20)
  expect(rows.at(-1)?.content).toBe('3')
  for (let n = 0; n < 50; n++) rows = nextHistory(rows, 'file' + n, 'old', n, true)
  expect(rows).toHaveLength(40)
  expect(rows[0].key).toBe('file49')
})

it('cannot promise a backup when history is unavailable', async () => {
  vi.stubGlobal('indexedDB', undefined)
  try {
    await expect(snapshotWorkText('/repo', '/repo/doc.md', 'important', true)).rejects.toThrow()
    await expect(snapshotWorkText('/repo', '/repo/doc.md', 'background')).resolves.toBeUndefined()
  } finally { vi.unstubAllGlobals() }
})
