import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { makeUserItem } from '../../domain/item.js'
import { FileSessionStore } from './file-session-store.js'
import { repairIncompleteEventTail } from './file-session-event-tail.js'
import { repairIncompleteItemTail } from './file-session-item-tail.js'

const fault = vi.hoisted(() => ({
  path: '',
  mode: '' as '' | 'partial' | 'complete' | 'write' | 'sync' | 'read' | 'backup'
}))

vi.mock('node:fs/promises', async (importOriginal) => {
  const fs = await importOriginal<typeof import('node:fs/promises')>()
  const full = () => Object.assign(new Error('disk full'), { code: 'ENOSPC' })
  return {
    ...fs,
    appendFile: async (...args: Parameters<typeof fs.appendFile>) => {
      if (args[0] !== fault.path) return fs.appendFile(...args)
      await fs.appendFile(args[0], fault.mode === 'partial' ? '{"broken":' : args[1], args[2])
      throw full()
    },
    open: async (...args: Parameters<typeof fs.open>) => {
      if (fault.mode === 'backup' && String(args[0]).startsWith(fault.path + '.')) throw full()
      const handle = await fs.open(...args)
      if (args[0] === fault.path && args[1] === 'r+') {
        if (fault.mode === 'write') vi.spyOn(handle, 'write').mockRejectedValueOnce(full())
        if (fault.mode === 'sync') vi.spyOn(handle, 'sync').mockRejectedValueOnce(full())
        if (fault.mode === 'read') vi.spyOn(handle, 'read').mockResolvedValueOnce({ bytesRead: 0, buffer: Buffer.alloc(0) })
      }
      return handle
    }
  }
})

const roots: string[] = []
const threadId = 'thread'
const item = (id: string) => makeUserItem({ id, threadId, turnId: 'turn', text: id })
const event = (seq: number) => ({ kind: 'heartbeat' as const, threadId, seq, timestamp: new Date().toISOString() })

async function directory() {
  const root = await mkdtemp(join(tmpdir(), 'kun-storage-recovery-'))
  roots.push(root)
  return root
}

afterEach(async () => {
  fault.path = ''
  fault.mode = ''
  vi.restoreAllMocks()
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })))
})

describe('storage recovery in the same Manager process', () => {
  it('checks event and item tails again after partially written appends', async () => {
    const root = await directory()
    const store = new FileSessionStore({ dataDir: root })
    await store.appendEvent(threadId, event(1))
    await store.appendItem(threadId, item('first'))
    fault.mode = 'partial'
    fault.path = join(root, 'threads', threadId, 'events.jsonl')
    await expect(store.appendEvent(threadId, event(2))).rejects.toMatchObject({ code: 'ENOSPC' })
    fault.path = join(root, 'threads', threadId, 'messages.jsonl')
    await expect(store.appendItem(threadId, item('lost'))).rejects.toMatchObject({ code: 'ENOSPC' })
    fault.path = ''
    await store.appendEvent(threadId, event(3))
    await store.appendItem(threadId, item('third'))
    await store.close()
    const cold = new FileSessionStore({ dataDir: root })
    expect((await cold.loadEventsSince(threadId, 0)).map((e) => e.seq)).toEqual([1, 3])
    expect((await cold.loadItems(threadId)).map((i) => i.id)).toEqual(['first', 'third'])
    await cold.close()
  })

  it('drops warm item snapshots after an ambiguous append that reached disk', async () => {
    const root = await directory()
    const store = new FileSessionStore({ dataDir: root })
    await store.appendItem(threadId, item('first'))
    const snapshot = await store.loadItemSnapshot(threadId)
    fault.mode = 'complete'
    fault.path = join(root, 'threads', threadId, 'messages.jsonl')
    await expect(store.appendItem(threadId, item('committed'))).rejects.toMatchObject({ code: 'ENOSPC' })
    fault.path = ''
    expect((await store.loadItems(threadId)).map((i) => i.id)).toEqual(['first', 'committed'])
    expect((await store.rewriteItemsIfRevision(threadId, snapshot.revision, snapshot.items)).applied).toBe(false)
    await store.close()
  })

  it('retains the complete binary tail before truncation and leaves it untouched when backup fails', async () => {
    const root = await directory()
    const path = join(root, 'events.jsonl')
    const evidencePath = path + '.evidence'
    const valid = Buffer.from(JSON.stringify(event(1)) + '\n')
    const torn = Buffer.alloc(24 * 1024, 0xff)
    await writeFile(path, Buffer.concat([valid, torn]))
    fault.mode = 'backup'
    fault.path = evidencePath
    await expect(repairIncompleteEventTail({ path, evidencePath })).rejects.toMatchObject({ code: 'ENOSPC' })
    expect(await readFile(path)).toEqual(Buffer.concat([valid, torn]))
    fault.path = ''
    fault.mode = ''
    await repairIncompleteEventTail({ path, evidencePath })
    const evidence = JSON.parse(await readFile(evidencePath, 'utf8')) as {
      backupFile: string; sampleTruncated: boolean
    }
    expect(evidence.sampleTruncated).toBe(true)
    expect(await readFile(join(root, evidence.backupFile))).toEqual(torn)
    expect(await readFile(path)).toEqual(valid)
  })

  it.each(['write', 'sync', 'read'] as const)('keeps valid records when tail repair fails at %s', async (mode) => {
    const root = await directory()
    for (const [name, record, repair] of [
      ['events', event(1), repairIncompleteEventTail],
      ['messages', item('first'), repairIncompleteItemTail]
    ] as const) {
      const path = join(root, name)
      const evidencePath = path + '.evidence'
      await writeFile(path, JSON.stringify(record))
      fault.path = path
      fault.mode = mode
      await expect(repair({ path, evidencePath })).rejects.toThrow()
      expect(JSON.parse(await readFile(path, 'utf8'))).toEqual(record)
      await expect(readFile(evidencePath)).rejects.toMatchObject({ code: 'ENOENT' })
      fault.path = ''
      await repair({ path, evidencePath })
      expect(await readFile(path, 'utf8')).toBe(JSON.stringify(record) + '\n')
    }
  })
})
