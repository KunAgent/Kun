import { AgentIdentitySchema, ParticipantAgentId } from '../contracts/agent-identities.js'
import { runAgentMemoryTidyUp } from './agent-memory-tidy-up.js'
import { normalizeCodeProject } from '../memory/agent-memory-scope.js'
import { MemoryNotFoundError } from '../memory/memory-not-found-error.js'
import type { RoomRuntime } from '../rooms/room-runtime.js'
import { RoomStoreConflictError, type RoomStoredDocument } from '../rooms/room-store.js'
import { agentStableId } from './agent-identity-service.js'
import { decideAgentMemoryCandidate } from './agent-memory-candidates.js'
import type { AgentMemoryCandidate } from './agent-memory-capture-types.js'
import { codeAccess, codeProject, privateCodeRoom } from './code-memory-access.js'
import { codeDigest } from './code-memory-extract.js'
import { importCodeMemory } from './code-memory-import.js'
import { maintainProjectSummaries } from './memory-maintenance-review.js'

const kind = 'agent_memory_job'
const phase = 'memory_maintenance'
const minute = 60_000
const pageSize = 4
const policyId = (agent: string, room: string, project: string) => agentStableId('memory-policy', agent, room, project)
type LearningMode = 'review' | 'reinforce'
type Policy = {
  mode?: LearningMode
  phase: typeof phase; participantAgentId: string; roomId: string; projectId: string; enabled: boolean
  status: 'off' | 'queued' | 'idle' | 'review_ready' | 'retrying' | 'revoked'
  lastRunAt?: string; nextRunAt?: number; cursor?: string; failures?: number
  reviewAt?: number; expired?: number; conflicts?: number; protectedSummaries?: number
}
type Row = RoomStoredDocument<Policy>
type Mark = { version: string; attempts: number; retryAt?: number; operationId?: string }

function present(projectId: string, policy?: Policy) {
  return { projectId, enabled: policy?.enabled === true, mode: policy?.mode ?? (policy?.enabled ? 'reinforce' : 'review'),
    lastRunAt: policy?.lastRunAt, status: policy?.status ?? 'off' }
}

export async function listMemoryMaintenance(rooms: RoomRuntime, agentId: string, conversationId: string) {
  await privateCodeRoom(rooms, agentId, conversationId)
  const projects = await codeAccess(rooms, agentId, conversationId).then(grant => grant.projects).catch(error => {
    if (error instanceof RoomStoreConflictError || error instanceof MemoryNotFoundError) return new Map<string, string>()
    throw error
  })
  const rows = await rooms.deps.store.list<Policy>(kind, { phase, roomId: conversationId, participantAgentId: agentId, limit: 1000 })
  const byId = new Map(rows.map(row => [row.id, row.value]))
  // Only expose opaque IDs for stopping an existing grant, never the former path, titles or activity.
  const stopOnly = rows.filter(({ id, value: p }) => p.enabled && !projects.has(p.projectId) &&
    p.participantAgentId === agentId && p.roomId === conversationId && id === policyId(agentId, conversationId, p.projectId))
    .map(({ value: p }) => ({ projectId: p.projectId, enabled: true, stopOnly: true as const }))
  return { policies: [...projects.keys()].map(id => present(id, byId.get(policyId(agentId, conversationId, id)))), stopOnly }
}

export async function setMemoryMaintenance(rooms: RoomRuntime, agentId: string, input: {
  clientRequestId: string; conversationId: string; projectId: string; enabled: boolean; mode?: LearningMode
}) {
  const { conversationId: roomId, projectId, enabled } = input
  const id = policyId(agentId, roomId, projectId), store = rooms.deps.store
  return rooms.exclusive(async () => {
    // Stopping must remain possible even when capture or directory access was removed.
    const room = await privateCodeRoom(rooms, agentId, roomId)
    const row = await store.get<Policy>(kind, id)
    if (enabled || !row) codeProject((await codeAccess(rooms, agentId, roomId)).projects, projectId)
    const value: Policy = { phase, participantAgentId: agentId, roomId, projectId, enabled, mode: input.mode ?? 'review',
      status: enabled ? 'queued' : 'off', lastRunAt: row?.value.lastRunAt }
    await store.commit({ requestId: agentStableId('memory-policy-set', agentId, roomId, input.clientRequestId),
      fingerprint: codeDigest([agentId, roomId, projectId, enabled, ...(input.mode ? [input.mode] : [])]),
      checks: [{ kind: 'room', id: roomId, expectedRevision: room.revision }, { kind, id, expectedRevision: row?.revision ?? null }],
      puts: [{ kind, id, roomId, value }] })
    // A late duplicate enable must not undo a more recent stop or report an obsolete grant.
    return present(projectId, (await store.get<Policy>(kind, id))?.value)
  })
}

/** A single page per idle pass. The cursor is for fairness only: wrap around to
 * catch old tasks that completed late, including tasks with equal timestamps. */
async function threadPage(rooms: RoomRuntime, policy: Policy, project: string) {
  const store = rooms.deps.threadStore
  const options = { workspace: project, workspaceMode: 'code' as const }
  const page = store.listPage ? await store.listPage({ ...options, cursor: policy.cursor, limit: pageSize }) : undefined
  const summaries = page?.threads ?? await store.list(options)
  const threads = summaries.filter(t => t.status === 'idle' && t.agentSurface === 'code' && t.mode === 'agent' &&
    t.relation === 'primary' && !t.workbenchOrigin && !t.ownerExtensionId && !t.historyRefId &&
    !t.additionalWorkspaces?.length && !t.taskWorkspaceId && !t.parentThreadId &&
    normalizeCodeProject(t.workspace) === project && ParticipantAgentId.safeParse(t.id).success)
  if (page) return { threads, nextCursor: page.nextCursor }
  const start = Number(policy.cursor) || 0
  return { threads: threads.slice(start, start + pageSize), nextCursor: threads.length > start + pageSize ? String(start + pageSize) : undefined }
}

function backoff(failures: number) {
  return failures >= 3 ? 24 * 60 * minute : 2 ** (failures - 1) * minute
}

export class MemoryMaintenance {
  private nextPass = 0
  private afterSeq?: number
  private nextDreamCheck = 0
  private dreamCursor?: number
  private idleReview?: AbortController
  private running?: Promise<void>
  private closed = false
  constructor(private readonly rooms: RoomRuntime, private readonly active: () => boolean) {}

  tick(now = Date.now()) {
    if (this.running) return this.running
    if (this.closed || now < this.nextPass || !this.active() || !this.rooms.deps.memoryStore) return
    this.nextPass = now + minute
    this.running = this.run(now).then(() => this.reviewIdle(now)).finally(() => { this.running = undefined })
    return this.running
  }

  interruptIdleReview() { this.idleReview?.abort() }

  async close() {
    this.closed = true
    this.interruptIdleReview()
    // The scheduler reports pass failures. Shutdown still has to release the other room resources.
    await this.running?.catch(() => undefined)
  }

  private async reviewIdle(now: number) {
    const deps = this.rooms.deps
    if (this.closed || !this.active() || now < this.nextDreamCheck || !deps.agentMemory || !deps.peerModels) return
    this.nextDreamCheck = now + 5 * minute
    const controller = this.idleReview = new AbortController()
    const isIdle = () => !controller.signal.aborted && !this.closed && this.active()
    try {
      const rows = await deps.store.list('agent_identity', { order: 'asc', afterSeq: this.dreamCursor, limit: 20 })
      this.dreamCursor = rows.length === 20 ? rows.at(-1)?.seq : undefined
      for (const row of rows) {
        const parsed = AgentIdentitySchema.safeParse(row.value)
        if (!parsed.success || parsed.data.id !== row.id || parsed.data.archivedAt || parsed.data.executor ||
          parsed.data.memory.idleReviewEnabled !== true) continue
        if (!isIdle()) return
        const result = await runAgentMemoryTidyUp(deps, row.id, String(now), { automatic: true, now, isIdle, signal: controller.signal })
        if (result.reviewedCount) {
          this.dreamCursor = row === rows.at(-1) && rows.length < 20 ? undefined : row.seq
          break // One reviewed batch per pass; reservations survive interruption.
        }
      }
    } catch (error) {
      if (!controller.signal.aborted) throw error
    } finally { this.idleReview = undefined }
  }

  private async run(now: number) {
    const rows = await this.rooms.deps.store.list<Policy>(kind, { phase, order: 'asc', afterSeq: this.afterSeq,
      status: ['queued', 'idle', 'review_ready', 'retrying'], limit: 100 })
    const row = rows.find(({ id, roomId, value: p }) => p.enabled === true && roomId === p.roomId &&
      id === policyId(p.participantAgentId, p.roomId, p.projectId) && (p.nextRunAt ?? 0) <= now)
    this.afterSeq = row && row !== rows.at(-1) ? row.seq : rows.length === 100 ? rows.at(-1)?.seq : undefined
    if (!row || this.closed || !this.active()) return
    const p = row.value
    const next = { ...p, lastRunAt: new Date(now).toISOString() }
    let authorized = false
    try {
      const { projects } = await codeAccess(this.rooms, p.participantAgentId, p.roomId)
      const project = codeProject(projects, p.projectId)
      authorized = true
      await this.scan(row, next, project, now)
    } catch (error) {
      if (!await this.current(row)) return
      if (!authorized && (error instanceof MemoryNotFoundError || error instanceof RoomStoreConflictError)) {
        // A lost grant cannot come back merely because the directory reappears.
        next.enabled = false; next.status = 'revoked'
      } else {
        // A rebuilt thread index can invalidate an opaque paging cursor.
        next.cursor = undefined
        next.failures = (p.failures ?? 0) + 1
        next.nextRunAt = now + backoff(next.failures)
        next.status = 'retrying'
      }
    }
    if (!await this.current(row)) return
    await this.rooms.deps.assertOwnership()
    await this.rooms.deps.store.commit({ requestId: agentStableId('maintenance-pass', row.id, String(row.revision)),
      checks: [{ kind, id: row.id, expectedRevision: row.revision }],
      puts: [{ kind, id: row.id, roomId: p.roomId, value: next }] })
  }

  private async current(row: Row) {
    if (this.closed || !this.active()) return false
    const latest = await this.rooms.deps.store.get<Policy>(kind, row.id)
    return !this.closed && this.active() && latest?.revision === row.revision && latest.value.enabled === true
  }

  // Only background imports may add corroboration. Require an independent,
  // verbatim user statement, not just a match from the fact extractor.
  private async reinforce(row: Row, operationId: string) {
    const { participantAgentId: agentId, roomId } = row.value
    const jobs = await this.rooms.deps.store.list<AgentMemoryCandidate>(kind, {
      roomId, participantAgentId: agentId, rootRequestId: operationId, phase: 'candidate', status: ['pending'], limit: 5
    })
    let completed = 0
    for (const job of jobs) {
      const c = job.value
      if (c.changeKind !== 'reinforce' || !c.targetId || !c.codeImport || c.codeImport.id !== operationId ||
        c.candidate.sources.length !== 1 || !await this.current(row)) continue
      const target = await this.rooms.agentMemory.find(agentId, c.targetId, roomId)
      if (target.content !== c.candidate.content || target.agentContext?.locked || target.correctedFrom ||
        target.authority !== 'reference' || target.type === 'decision' || !target.sources.length ||
        !target.provenance?.origin?.startsWith('agent-memory-candidate:') ||
        target.sources.some(source => source.kind !== 'imported' || source.threadId === c.codeImport!.threadId)) continue
      await this.rooms.deps.assertOwnership()
      if (!await this.current(row)) break
      try {
        await decideAgentMemoryCandidate(this.rooms.agentMemory, agentId, job.id, {
          clientRequestId: agentStableId('auto-reinforce', operationId, job.id), decision: 'allow',
          expectedRevision: job.revision, expectedTargetFingerprint: c.targetFingerprint
        })
        completed++
      } catch (error) {
        // Changed facts stay pending for the user. Never refresh the fingerprint here.
        if (!(error instanceof RoomStoreConflictError)) throw error
      }
    }
    return completed
  }

  private async scan(row: Row, next: Policy, project: string, now: number) {
    const { participantAgentId: agentId, roomId, projectId } = row.value
    const page = await threadPage(this.rooms, row.value, project)
    let proposed = false, retryAt = Infinity
    for (const thread of page.threads) {
      if (!(Date.parse(thread.updatedAt) <= now - 5 * minute)) continue
      const version = codeDigest([thread.updatedAt, thread.turnCount, thread.latestSeq])
      const result = await this.process(row, thread.id, version, now)
      if (result?.retryAt) retryAt = Math.min(retryAt, result.retryAt)
      if (result?.proposed) proposed = true
      if (!await this.current(row)) return
    }
    if (row.value.mode !== 'review' && (next.reviewAt ?? 0) <= now) {
      const review = await maintainProjectSummaries(this.rooms, agentId, roomId, projectId, project, now, () => this.current(row))
      if (!review) return
      next.expired = review.expired; next.conflicts = review.conflicts; next.protectedSummaries = review.protectedSummaries
      next.reviewAt = now + (review.pending ? minute : 60 * minute)
    }
    next.cursor = page.nextCursor
    next.failures = 0
    next.status = retryAt < Infinity ? 'retrying' : proposed || next.conflicts || next.protectedSummaries ? 'review_ready' : 'idle'
    next.nextRunAt = Math.min(retryAt, now + (page.nextCursor ? minute : 10 * minute), next.reviewAt ?? Infinity)
  }

  private async process(row: Row, threadId: string, version: string, now: number):
    Promise<{ proposed?: boolean; retryAt?: number } | undefined> {
    const { participantAgentId: agentId, roomId, projectId } = row.value
    const store = this.rooms.deps.store
    const id = agentStableId('memory-watermark', row.id, threadId)
    const previous = await store.get<Mark>(kind, id)
    const last = previous?.value.version === version ? previous.value : undefined
    if (last?.operationId) return
    // A frozen source is terminal, not a transient extraction failure.
    if (await store.get(kind, agentStableId('code-frozen', roomId, projectId, threadId))) return
    if (last?.retryAt && last.retryAt > now) return { retryAt: last.retryAt }
    // Serialize a single local review import with stop/revoke, not the entire
    // scan. Import revalidates finished turns, directory, identity and frozen sources.
    return this.rooms.exclusive(async () => {
      if (!await this.current(row)) return
      await this.rooms.deps.assertOwnership()
      if (!await this.current(row)) return
      const mark: Mark = { version, attempts: 0 }
      let proposed = false
      try {
        const result = await importCodeMemory(this.rooms, agentId, {
          clientRequestId: agentStableId('auto-review', id, version), conversationId: roomId,
          projectId, threadIds: [threadId], mode: 'review'
        })
        if (result.status !== 'review_ready' && result.status !== 'succeeded') return
        mark.operationId = result.operationId
        proposed = result.count > 0 && (row.value.mode === 'review' || result.count > await this.reinforce(row, result.operationId))
      } catch (error) {
        // A thread can become busy or ineligible between discovery and import.
        if (error instanceof MemoryNotFoundError) return
        mark.attempts = (last?.attempts ?? 0) + 1
        mark.retryAt = now + backoff(mark.attempts)
      }
      // If this write is lost, the same request identity recovers the durable
      // receipt. Never advance a successful watermark on a failed attempt.
      await store.commit({ requestId: agentStableId('maintenance-mark', id, String(previous?.revision ?? -1), version),
        checks: [{ kind, id: row.id, expectedRevision: row.revision }, { kind, id, expectedRevision: previous?.revision ?? null }],
        puts: [{ kind, id, roomId, value: { phase: 'maintenance_mark', ...mark } }] })
      return { proposed, retryAt: mark.retryAt }
    })
  }
}
