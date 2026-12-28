import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  clearCursorCheckpointState, loadCursorCheckpoint, persistCursorCheckpoint, resetCursorCheckpointState
} from './file-session-cursor-checkpoint.js'
import { FileSessionStore } from './file-session-store.js'

vi.mock('node:fs/promises', async (importOriginal) => {
  const fs = await importOriginal<typeof import('node:fs/promises')>()
  return { ...fs, readFile: vi.fn(fs.readFile) }
})

let root: string
beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'kun-cursor-'))
})
afterEach(async () => {
  resetCursorCheckpointState()
  vi.mocked(readFile).mockReset()
  await rm(root, { recursive: true, force: true })
})

describe('streaming cursor checkpoints', () => {
  it('probes an absent cursor once while durable appends keep advancing highestSeq', async () => {
    const store = new FileSessionStore({ dataDir: root })
    const threadId = 'thread-stream'
    const timestamp = '2026-09-01T00:00:00.000Z'
    const path = join(root, 'threads', threadId, 'events.cursor')
    try {
      for (let seq = 1; seq <= 32; seq++) {
        expect(await store.highestSeq(threadId)).toBe(seq - 1)
        await store.appendEvent(threadId, { kind: 'heartbeat', seq, threadId, timestamp })
      }
      expect(vi.mocked(readFile).mock.calls.filter(([file]) => file === path)).toHaveLength(1)
      await store.appendEvent(threadId, {
        kind: 'cursor_checkpoint', transientKind: 'item_updated', seq: 33, threadId, timestamp
      })
      expect(await store.highestSeq(threadId)).toBe(33)
      store.clearThreadMemory(threadId)
      expect(await store.highestSeq(threadId)).toBe(33)
      expect((await store.loadEventsSince(threadId, 0)).map(event => event.seq))
        .toEqual(Array.from({ length: 32 }, (_, i) => i + 1))
    } finally {
      await store.close()
    }
  })

  it('shares cold reads but does not let a late miss mask a committed checkpoint', async () => {
    let reject!: (error: Error) => void
    vi.mocked(readFile).mockImplementationOnce(() => new Promise<never>((_, fail) => { reject = fail }))
    const pending = [loadCursorCheckpoint(root), loadCursorCheckpoint(root)]
    await persistCursorCheckpoint(root, 17)
    reject(Object.assign(new Error('missing'), { code: 'ENOENT' }))
    expect(await Promise.all(pending)).toEqual([17, 17])
    expect(await loadCursorCheckpoint(root)).toBe(17)
    expect(readFile).toHaveBeenCalledTimes(1)
  })

  it('does not repopulate a cleared thread from a late read', async () => {
    let finish!: (contents: string) => void
    vi.mocked(readFile).mockImplementationOnce(() => new Promise<string>(resolve => { finish = resolve }))
    const stale = loadCursorCheckpoint(root)
    clearCursorCheckpointState(root)
    await writeFile(join(root, 'events.cursor'), '4\n')
    expect(await loadCursorCheckpoint(root)).toBe(4)
    finish('80\n')
    await stale
    expect(await loadCursorCheckpoint(root)).toBe(4)
    expect(readFile).toHaveBeenCalledTimes(2)
  })

  it('retries I/O failures and drops cached reads on thread clear and memory reset', async () => {
    const path = join(root, 'events.cursor')
    await writeFile(path, '7\n9\n')
    vi.mocked(readFile).mockRejectedValueOnce(Object.assign(new Error('busy'), { code: 'EIO' }))
    expect(await loadCursorCheckpoint(root)).toBe(0)
    expect(await loadCursorCheckpoint(root)).toBe(9)
    expect(await loadCursorCheckpoint(root)).toBe(9)
    expect(readFile).toHaveBeenCalledTimes(2)
    clearCursorCheckpointState(root)
    await rm(path)
    expect(await loadCursorCheckpoint(root)).toBe(0)
    resetCursorCheckpointState()
    await writeFile(path, '24\n')
    expect(await loadCursorCheckpoint(root)).toBe(24)
  })
})
