import { retryMemoryCaptures } from './agent-memory-retry.js'
import { memoryErrorCode, memoryTargetBinding } from '../memory/memory-extraction-model.js'
import { agentMemoryCaptureInput, captureForgotten } from './agent-memory-forgetting.js'
import { planAgentFact } from './agent-memory-facts.js'
import type { RoomReview } from '../contracts/room-deliveries.js'
import type { AgentHandoff } from '../contracts/agent-handoffs.js'
import type { Room } from '../contracts/rooms.js'
import { createHash } from 'node:crypto'
import type { RoomRuntimeDeps, RoomRequestState, RoomTaskExecution } from '../rooms/room-runtime-types.js'
import type { RoomMessage } from '../contracts/rooms.js'
import { RoomRunRecordSchema } from '../contracts/room-runs.js'
import type { RoomStoredDocument } from '../rooms/room-store.js'
import type { RoomPeerTopic } from '../rooms/room-peer-types.js'
import { AgentIdentitySchema, KUN_DEFAULT_AGENT_ID } from '../contracts/agent-identities.js'
import { captureRoutinePrivate } from './routine-memory-runtime.js'
import { collectAgentMemoryEvidence } from './agent-memory-evidence.js'
import { canonicalMemoryHash } from '../memory/memory-record-normalizer.js'
import { agentStableId } from './agent-identity-service.js'
import { prepareAgentMemoryCapture, extractAgentMemories, memoryExtractionTimeoutMs } from './agent-memory-extraction.js'
import type { AgentMemoryCapture, AgentMemoryCaptureResult, AgentMemoryCandidate } from './agent-memory-capture-types.js'
import { evaluateDecisionSalvage, isProtectedDecisionMemory } from './agent-memory-salvage.js'

type Active = { jobId: string; controller: AbortController; permission?: AbortSignal; done: boolean; cancelled?: boolean; promise: Promise<void>; result?: AgentMemoryCaptureResult }

/** One bounded background extraction at a time. Applying results runs inside the room runtime's ownership queue. */
export class AgentMemoryCoordinator {
  private active?: Active
  private closed = false
  constructor(private readonly deps: RoomRuntimeDeps) {}
  retry(agentId: string, raw: unknown) {
    return retryMemoryCaptures(this.deps, agentId, raw, job => this.allowed(job))
  }
  async close() {
    this.closed = true
    this.active?.controller.abort(new Error('runtime closing'))
    await this.active?.promise
  }
  /** Returns whether an extraction is in flight or pending jobs remain queued. */
  async tick(): Promise<boolean> {
    if (this.closed || !this.deps.agentMemory || !this.deps.memoryStore) return false
    await this.deps.agentMemory.recoverEdits()
    // Applying a capture re-checks forgetting, so a failed pass only delays cleanup
    // and retries on its own backoff; it must not stop capture or the room loop.
    await this.deps.agentMemory.scrubForgotten().catch((error: unknown) => {
      console.warn('[kun] agent memory scrub:', error instanceof Error ? error.message : String(error))
    })
    await this.discover()
    if (this.active) {
      const row = await this.deps.store.get<AgentMemoryCapture>('agent_memory_job', this.active.jobId)
      if (row && (row.value.phase !== 'capture' || !await this.allowed(row.value))) {
        this.active.cancelled = true
        this.active.controller.abort(new Error('memory source cancelled or disabled'))
      }
      if (!this.active.done) return true
      const active = this.active; this.active = undefined
      if (row?.value.phase === 'capture') await this.apply(row, active.result!, active.cancelled, active.permission)
    }
    if (!await this.deps.agentMemory.available()) return false
    const jobs = await this.deps.store.list<AgentMemoryCapture>('agent_memory_job', {
      phase: 'capture', status: ['pending', 'running'], limit: 50, order: 'asc' })
    // Only real progress keeps the room loop on its one-second cadence. A job
    // waiting for its peer topic to go idle is retried on the idle cadence or
    // when room activity wakes the loop; counting it as work kept an idle
    // desktop polling the Manager every second forever.
    let progressed = false
    for (const row of jobs) {
      if (!await this.allowed(row.value)) {
        if (row.value.status === 'running' && row.value.runId && row.value.snapshot && await this.deps.store.get('room_run', row.value.runId)) {
          await this.apply(row, { candidates: [], elapsedMs: 0 }, true)
        } else await this.save(row, { status: 'cancelled', snapshot: undefined })
        continue
      }
      if (row.value.status === 'pending' && (row.value.retryAt ?? 0) > Date.now()) continue
      const topic = await this.deps.store.get<RoomPeerTopic>('peer_topic', row.value.rootRequestId)
      const request = await this.deps.store.get<RoomRequestState>('request', row.value.rootRequestId)
      if (topic && !['idle', 'paused'].includes(topic.value.status) || !topic && request?.value.status !== 'completed') continue
      if (request?.value.roomSnapshot.conversationKind === 'user_agent' && row.value.status === 'pending') {
        // A final bubble may be published inside a live turn. The root can
        // already be completed (e.g. a quoted reply); wait for the actual run.
        const publications = await Promise.all(row.value.messageIds.slice(-6).map((id) => this.deps.store.get<RoomMessage>('message', id)))
        const live = await Promise.all([...new Set(publications.map((message) => message?.value.originRunId).filter(Boolean))]
          .map((id) => this.deps.store.get<import('../contracts/room-runs.js').RoomRunRecord>('room_run', id!)))
        if (live.some((run) => run?.roomId === row.value.roomId && run.value.phase === 'conversation' &&
          ['queued', 'running'].includes(run.value.status))) continue
      }
      progressed = true
      if (row.value.status === 'running') {
        // No durable extraction handle exists after restart. Count the lost attempt; never acknowledge its source.
        const run = row.value.runId ? await this.deps.store.get('room_run', row.value.runId) : null
        if (run) await this.deps.store.commit({ requestId: row.value.runId + ':interrupted',
          checks: [{ kind: 'room_run', id: run.id, expectedRevision: run.revision }],
          puts: [{ kind: 'room_run', id: run.id, roomId: run.roomId, value: {
            ...(run.value as object), input: '', status: 'failed', error: 'memory_extraction_failed',
            endedAt: new Date().toISOString(), updatedAt: new Date().toISOString()
          } }], events: [{ roomId: run.roomId!, kind: 'room_run.updated', payload: { id: run.id } }] })
        await this.save(row, { status: row.value.attempts >= 2 ? 'deferred' : 'pending', error: 'memory_extraction_failed' })
        continue
      }
      if (row.value.attempts >= 2) { await this.save(row, { status: 'deferred' }); continue }
      await this.start(row)
      break
    }
    return progressed || Boolean(this.active)
  }
  private async save(row: RoomStoredDocument<AgentMemoryCapture>, patch: Partial<AgentMemoryCapture>, memoryUpdated = false) {
    await this.deps.store.commit({ requestId: agentStableId('memory-state', row.id, String(row.revision), JSON.stringify(patch)),
      checks: [{ kind: 'agent_memory_job', id: row.id, expectedRevision: row.revision }],
      puts: [{ kind: 'agent_memory_job', id: row.id, roomId: row.roomId, value: { ...row.value, ...patch } }],
      ...(memoryUpdated ? { events: [{ roomId: row.value.roomId, kind: 'agent.memory.updated', payload: { agentId: row.value.participantAgentId } }] } : {}) })
  }
  private async allowed(job: AgentMemoryCapture) {
    if (!await this.deps.agentMemory!.available(job.participantAgentId)) return false
    if (job.handoffId && (!this.deps.agentHandoffs || !await this.deps.agentHandoffs.current(job.handoffId))) return false
    const row = await this.deps.store.get('agent_identity', job.participantAgentId)
    const agent = row ? AgentIdentitySchema.safeParse(row.value) : null
    if (!agent?.success || agent.data.executor || agent.data.archivedAt || !agent.data.memory.captureEnabled) return false
    const topic = await this.deps.store.get<RoomPeerTopic>('peer_topic', job.rootRequestId)
    const request = await this.deps.store.get<RoomRequestState>('request', job.rootRequestId)
    return Boolean(topic || request) && !request?.value.privateMemoryDisabled && !request?.value.cancellationRequested && !['cancelled', 'stopping'].includes(request?.value.status ?? '') &&
      (!topic || topic.value.generation === job.generation && !['stopped', 'stopping'].includes(topic.value.status))
  }
  private async discover() {
    const cursorId = 'agent-memory-event-cursor'
    const cursor = await this.deps.store.get<{ seq: number }>('agent_memory_job', cursorId)
    if (!cursor) {
      await this.deps.store.commit({ requestId: cursorId,
        checks: [{ kind: 'agent_memory_job', id: cursorId, expectedRevision: null }],
        puts: [{ kind: 'agent_memory_job', id: cursorId, value: { phase: 'cursor', seq: await this.deps.store.latestEventSeq?.() ?? 0 } }] })
      return
    }
    const events = await this.deps.store.events('*', cursor.value.seq, 100)
    for (const event of events) {
      const id = (event.payload as { id?: string } | null)?.id
      if (!id) continue
      let agentId: string | undefined, memberId: string | undefined, rootId: string | undefined
      let messageId: string | undefined, taskId: string | undefined, taskScopeId: string | undefined, reviewId: string | undefined, handoff: AgentHandoff | undefined
      if (event.kind === 'message.created' || event.kind === 'message.updated' || event.kind === 'message.presentation.created') {
        const message = await this.deps.store.get<RoomMessage>('message', id)
        if (!message || message.value.status !== 'final') continue
        // Proposal cards are drafts pending user confirmation, not memory sources.
        // Reminder presentations are wake notifications, not facts; the
        // reminder record itself stays queryable through list_reminders.
        if (message.value.presentationKind === 'proposal' || message.value.presentationKind === 'reminder') continue
        if (message.value.handoffId) {
          if (!message.value.originRunId || message.value.authorKind !== 'member') continue
          handoff = (await this.deps.store.get<AgentHandoff>('agent_handoff', message.value.handoffId))?.value
          if (!handoff || handoff.status !== 'completed') continue
        }
        agentId = message.value.authorAgentId; memberId = message.value.authorMemberId
        rootId = message.value.rootRequestId; messageId = id
      } else if (event.kind === 'review.created') {
        const review = await this.deps.store.get<RoomReview>('review', id)
        const task = review ? await this.deps.store.get<RoomTaskExecution>('task', review.value.taskId) : null
        if (!review || !task || task.value.reviewer?.id !== review.value.reviewerMemberId) continue
        agentId = task.value.reviewer.participantAgentId; memberId = task.value.reviewer.id
        const request = await this.deps.store.get<RoomRequestState>('request', task.value.task.requestId)
        rootId = request?.value.rootRequestId ?? task.value.task.requestId; reviewId = id
        taskScopeId = task.value.reviewer.taskScopedMemory ? task.value.task.id : undefined
      } else if (event.kind === 'task.updated') {
        const task = await this.deps.store.get<RoomTaskExecution>('task', id)
        if (!task || !['completed', 'awaiting_acceptance'].includes(task.value.task.status) || !task.value.task.latestDeliveryId) continue
        agentId = task.value.task.memberSnapshot.participantAgentId; memberId = task.value.task.ownerMemberId
        const request = await this.deps.store.get<RoomRequestState>('request', task.value.task.requestId)
        rootId = request?.value.rootRequestId ?? task.value.task.requestId; taskId = id
        taskScopeId = task.value.task.memberSnapshot.taskScopedMemory ? task.value.task.id : undefined
      } else continue
      if (!agentId || !rootId || !memberId || !this.deps.agentMemory!.enabled(agentId)) continue
      // The event cursor can lag behind re-enabling memory, including across restarts.
      if (agentId === KUN_DEFAULT_AGENT_ID && messageId) {
        const source = await this.deps.store.get<RoomRequestState>('request', rootId)
        if (source?.value.privateMemoryDisabled) continue
      }
      const topic = await this.deps.store.get<RoomPeerTopic>('peer_topic', rootId)
      const jobId = agentStableId('agent-capture', agentId, rootId, String(topic?.value.generation ?? 0), taskScopeId ?? '')
      const origin = handoff ? await this.deps.store.get<Room>('room', handoff.sourceRoomId) : null
      const memoryConversationId = handoff && origin?.value.members.some((member) => member.participantAgentId === agentId && member.enabled && !member.removedAt) ? handoff.sourceRoomId : event.roomId
      const previous = await this.deps.store.get<AgentMemoryCapture>('agent_memory_job', jobId)
      const old = previous?.value
      if (old && old.phase !== 'capture') continue // Forgotten capture identities are terminal.
      if (old && event.seq <= old.sourceSeq) continue
      const value: AgentMemoryCapture = { id: jobId, phase: 'capture', roomId: event.roomId,
        rootRequestId: rootId, participantAgentId: agentId, memberId, taskScopeId, handoffId: handoff?.id, memoryConversationId,
        budgetRootRequestId: handoff?.sourceRootRequestId ?? rootId, budgetGeneration: handoff?.sourceGeneration ?? topic?.value.generation, generation: topic?.value.generation,
        status: 'pending', attempts: 0, messageIds: [], taskIds: [], ...old,
        sourceSeq: event.seq }
      if (messageId && !value.messageIds.includes(messageId)) value.messageIds = [...value.messageIds, messageId]
      if (reviewId && !value.reviewIds?.includes(reviewId)) value.reviewIds = [...(value.reviewIds ?? []), reviewId]
      if (taskId && !value.taskIds.includes(taskId)) value.taskIds = [...value.taskIds, taskId]
      if (old?.status === 'completed') value.status = value.attempts < 2 ? 'pending' : 'deferred'
      // Keep deferred work on its original root. A new message must not silently
      // resubmit cancelled or quota-blocked sources under a different request.
      await this.deps.store.commit({ requestId: agentStableId('agent-capture-event', jobId, String(event.seq)),
        checks: [{ kind: 'agent_memory_job', id: jobId, expectedRevision: previous?.revision ?? null }],
        puts: [{ kind: 'agent_memory_job', id: jobId, roomId: event.roomId, value }] })
    }
    if (events.length) await this.deps.store.commit({
      requestId: cursorId + ':' + events.at(-1)!.seq,
      checks: [{ kind: 'agent_memory_job', id: cursorId, expectedRevision: cursor.revision }],
      puts: [{ kind: 'agent_memory_job', id: cursorId, value: { phase: 'cursor', seq: events.at(-1)!.seq } }] })
  }
  private async start(row: RoomStoredDocument<AgentMemoryCapture>) {
    const job = row.value
    const permission = job.participantAgentId === KUN_DEFAULT_AGENT_ID ? this.deps.routineMemorySignal?.() : undefined
    const enabled = () => !permission?.aborted && this.deps.agentMemory!.enabled(job.participantAgentId)
    try {
      const generation = job.retryGeneration ? [job.id, String(job.retryGeneration)] : []
      const budgetId = agentStableId('agent-memory-budget', job.participantAgentId, job.budgetRootRequestId ?? job.rootRequestId,
        String(job.budgetGeneration ?? job.generation ?? 0), ...generation)
      const budget = await this.deps.store.get<{ attempts: number }>('agent_memory_job', budgetId)
      if ((budget?.value.attempts ?? 0) >= 2) { await this.save(row, { status: 'deferred', error: 'memory_extraction_failed' }); return }
      const evidence = job.participantAgentId === KUN_DEFAULT_AGENT_ID && !job.handoffId && !job.taskIds.length && !job.reviewIds?.length &&
        this.deps.routineMemoryPolicy?.()?.enabled ? await collectAgentMemoryEvidence(this.deps, job) : undefined
      if (evidence?.directUserSources.length) {
        const handled = new Set<string>()
        for (const { sourceId, workspace, message } of [...evidence.directUserSources].sort((a, b) => a.message.createdAt.localeCompare(b.message.createdAt))) {
          const source = evidence.sources.find(value => value.id === sourceId)!
          if (await captureRoutinePrivate(this.deps, job.roomId, workspace, {
            body: message.body, observedAt: message.createdAt,
            source: { locator: source.locator, threadId: source.threadId, turnId: source.turnId, itemId: message.id }
          }, permission)) handled.add(sourceId)
        }
        if (handled.size && evidence.sources.every(source => source.kind !== 'user' || handled.has(source.id))) {
          // Pure routine observations don't allocate an extraction run, spend
          // tokens or create a pending record. A repeated event is harmless.
          await this.save(row, { status: 'completed', messageIds: [], capturedSeq: job.sourceSeq,
            error: undefined, retryAt: undefined, snapshot: undefined }, true)
          return
        }
        if (handled.size) {
          evidence.sources = evidence.sources.filter(source => !handled.has(source.id))
          evidence.texts = evidence.texts.filter(source => !handled.has(source.id))
          for (const id of handled) delete evidence.privatePreferenceSources?.[id]
        }
      }
      // A disabled routine path must not fall through to legacy extraction.
      if (!enabled()) return this.save(row, { status: 'cancelled', snapshot: undefined })
      const snapshot = await prepareAgentMemoryCapture(this.deps, job, evidence)
      if ((job.retryGeneration || job.attempts) && await captureForgotten(this.deps.agentMemory!, { ...job, snapshot })) {
        await this.save(row, { status: 'cancelled' }); return
      }
      const runId = agentStableId('agent-memory-run', job.id, String(job.attempts + 1), ...generation)
      const actor = await this.deps.agentMemory!.agents.get(job.participantAgentId)
      const now = new Date().toISOString()
      const run = RoomRunRecordSchema.parse({ id: runId, roomId: job.roomId, rootRequestId: job.rootRequestId,
        participantAgentId: job.participantAgentId, memberId: job.memberId, memberLabel: actor.name,
        phase: 'memory', attempt: job.attempts + 1, clientRequestId: runId, contextId: job.id,
        input: '', status: 'running', createdAt: now, updatedAt: now, startedAt: now,
        model: snapshot.model, providerId: snapshot.providerId, accountId: snapshot.accountId, usageStatus: 'unavailable' })
      if (!await this.allowed(job) || !enabled()) return this.save(row, { status: 'cancelled', snapshot: undefined })
      await this.deps.store.commit({ requestId: runId,
        checks: [{ kind: 'agent_memory_job', id: job.id, expectedRevision: row.revision },
          { kind: 'room_run', id: runId, expectedRevision: null },
          { kind: 'agent_memory_job', id: budgetId, expectedRevision: budget?.revision ?? null }],
        puts: [{ kind: 'agent_memory_job', id: job.id, roomId: job.roomId,
          value: { ...job, status: 'running', retryAt: undefined, error: undefined, attempts: job.attempts + 1, runId, snapshot } },
        { kind: 'room_run', id: runId, roomId: job.roomId, value: run },
        { kind: 'agent_memory_job', id: budgetId, value: { phase: 'budget', attempts: (budget?.value.attempts ?? 0) + 1, participantAgentId: job.participantAgentId } }],
        events: [{ roomId: job.roomId, kind: 'room_run.updated', payload: { id: runId } }] })
      const controller = new AbortController()
      const signal = permission ? AbortSignal.any([permission, controller.signal]) : controller.signal
      const active: Active = { jobId: job.id, controller, permission, done: false, promise: Promise.resolve() }
      const timer = setTimeout(() => controller.abort(new Error('memory extraction timeout')), memoryExtractionTimeoutMs(snapshot))
      active.promise = extractAgentMemories(this.deps, snapshot, runId, signal, () => {
        if (!enabled()) {
          active.cancelled = true
          controller.abort(new Error('memory source disabled'))
        }
        signal.throwIfAborted()
      })
        .then((result) => { active.result = result }).finally(() => { clearTimeout(timer); active.done = true })
      this.active = active
    } catch (error) {
      await this.save(row, { attempts: job.attempts + 1, status: job.attempts >= 1 ? 'deferred' : 'pending',
        error: memoryErrorCode(error) })
    }
  }
  private async apply(row: RoomStoredDocument<AgentMemoryCapture>, result: AgentMemoryCaptureResult, cancelled = false,
    permission?: AbortSignal) {
    const job = row.value, snapshot = job.snapshot!
    const enabled = () => !permission?.aborted && this.deps.agentMemory!.enabled(job.participantAgentId)
    let allowed = !cancelled && await this.allowed(job) && enabled()
    let saved = 0, pending = 0
    if (allowed && !result.error) {
      for (const value of result.candidates) {
        const { reviewReason, ...decided } = value
        if (await this.deps.agentMemory!.store().isForgotten?.(agentMemoryCaptureInput(job, decided.candidate))) continue
        const candidateId = agentStableId('agent-memory-candidate', job.runId!, decided.candidate.content)
        const record: AgentMemoryCandidate = { id: candidateId, phase: 'candidate', participantAgentId: job.participantAgentId,
          roomId: job.roomId, rootRequestId: job.rootRequestId, status: 'pending', ...decided,
          captureScope: { conversationId: job.memoryConversationId ?? job.roomId, taskId: job.taskScopeId,
            handoffId: job.memoryConversationId === job.roomId ? job.handoffId : undefined },
          runId: job.runId!, sourceMessageIds: job.messageIds }
        if (record.factKey) {
          Object.assign(record, await planAgentFact(this.deps.agentMemory!, record))
          if (record.changeKind === 'noop') continue
          if (reviewReason) { record.changeKind = 'review'; record.reason = reviewReason }
        }
        if (!enabled()) { allowed = false; break }
        if (record.action === 'create' && !reviewReason && (!record.factKey || record.changeKind === 'create')) {
          const id = agentStableId('mem-agent-auto', job.participantAgentId, job.memoryConversationId ?? job.roomId, job.taskScopeId ?? '', job.handoffId ?? '',
            decided.candidate.sources.map((source) => source.id + ':' + source.contentHash).sort().join('|'), decided.candidate.content)
          const store = this.deps.agentMemory!.store()
          if (!store.createWithId) throw new Error('idempotent memory storage unavailable')
          const salvage = evaluateDecisionSalvage(decided.candidate)
          const memory = await store.createWithId(id, { ...decided.candidate, scope: 'user',
            factKey: record.factKey, normalizedValue: record.normalizedValue,
            agentContext: { schemaVersion: 1, agentId: job.participantAgentId, sourceConversationId: job.memoryConversationId ?? job.roomId,
              sourceHandoffId: job.memoryConversationId === job.roomId ? job.handoffId : undefined,
              sourceRootRequestId: job.rootRequestId, sourceTaskId: job.taskScopeId, shared: false, sharedConversationIds: [], sharedProjectRoots: [], locked: salvage.protected,
              originFingerprint: createHash('sha256').update(JSON.stringify(decided.candidate.sources)).digest('hex') },
            provenance: { kind: 'inference', origin: 'agent-memory-capture:' + job.runId } })
          record.status = 'completed'; record.memoryId = memory.id; saved++
        } else if (record.factKey) {
          pending++
        } else if (reviewReason) {
          // Held for human review (e.g. its comparisons were quarantined at
          // the extraction boundary): never auto-apply, even when the
          // underlying decision was a plain create.
          record.reason = reviewReason
          pending++
        } else {
          const target = decided.targetId ? await this.deps.agentMemory!.find(job.participantAgentId, decided.targetId) : null
          const autoSalvagedDecision = Boolean(target && target.provenance?.kind === 'inference' && evaluateDecisionSalvage(target).protected)
          record.reason = autoSalvagedDecision ? 'decision_protected' :
            target && target.agentContext?.locked ? 'user_locked' :
              target && isProtectedDecisionMemory(target) ? 'decision_protected' :
                target && canonicalMemoryHash(target) !== decided.targetFingerprint ? 'source_changed' : 'conflicting_memory'
          pending++
        }
        if (!enabled()) { allowed = false; break }
        await this.deps.store.commit({ requestId: candidateId,
          checks: [{ kind: 'agent_memory_job', id: candidateId, expectedRevision: null }],
          puts: [{ kind: 'agent_memory_job', id: candidateId, roomId: job.roomId, value: record }] })
      }
    }
    const run = await this.deps.store.get('room_run', job.runId!)
    const finished = RoomRunRecordSchema.parse({ ...(run!.value as object), input: '',
      ...(result.usedTarget ? memoryTargetBinding(result.usedTarget) : {}),
      status: !allowed ? 'cancelled' : result.error ? 'failed' : 'completed',
      reason: !allowed ? 'source_cancelled' : result.error ??
        saved + ' saved; ' + pending + ' need review' +
        (result.diagnostics?.length ? '; ' + result.diagnostics.join('; ') : ''),
      error: result.error, usage: result.usage, usageStatus: result.usage ? 'complete' : 'unavailable',
      elapsedMs: result.elapsedMs, endedAt: new Date().toISOString(), updatedAt: new Date().toISOString() })
    const blocked = ['memory_quota_exhausted', 'memory_auth_required', 'memory_model_unavailable'].includes(result.error ?? '')
    const remaining = result.error || job.sourceSeq > snapshot.sourceSeq ||
      job.messageIds.some(id => !snapshot.messageIds.includes(id)) || job.taskIds.some(id => !snapshot.taskIds.includes(id)) ||
      job.reviewIds?.some(id => !snapshot.reviewIds?.includes(id))
    const status = !allowed ? 'cancelled' : !remaining ? 'completed' : blocked || job.attempts >= 2 ? 'deferred' : 'pending'
    const retryAt = status === 'pending' && result.error === 'memory_rate_limited'
      ? Date.now() + Math.max(1_000, result.retryAfterMs ?? 60_000) : undefined
    await this.deps.store.commit({ requestId: job.runId! + ':finished',
      checks: [{ kind: 'agent_memory_job', id: job.id, expectedRevision: row.revision },
        { kind: 'room_run', id: job.runId!, expectedRevision: run!.revision }],
      puts: [{ kind: 'agent_memory_job', id: job.id, roomId: job.roomId,
        value: { ...job, capturedSeq: result.error ? job.capturedSeq : snapshot.sourceSeq,
          messageIds: result.error ? job.messageIds : job.messageIds.filter((id) => !snapshot.messageIds.includes(id)),
          taskIds: result.error ? job.taskIds : job.taskIds.filter((id) => !snapshot.taskIds.includes(id)),
          reviewIds: result.error ? job.reviewIds : job.reviewIds?.filter((id) => !snapshot.reviewIds?.includes(id)),
          status, retryAt, error: result.error, ...(!allowed && { snapshot: undefined }) } },
        { kind: 'room_run', id: job.runId!, roomId: job.roomId, value: finished }],
      events: [{ roomId: job.roomId, kind: 'agent.memory.updated', payload: { agentId: job.participantAgentId } },
        { roomId: job.roomId, kind: 'room_run.updated', payload: { id: job.runId } }] })
  }
}
