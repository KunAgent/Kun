import { open } from 'node:fs/promises'
import { HarnessSessionStateEvent, type RuntimeEvent } from '../../contracts/events.js'

const CHUNK_BYTES = 64 * 1024
const MAX_RECORD_BYTES = 4 * 1024 * 1024
const KIND = Buffer.from('"harness_session_state"')

function mergeOlder(
  newest: HarnessSessionStateEvent,
  older: HarnessSessionStateEvent
): HarnessSessionStateEvent {
  return {
    ...newest,
    ...(newest.commands === undefined && older.commands !== undefined ? { commands: older.commands } : {}),
    ...(newest.currentModeId === undefined && older.currentModeId !== undefined ? { currentModeId: older.currentModeId } : {}),
    ...(newest.configOptions === undefined && older.configOptions !== undefined ? { configOptions: older.configOptions } : {}),
    ...(newest.agents === undefined && older.agents !== undefined ? { agents: older.agents } : {}),
    ...(newest.settings === undefined && older.settings !== undefined ? { settings: older.settings } : {})
  }
}

function isComplete(state: HarnessSessionStateEvent): boolean {
  return (
    state.commands !== undefined &&
    state.currentModeId !== undefined &&
    state.configOptions !== undefined &&
    state.agents !== undefined &&
    state.settings !== undefined
  )
}

/** Merge newest-first `harness_session_state` snapshots belonging to the thread's latest active harness. */
export function mergeLatestHarnessSessionState(
  events: readonly RuntimeEvent[],
  threadId: string,
  maxSeq: number
): HarnessSessionStateEvent | null {
  let merged: HarnessSessionStateEvent | null = null
  for (let index = events.length - 1; index >= 0; index -= 1) {
    const event = events[index]!
    if (event.kind !== 'harness_session_state' || event.threadId !== threadId || event.child || event.seq > maxSeq) {
      continue
    }
    if (!merged) {
      merged = event
    } else if (event.harnessId !== merged.harnessId) {
      break
    } else {
      merged = mergeOlder(merged, event)
    }
    if (isComplete(merged)) break
  }
  return merged
}

/** Read newest-first from `events.jsonl` without materializing the full conversation log. */
export async function readLatestHarnessSessionState(
  path: string,
  threadId: string,
  maxSeq: number
): Promise<HarnessSessionStateEvent | null> {
  const handle = await open(path, 'r').catch((error: NodeJS.ErrnoException) => {
    if (error.code === 'ENOENT') return null
    throw error
  })
  if (!handle) return null
  try {
    const info = await handle.stat()
    if (!info.isFile()) return null
    let end = info.size
    let carry = Buffer.alloc(0)
    // A JSONL record is committed only after its newline. Ignore the torn tail.
    let skipping = true
    let merged: HarnessSessionStateEvent | null = null
    const accept = (bytes: Buffer): boolean => {
      if (!bytes.includes(KIND)) return false
      try {
        const parsed = HarnessSessionStateEvent.safeParse(JSON.parse(bytes.toString('utf8')))
        if (!parsed.success || parsed.data.threadId !== threadId || parsed.data.child || parsed.data.seq > maxSeq) {
          return false
        }
        if (!merged) {
          merged = parsed.data
          return isComplete(merged)
        }
        if (parsed.data.harnessId !== merged.harnessId) return true
        merged = mergeOlder(merged, parsed.data)
        return isComplete(merged)
      } catch {
        return false
      }
    }
    while (end > 0) {
      const start = Math.max(0, end - CHUNK_BYTES)
      const chunk = Buffer.alloc(end - start)
      const { bytesRead } = await handle.read(chunk, 0, chunk.length, start)
      if (bytesRead !== chunk.length) return merged
      let boundary = chunk.length
      for (let index = chunk.lastIndexOf(0x0a); index >= 0; index = index === 0 ? -1 : chunk.lastIndexOf(0x0a, index - 1)) {
        const fragment = chunk.subarray(index + 1, boundary)
        if (!skipping && fragment.length + carry.length <= MAX_RECORD_BYTES) {
          if (accept(Buffer.concat([fragment, carry]))) return merged
        }
        carry = Buffer.alloc(0)
        skipping = false
        boundary = index
      }
      if (!skipping) {
        if (boundary + carry.length > MAX_RECORD_BYTES) {
          skipping = true
          carry = Buffer.alloc(0)
        } else {
          carry = Buffer.concat([chunk.subarray(0, boundary), carry])
        }
      }
      end = start
    }
    if (!skipping) accept(carry)
    return merged
  } finally {
    await handle.close()
  }
}
