import type { ThreadRecord, ThreadSummary } from '../contracts/threads.js'
import type { Turn } from '../contracts/turns.js'
import { threadStatusForRecord } from '../domain/queue-execution-state.js'

export function matchesThreadSearch(thread: ThreadSummary, query: string): boolean {
  return [
    thread.id, thread.title, thread.workspace, thread.model, thread.mode,
    thread.forkedFromTitle, thread.forkedFromThreadId
  ].some((value) => value?.toLowerCase().includes(query))
}

export function threadStatusFromTurns(
  turns: Turn[],
  queueState?: Pick<ThreadRecord, 'queueControl' | 'queueResumeSourceTurnId'>
): 'idle' | 'running' {
  return threadStatusForRecord({
    status: 'idle',
    turns,
    queueControl: queueState?.queueControl,
    queueResumeSourceTurnId: queueState?.queueResumeSourceTurnId
  }) === 'running'
    ? 'running'
    : 'idle'
}
