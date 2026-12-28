import { buildMemoryTopicIndex } from '../memory/memory-topic-index.js'
import { resolveMemoryProjectAccess } from '../memory/memory-project-identity.js'
import { scrubForgottenAgentMemory } from './agent-memory-forgetting.js'
import { formatMemoryReferenceBlock } from '../memory/memory-context-format.js'
import { editAgentMemory, recoverAgentMemoryEdits } from './agent-memory-edit.js'
import { createHash } from 'node:crypto'
import { z } from 'zod'
import { MemoryCreateRequest, MemoryUpdateRequest, type MemoryRecord } from '../contracts/memory.js'
import type { MemoryStore, MemoryListFilter } from '../memory/memory-store.js'
import { normalizeCodeProject, type AgentMemoryAccess } from '../memory/agent-memory-scope.js'
import { codeMemoryRuntime, privateCodeRoom } from './code-memory-access.js'
import { pathWithin } from '../workbench-bridge/directory.js'
import { containsCredentialLikeData, containsTransientRequest } from '../memory/memory-distillation.js'
import { canonicalMemoryHash } from '../memory/memory-record-normalizer.js'
import { RoomStoreConflictError } from '../rooms/room-store.js'
import type { Room, RoomMessage } from '../contracts/rooms.js'
import type { AgentIdentityService } from './agent-identity-service.js'
import type { RoomRunRecord } from '../contracts/room-runs.js'
import { agentStableId } from './agent-identity-service.js'

const Id = z.string().min(1).max(128)
export const AgentMemoryWrite = z.object({
  clientRequestId: Id, conversationId: Id, sourceMessageIds: z.array(Id).max(8).default([]),
  content: z.string().trim().min(1).max(4000), type: z.enum(['fact', 'preference', 'decision', 'episode', 'relationship', 'insight']).default('fact'),
  shared: z.boolean().default(false)
}).strict()
export const AgentMemoryEdit = z.object({
  clientRequestId: Id, expectedFingerprint: z.string().regex(/^[a-f0-9]{64}$/),
  content: z.string().trim().min(1).max(4000).optional(),
  disabled: z.boolean().optional(), forget: z.boolean().optional(),
  rollbackRevision: z.number().int().positive().optional(), erase: z.boolean().optional(),
  eraseConfirmation: z.object({ memoryId: Id, irreversible: z.literal(true) }).strict().optional(),
  locked: z.boolean().optional(), shared: z.boolean().optional(),
  sharedConversationIds: z.array(Id).max(100).optional(),
  sharedProjectRoots: z.array(z.string().min(1).max(4096)).max(100).optional()
}).strict().superRefine((input, context) => {
  if (input.erase && !input.eraseConfirmation) context.addIssue({ code: 'custom', path: ['eraseConfirmation'],
    message: 'permanent memory erasure requires explicit confirmation' })
  if (input.eraseConfirmation && !input.erase) context.addIssue({ code: 'custom', path: ['erase'],
    message: 'erasure confirmation requires an erase action' })
  const actions = [input.erase, input.forget, input.rollbackRevision !== undefined].filter(Boolean).length
  if (actions > 1) context.addIssue({ code: 'custom', path: ['erase'], message: 'memory lifecycle actions cannot be combined' })
  if (actions && [input.content, input.disabled, input.locked, input.shared, input.sharedConversationIds, input.sharedProjectRoots]
    .some((value) => value !== undefined)) context.addIssue({ code: 'custom', path: ['content'],
      message: 'memory lifecycle actions cannot be combined with edits or sharing' })
})
export const AgentMemoryPage = z.object({
  limit: z.coerce.number().int().min(1).max(100).default(30), cursor: z.string().max(2048).optional(),
  includeDeleted: z.boolean().default(false)
}).strict()
const Cursor = z.object({ agentId: Id, conversationId: Id.optional(), updatedAt: z.string(), id: z.string().max(256) }).strict()

/**
 * Pending capture snapshots are scrubbed against the forgetting ledger. Every
 * check is a Manager RPC that re-reads the ledger, and the room loop ticks
 * every 1-15 s, so the full pass runs at most this often unless a local edit
 * (forget/erase) marks it due. Applying a capture re-checks forgetting anyway.
 */
export const AGENT_MEMORY_SCRUB_INTERVAL_MS = 5 * 60_000
/**
 * A failed pass stays due but waits this long, doubling per consecutive
 * failure up to the scrub interval. Retrying on every room tick turned one
 * rejected record into a request every second for days.
 */
export const AGENT_MEMORY_SCRUB_RETRY_MS = 30_000

export class AgentMemoryService {
  private scrubbedAt = 0
  private scrubDue = true
  private scrubFailures = 0
  private scrubRetryAt = 0
  constructor(readonly agents: AgentIdentityService, private readonly storage: () => MemoryStore | undefined,
    readonly enabled: (agentId?: string) => boolean = () => true, private readonly now: () => number = Date.now) {}
  store(): MemoryStore {
    const store = this.storage()
    if (!store) throw new Error('agent memory storage is unavailable')
    return store
  }
  /** Management remains available even when automatic learning/recall is off for one agent. */
  async available(agentId?: string): Promise<boolean> {
    return Boolean(this.storage()) && this.enabled(agentId) && (await this.agents.features()).memory
  }
  async list(agentId: string, raw: unknown, conversationId?: string) {
    await this.agents.get(agentId)
    const input = AgentMemoryPage.parse(raw)
    let before: MemoryListFilter['before']
    if (input.cursor) {
      let parsed: unknown
      try { parsed = JSON.parse(Buffer.from(input.cursor, 'base64url').toString('utf8')) } catch { parsed = null }
      const cursor = Cursor.parse(parsed)
      if (cursor.agentId !== agentId || cursor.conversationId !== conversationId) {
        throw new RoomStoreConflictError('memory cursor belongs to another scope')
      }
      before = cursor
    }
    const agent = { agentId, conversationId, manage: true }
    const records = await this.store().list({ agent, includeDeleted: input.includeDeleted,
      limit: input.limit + 1, before })
    const selected = records.slice(0, input.limit)
    const last = selected.at(-1)
    return { topics: buildMemoryTopicIndex(selected, { agent }), memories: selected.map((memory) => ({ memory: { ...memory, history: [] }, fingerprint: canonicalMemoryHash(memory) })),
      ...(records.length > input.limit && last ? { nextCursor: Buffer.from(JSON.stringify({
        agentId, conversationId, id: last.id, updatedAt: last.updatedAt })).toString('base64url') } : {}),
      available: await this.available() }
  }
  async find(agentId: string, id: string, conversationId?: string): Promise<MemoryRecord> {
    const store = this.store()
    if (!store.getById) throw new Error('scoped memory lookup unavailable')
    return store.getById(id, { agent: { agentId, conversationId, manage: true } })
  }

  async evidence(agentId: string, conversationId: string, sourceIds: string[]) {
    const room = await this.agents.store.get<Room>('room', conversationId)
    if (!room || !room.value.members.some((member) => member.participantAgentId === agentId && !member.removedAt)) {
      throw new Error('agent memory source conversation not found')
    }
    const sources = []
    for (const id of sourceIds) {
      const row = await this.agents.store.get<RoomMessage>('message', id)
      if (!row || row.roomId !== conversationId || row.value.status !== 'final') throw new Error('agent memory source message not found')
      sources.push({ id, kind: row.value.authorKind === 'user' ? 'user' as const : 'inference' as const,
        locator: 'room:' + conversationId + '/message:' + id,
        ...(row.value.body.trim() ? { excerpt: row.value.body.slice(0, 512) } : {}),
        contentHash: createHash('sha256').update(row.value.body).digest('hex'),
        trust: row.value.authorKind === 'user' ? 'explicit-user' as const : 'inferred' as const })
    }
    return sources
  }
  async create(agentId: string, raw: unknown) {
    const input = AgentMemoryWrite.parse(raw)
    const agent = await this.agents.active(agentId)
    if (agent.executor) throw new RoomStoreConflictError('External coding Agents do not store Kun long-term memory')
    if (!await this.available()) throw new RoomStoreConflictError('agent memory is disabled')
    const roomRow = await this.agents.store.get<Room>('room', input.conversationId)
    if (!roomRow || !roomRow.value.members.some((member) => member.participantAgentId === agentId && !member.removedAt)) {
      throw new Error('agent memory source conversation not found')
    }
    const conversation = roomRow.value
    let sources
    let sourceHandoffId: string | undefined
    if (input.sourceMessageIds.length > 0) {
      sources = await this.evidence(agentId, input.conversationId, input.sourceMessageIds)
      if (conversation.conversationKind === 'agent_agent') {
        const messages = await Promise.all(input.sourceMessageIds.map((id) => this.agents.store.get<RoomMessage>('message', id)))
        const scopes = new Set(messages.map((row) => row?.value.handoffId))
        if (scopes.size !== 1 || !messages[0]?.value.handoffId) throw new RoomStoreConflictError('memory cannot mix different handoff scopes')
        sourceHandoffId = messages[0].value.handoffId
      }
    } else {
      if (conversation.conversationKind === 'agent_agent') {
        throw new RoomStoreConflictError('memory in agent pair conversation requires source messages')
      }
      if (containsTransientRequest(input.content)) {
        throw new RoomStoreConflictError('transient request cannot be saved as durable memory')
      }
      sources = [{
        id: agentStableId('mem-user-note', agentId, input.clientRequestId),
        kind: 'user' as const,
        locator: 'room:' + input.conversationId + '/note:' + input.clientRequestId,
        excerpt: input.content.slice(0, 512),
        contentHash: createHash('sha256').update(input.content).digest('hex'),
        trust: 'explicit-user' as const
      }]
    }
    if (containsCredentialLikeData({ content: input.content, type: input.type, confidence: 1, importance: .5, observedAt: new Date().toISOString(), tags: [], sources })) {
      throw new RoomStoreConflictError('credential-like content cannot be saved as memory')
    }
    if (input.shared && input.type !== 'preference') throw new RoomStoreConflictError('only an explicit preference can be marked universal')
    const id = agentStableId('mem-agent', agentId, input.clientRequestId)
    const store = this.store()
    if (!store.createWithId) throw new Error('idempotent agent memory persistence is unavailable')
    const memory = await store.createWithId(id, MemoryCreateRequest.parse({
      content: input.content, type: input.type, scope: 'user', sources,
      agentContext: { schemaVersion: 1, agentId, sourceConversationId: input.conversationId,
        sourceHandoffId, shared: input.shared, locked: true, originFingerprint: createHash('sha256').update(JSON.stringify(input)).digest('hex') }, provenance: { kind: 'user', origin: 'agent-memory' }
    }))
    return { memory, fingerprint: canonicalMemoryHash(memory) }
  }
  async edit(agentId: string, id: string, raw: unknown, conversationId?: string) {
    try {
      return await editAgentMemory(this, agentId, id, raw, conversationId)
    } finally {
      this.scrubDue = true
    }
  }
  async scrubForgotten(options: { force?: boolean } = {}) {
    const now = this.now()
    if (!options.force && (now < this.scrubRetryAt ||
      !this.scrubDue && now - this.scrubbedAt < AGENT_MEMORY_SCRUB_INTERVAL_MS)) return
    this.scrubDue = false
    this.scrubbedAt = now
    try {
      await scrubForgottenAgentMemory(this, { force: options.force, now })
      this.scrubFailures = 0
      this.scrubRetryAt = 0
    } catch (error) {
      this.scrubDue = true
      this.scrubRetryAt = now + Math.min(AGENT_MEMORY_SCRUB_INTERVAL_MS, AGENT_MEMORY_SCRUB_RETRY_MS * 2 ** this.scrubFailures++)
      throw error
    }
  }
  async recoverEdits() { return recoverAgentMemoryEdits(this) }

  async authorizedCodeProject(agentId: string, conversationId: string, project?: string) {
    const root = normalizeCodeProject(project)
    if (!root) return undefined
    try {
      const rooms = codeMemoryRuntime(this)
      await privateCodeRoom(rooms, agentId, conversationId)
      const { policy, allowedRoots } = await rooms.workbench.agentScope(agentId)
      if (policy.code === 'off' || allowedRoots && !allowedRoots.some((path) => pathWithin(path, root))) return undefined
      if (!(await rooms.workbench.directory.get()).codeProjects.some((path) => normalizeCodeProject(path) === root)) return undefined
      if (normalizeCodeProject(await rooms.workbench.resolveDirectory(root)) !== root) return undefined
      const agent = await this.agents.active(agentId)
      if (!agent.executor && agent.memory.readEnabled && await this.available(agentId)) return root
    } catch { /* Missing room, workspace or live grant: never infer one from a snapshot. */ }
    return undefined
  }
  async context(agentId: string, conversationId: string, query: string, project?: string, handoffId?: string, byteBudget = 4000, taskId?: string) {
    const agent = await this.agents.get(agentId)
    if (!agent.memory.readEnabled || !await this.available(agentId)) return { records: [], text: '' }
    const access: AgentMemoryAccess = { agentId, conversationId, handoffId, taskId,
      excludeCode: !await this.authorizedCodeProject(agentId, conversationId, project) }
    const records = await this.store().retrieve({ agent: access, project, query: query.slice(0, 4096),
      limit: 8, promptCharacterBudget: 4000 })
    while (records.length && Buffer.byteLength(formatMemoryReferenceBlock(records, Date.now())) > byteBudget) records.pop()
    const scope = await resolveMemoryProjectAccess({ agent: access, project })
    if (!this.enabled(agentId)) return { records: [], text: '' }
    return { records, text: formatMemoryReferenceBlock(records, Date.now()), topics: buildMemoryTopicIndex(records, scope) }
  }
}
