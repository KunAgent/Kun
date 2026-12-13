import { queueRevision, requirePolicyRevision, PolicyMutationRejected } from '../domain/remote-policy-revision.js'
import { createHash } from 'node:crypto'
import type { TurnService } from './turn-service-core.js'
import { TurnConflictError } from './turn-service-core.js'
import { resolveTurnHarness } from '../harness/resolve-turn-harness.js'
import { providerModule } from '../harness/providers/registry.js'
import type { ThreadRecord } from '../contracts/threads.js'
import type { SteeringEntry, Turn } from '../contracts/turns.js'
import { makeUserItem } from '../domain/item.js'
import { finishTurn } from '../domain/turn.js'
import { validateAndBindImageSteeringAttachments } from '../loop/turn-steering-attachments.js'

export type DurableSteerInput = {
  requiredClientSurface?: 'api'
  threadId: string; turnId: string; operationId: string; sourceTurnId?: string
  text: string; displayText?: string; attachmentIds?: string[]
}

function bytes(entry: { text: string; displayText?: string; attachmentIds?: string[] }): number {
  return Buffer.byteLength(entry.text + (entry.displayText ?? '') + (entry.attachmentIds ?? []).join(''), 'utf8')
}

function compatible(source: Turn, target: Turn): boolean {
  return ['mode', 'agentSurface', 'designProfile', 'designDocumentTarget', 'approvalPolicy',
    'sandboxMode', 'approvalReviewer'].every((key) =>
    JSON.stringify(source[key as keyof Turn] ?? null) === JSON.stringify(target[key as keyof Turn] ?? null)) &&
    !source.writeContext && !source.guiDesignArtifact && !source.composerContexts?.length
}

export type QueuedSteerInput = {
  threadId: string; turnId: string; sourceTurnId: string; operationId: string; expectedRevision: string
}

function targetTransport(service: TurnService, thread: ThreadRecord, target: Turn) {
  const deps = service['deps']
  const id = resolveTurnHarness(thread, target, deps.providerKinds?.() ?? { byId: {}, defaultKind: 'http' })
  const definition = deps.harnessCatalog?.get(id) ?? providerModule(id)?.definition
  if (!definition?.capabilities.statuses.sameTurnSteer?.supported) return undefined
  if (definition.transport === 'acp' && providerModule(id)?.acp?.liveSteering !== true) return undefined
  return definition.transport
}

export function canSteerQueuedTurn(service: TurnService, thread: ThreadRecord, source: Turn, target: Turn): boolean {
  if (target.clientSurface !== 'api' || target.status !== 'running' || target.paperContext ||
    !service.isTurnExecutionActive(target.id) || service.getAbortController(target.id)?.aborted ||
    service['deps'].steering.isSealed(target.id)) return false
  if (source.clientSurface !== 'api' || source.status !== 'queued' || source.admissionPending || source.queueEdit?.pending ||
    thread.nativeFollowUpRequests?.some(row => row.turnId === source.id) || source.paperContext || source.messageSource ||
    source.attachmentAliases?.length || !source.prompt.trim() || !compatible(source, target)) return false
  const transport = targetTransport(service, thread, target)
  // The native loop preserves images. Delegated live steer currently sends text only.
  return Boolean(transport && (!source.attachmentIds.length || transport === 'native-loop'))
}

/** Queue promotion and ownership conversion use the same mutation/CAS boundary. */
export async function admitDurableSteering(service: TurnService, input: DurableSteerInput | QueuedSteerInput): Promise<void> {
  const release = service['deps'].steering.holdAdmission(input.turnId)
  const queued = 'expectedRevision' in input ? input : undefined
  const direct = 'text' in input ? input : undefined
  const fingerprint = createHash('sha256').update(JSON.stringify(queued ? {
    sourceTurnId: queued.sourceTurnId, expectedRevision: queued.expectedRevision
  } : {
    text: direct?.text, displayText: direct?.displayText ?? null,
    attachmentIds: direct?.attachmentIds ?? [], sourceTurnId: input.sourceTurnId ?? null
  })).digest('hex')
  try {
    await service['withQueueDataMutation'](input.threadId, async () => {
      for (let attempt = 0; attempt < 3; attempt++) {
        const thread = await service['deps'].threadStore.get(input.threadId)
        const target = thread?.turns.find((turn) => turn.id === input.turnId)
        const reject = (message: string) => queued ? new PolicyMutationRejected('TASK_BUSY') : new TurnConflictError(message)
        if (!thread || !target) throw reject('steering_target_missing')
        if (direct?.requiredClientSurface && target.clientSurface !== direct.requiredClientSurface)
          throw new PolicyMutationRejected('INVALID_REQUEST')
        const existing = target.steeringDeliveries?.find((entry) => entry.operationId === input.operationId)
        if (existing) {
          if (existing.fingerprint !== fingerprint) throw new TurnConflictError('steering_operation_conflict')
          return
        }
        const source = input.sourceTurnId ? thread.turns.find((turn) => turn.id === input.sourceTurnId) : undefined
        if (queued) {
          requirePolicyRevision(queueRevision(thread), queued.expectedRevision)
          if (!source || !canSteerQueuedTurn(service, thread, source, target)) throw reject('steering_source_not_available')
        }
        if (target.status !== 'running' || !service.isTurnExecutionActive(target.id)) throw reject('steering_target_inactive')
        if (service['deps'].steering.isSealed(target.id)) throw reject('steering_target_closed')
        if (input.sourceTurnId && (!source || source.status !== 'queued' || source.admissionPending)) {
          throw reject('steering_source_not_queued')
        }
        const payload = queued ? { text: source!.prompt, attachmentIds: source!.attachmentIds, displayText: undefined } : direct!
        if (source && (!compatible(source, target) ||
          JSON.stringify([...(source.attachmentIds ?? [])].sort()) !== JSON.stringify([...(payload.attachmentIds ?? [])].sort()))) {
          throw reject('steering_routing_mismatch')
        }
        const receipts = target.steeringDeliveries ?? []
        const volatile = service['deps'].steering.peek(target.id)
        if (receipts.length >= 256 || receipts.filter((entry) => !entry.delivered).length + volatile.length >= 32 ||
          bytes(payload) + [...receipts.filter((entry) => !entry.delivered), ...volatile]
            .reduce((total, entry) => total + bytes(entry), 0) > 64 * 1024) {
          throw reject('steering_capacity')
        }
        const attachmentIds = await validateAndBindImageSteeringAttachments({
          attachmentIds: payload.attachmentIds ?? [], turn: target,
          steeringEntries: [...receipts, ...volatile,
            { attachmentIds: service['deps'].steering.drainedAttachmentIds(target.id) },
            { attachmentIds: payload.attachmentIds ?? [] }],
          attachmentStore: service['deps'].attachmentStore?.(), threadId: input.threadId, workspace: thread.workspace
        }).catch(error => { if (queued) throw new PolicyMutationRejected('INVALID_REQUEST'); throw error })
        if (queued && !canSteerQueuedTurn(service, thread, source!, target)) throw reject('steering_target_closed')
        const createdAt = service['deps'].nowIso()
        const itemId = `item_steered_${createHash('sha256').update(`${target.id}:${input.operationId}`).digest('hex')}`
        const receipt = { operationId: input.operationId, itemId, fingerprint,
          sourceTurnId: input.sourceTurnId, text: payload.text, displayText: payload.displayText,
          attachmentIds, createdAt, delivered: false }
        const turns = thread.turns.map((turn) => turn.id === target.id
          ? { ...turn, steeringDeliveries: [...receipts, receipt] }
          : turn.id === source?.id
            ? { ...finishTurn(turn, 'aborted', createdAt), steeredToTurnId: target.id, terminalCode: 'queue_steered' }
            : turn)
        service['deps'].steering.markDurablePending(target.id)
        const committed = await service['commitThreadRecordCAS']({ ...thread, turns, activityAt: createdAt, updatedAt: createdAt }, thread.revision ?? 0)
        if (!committed.applied) {
          if (!receipts.some(entry => !entry.delivered)) service['deps'].steering.clearDurablePending(target.id)
          continue
        }
        return
      }
      if (queued) throw new PolicyMutationRejected('REVISION_CONFLICT')
      throw new TurnConflictError('steering_concurrent_change')
    })
  } finally { release() }
}

/**
 * Replaying a receipt uses the same item id; session stores upsert by id.
 * Returns the guidance this call delivered, in admission order.
 */
export async function flushDurableSteering(service: TurnService, threadId: string, turnId: string): Promise<SteeringEntry[]> {
  const { threadStore: store, steering } = service['deps']
  const read = () => store.getMetadata?.(threadId) ?? store.get(threadId)
  // Model steps normally have nothing to flush. The in-memory flag alone
  // cannot rule out persisted receipts after recovery. Never clear it from
  // an unlocked snapshot: an admission may have started during the read.
  if (!steering.hasDurablePending(turnId)) {
    const snapshot = await read()
    const turn = snapshot?.turns.find((entry) => entry.id === turnId)
    if (!turn?.steeringDeliveries?.some((entry) => !entry.delivered) &&
      !steering.hasDurablePending(turnId)) return []
  }
  const delivered: SteeringEntry[] = []
  await service['withQueueDataMutation'](threadId, async () => {
    const thread = await read()
    const turn = thread?.turns.find((entry) => entry.id === turnId)
    if (!thread || !turn) { service['deps'].steering.clearDurablePending(turnId); return }
    for (const entry of turn.steeringDeliveries ?? []) {
      if (entry.delivered) continue
      const item = { ...makeUserItem({ id: entry.itemId, threadId, turnId, text: entry.text,
        displayText: entry.displayText, attachmentIds: entry.attachmentIds }), createdAt: entry.createdAt }
      await service['deps'].sessionStore.appendItem(threadId, item)
      await service['deps'].events.record({ kind: 'item_created', threadId, turnId, itemId: item.id, item })
      delivered.push({ text: entry.text, ...(entry.displayText ? { displayText: entry.displayText } : {}),
        ...(entry.attachmentIds?.length ? { attachmentIds: [...entry.attachmentIds] } : {}) })
    }
    if (turn.steeringDeliveries?.some((entry) => !entry.delivered)) {
      const deliveredIds = new Set(turn.steeringDeliveries.filter((entry) => !entry.delivered).map((entry) => entry.itemId))
      const deliveredAt = service['deps'].nowIso()
      for (let attempt = 0; attempt < 3; attempt++) {
        const current = await service['deps'].threadStore.get(threadId)
        if (!current) break
        const next = { ...current, turns: current.turns.map((candidate) => candidate.id === turnId
          ? { ...candidate, steeringDeliveries: candidate.steeringDeliveries?.map((entry) => deliveredIds.has(entry.itemId)
            ? { ...entry, text: '', displayText: undefined, delivered: true, deliveredAt } : entry) }
          : candidate) }
        if ((await service['commitThreadRecordCAS'](next, current.revision ?? 0)).applied) break
        if (attempt === 2) throw new TurnConflictError('steering_concurrent_change')
      }
    }
    service['deps'].steering.clearDurablePending(turnId)
  })
  return delivered
}
