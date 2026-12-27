import { open } from 'node:fs/promises'
import { TurnItem } from '../../contracts/items.js'
import { repairIncompleteSessionTail, type SessionTailRepairResult } from './file-session-tail.js'

export type ItemTailRepairResult = SessionTailRepairResult

const UPDATE_TAIL_BYTES = 128 * 1024

/**
 * Tool progress usually updates an item just appended to a large log. Look
 * backwards through complete records under the caller's thread queue. A miss
 * is inconclusive (the item can be older, live-only, or span the boundary).
 */
export async function readRecentItemForUpdate(path: string, itemId: string): Promise<TurnItem | undefined> {
  const handle = await open(path, 'r').catch((error: NodeJS.ErrnoException) => {
    if (error.code !== 'ENOENT') throw error
    return null
  })
  if (!handle) return
  try {
    const { size } = await handle.stat()
    if (size <= UPDATE_TAIL_BYTES) return
    const buffer = Buffer.alloc(UPDATE_TAIL_BYTES)
    const { bytesRead } = await handle.read(buffer, 0, buffer.length, size - buffer.length)
    if (bytesRead !== buffer.length || buffer[bytesRead - 1] !== 0x0a) return
    let end = bytesRead - 1
    while (end > 0) {
      const preceding = buffer.lastIndexOf(0x0a, end - 1)
      if (preceding < 0) return // The first fragment might begin in the middle of a UTF-8 record.
      if (preceding + 1 < end) {
        try {
          // Match the lossless JSON decoding of readLatestItemsFromJsonl.
          const item = JSON.parse(buffer.toString('utf8', preceding + 1, end))
          if (item?.id === itemId) return item
        } catch { return }
      }
      end = preceding
    }
  } finally {
    await handle.close()
  }
}

export async function ensureItemTailReady(input: {
  verified: Set<string>
  threadId: string
  path: string
  evidencePath: string
}): Promise<void> {
  if (input.verified.has(input.threadId)) return
  await repairIncompleteItemTail(input)
  input.verified.add(input.threadId)
}

export async function repairIncompleteItemTail(input: {
  path: string
  evidencePath: string
}): Promise<ItemTailRepairResult> {
  return repairIncompleteSessionTail(input, (value) => TurnItem.safeParse(value).success)
}
