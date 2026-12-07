import { RuntimeEvent } from '../../contracts/events.js'
import { repairIncompleteSessionTail, type SessionTailRepairResult } from './file-session-tail.js'

export type EventTailRepairResult = SessionTailRepairResult

export async function ensureEventTailReady(input: {
  verified: Set<string>
  threadId: string
  path: string
  evidencePath: string
}): Promise<void> {
  if (input.verified.has(input.threadId)) return
  await repairIncompleteEventTail(input)
}

export async function repairIncompleteEventTail(input: {
  path: string
  evidencePath: string
}): Promise<EventTailRepairResult> {
  return repairIncompleteSessionTail(input, (value) => RuntimeEvent.safeParse(value).success)
}
