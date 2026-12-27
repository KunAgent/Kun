import { memoryInjectionReceipt } from '../memory/memory-injection-receipt.js'
import { memoryRoutineKeys } from '../memory/routine-facts.js'
import { createHash } from 'node:crypto'
import type { ThreadRecord } from '../contracts/threads.js'
import type { RoomRequestState, RoomRuntimeDeps } from '../rooms/room-runtime-types.js'
import { roomBaseContextBudget } from '../rooms/room-context.js'
import { agentStableId } from './agent-identity-service.js'

type FrozenMemory = { originalHash: string; prompt: string; codeProject?: string; participantAgentId: string; memoryIds?: string[] }

export function frozenAgentMemoryId(threadId: string, requestId: string) {
  return agentStableId('agent-memory-input', threadId, requestId)
}

export async function checkFrozenCodeMemory(deps: RoomRuntimeDeps, thread: ThreadRecord, clientRequestId: string,
  frozen?: FrozenMemory) {
  const prior = frozen ?? (await deps.store.get<FrozenMemory>('context',
    frozenAgentMemoryId(thread.id, clientRequestId)))?.value
  if (prior?.memoryIds?.length && !deps.agentMemory?.enabled(prior.participantAgentId)) {
    throw new Error('Agent memory permission changed; start a new request')
  }
  if (!prior?.codeProject) return
  const scope = thread.roomContext
  if (!scope?.participantAgentId || scope.participantAgentId !== prior.participantAgentId ||
    prior.codeProject !== await deps.agentMemory?.authorizedCodeProject(scope.participantAgentId, scope.roomId, thread.workspace)) {
    throw new Error('Code memory permission changed; start a new request')
  }
}

/** Persist the exact selected memory prefix before queue admission; replay never re-retrieves. */
export async function freezeAgentMemoryInput(deps: RoomRuntimeDeps, thread: ThreadRecord,
  clientRequestId: string, prompt: string): Promise<string> {
  const scope = thread.roomContext
  if (!scope?.participantAgentId || !deps.agentMemory) return prompt
  const id = frozenAgentMemoryId(thread.id, clientRequestId)
  const originalHash = createHash('sha256').update(prompt).digest('hex')
  const prior = await deps.store.get<FrozenMemory>('context', id)
  if (prior) {
    if (prior.roomId !== scope.roomId || prior.value.originalHash !== originalHash) throw new Error('memory input identity changed')
    await checkFrozenCodeMemory(deps, thread, clientRequestId, prior.value)
    return prior.value.prompt
  }
  const request = scope.requestId ? await deps.store.get<RoomRequestState>('request', scope.requestId) : null
  const byteBudget = request ? Math.floor(roomBaseContextBudget(deps, request.value) * .25) : 4000
  const task = scope.taskId ? await deps.store.get<import('../rooms/room-runtime-types.js').RoomTaskExecution>('task', scope.taskId) : null
  const handoff = scope.handoffId ? await deps.store.get<import('../contracts/agent-handoffs.js').AgentHandoff>('agent_handoff', scope.handoffId) : null
  const member = request?.value.roomSnapshot.members.find((member) => member.participantAgentId === scope.participantAgentId)
  const repositoryId = request?.value.message.repositoryId ?? task?.value.task.repositoryId ?? handoff?.value.repositoryId ?? member?.defaultRepositoryId
  const memory = request?.value.privateMemoryDisabled ? { records: [], text: '' } : await deps.agentMemory.context(scope.participantAgentId, scope.roomId,
    request?.value.message.body ?? prompt.slice(0, 4096),
    scope.kind === 'conversation' ? thread.workspace :
      request?.value.roomSnapshot.repositories.find((repository) => repository.id === repositoryId)?.canonicalRoot,
    scope.handoffId, Math.min(4000, byteBudget), scope.taskScopedMemory ? scope.taskId : undefined)
  const combined = prompt + (memory.text ? '\n' + memory.text : '')
  await deps.store.commit({ requestId: id,
    checks: [{ kind: 'context', id, expectedRevision: null }],
    puts: [{ kind: 'context', id, roomId: scope.roomId, value: { id, roomId: scope.roomId,
      rootRequestId: scope.rootRequestId, memberId: scope.memberId, participantAgentId: scope.participantAgentId,
      codeProject: memory.records.find((record) => record.agentContext?.codeProject)?.agentContext?.codeProject,
      originalHash, prompt: combined, memoryReceipt: memoryInjectionReceipt(memory.records, memory.text), memoryIds: memory.records.map((record) => record.id),
      memoryBytes: Buffer.byteLength(memory.text), routineFactKeys: memory.records.flatMap(memoryRoutineKeys) } }] })
  return combined
}
