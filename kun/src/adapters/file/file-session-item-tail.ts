import { TurnItem } from '../../contracts/items.js'
import { repairIncompleteSessionTail, type SessionTailRepairResult } from './file-session-tail.js'

export type ItemTailRepairResult = SessionTailRepairResult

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
