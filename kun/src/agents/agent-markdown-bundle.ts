import { memoryLifecycleState } from '../memory/memory-ranking.js'
import { createHash } from 'node:crypto'
import { z } from 'zod'
import type { AgentIdentity } from '../contracts/agent-identities.js'
import { MemoryType, type MemoryRecord } from '../contracts/memory.js'
import { containsCredentialLikeData, containsTransientRequest } from '../memory/memory-distillation.js'
import { RoomStoreConflictError } from '../rooms/room-store.js'
import type { RoomRuntime } from '../rooms/room-runtime.js'
import { openAgentConversation } from './agent-conversations.js'
import { agentStableId } from './agent-identity-service.js'
import type { AgentMemoryCandidate } from './agent-memory-capture-types.js'

const MAX_EXPORT_MEMORIES = 500
const MAX_IMPORT_MEMORIES = 100
const MAX_MARKDOWN_BYTES = 200_000
const MAX_INSTRUCTIONS_CHARS = 8_000
const MAX_MEMORY_CONTENT_CHARS = 4_000

const Id = z.string().min(1).max(128)
const VALID_TYPES = new Set<string>(MemoryType.options)

export const ImportAgentMarkdownRequest = z.object({
  clientRequestId: Id,
  expectedRevision: z.number().int().nonnegative().optional(),
  soulMarkdown: z.string().max(MAX_MARKDOWN_BYTES).optional(),
  memoryMarkdown: z.string().max(MAX_MARKDOWN_BYTES).optional()
}).strict().superRefine((value, ctx) => {
  if (value.soulMarkdown === undefined && value.memoryMarkdown === undefined) {
    ctx.addIssue({ code: 'custom', path: [], message: 'Provide soulMarkdown or memoryMarkdown to import' })
  }
  if (value.soulMarkdown !== undefined && value.expectedRevision === undefined) {
    ctx.addIssue({ code: 'custom', path: ['expectedRevision'], message: 'expectedRevision is required when importing SOUL.md' })
  }
})

export type AgentMarkdownBundle = {
  agentId: string
  name: string
  title: string
  revision: number
  exportedAt: string
  memoryCount: number
  truncated: boolean
  soulMarkdown: string
  memoryMarkdown: string
}

export type ParsedSoulMarkdown = {
  name?: string
  title?: string
  instructions?: string
}

export type ParsedMemoryEntry = {
  type: z.infer<typeof MemoryType>
  content: string
}

export type ParsedMemoryMarkdown = {
  entries: ParsedMemoryEntry[]
  skippedFiltered: number
  skippedDuplicates: number
  truncated: boolean
}

export type ImportAgentMarkdownResult = {
  profileUpdated: boolean
  agent?: AgentIdentity
  memory: {
    candidatesCreated: number
    candidateIds: string[]
    skippedDuplicates: number
    skippedFiltered: number
    truncated: boolean
  }
}

const yamlScalar = (value: string): string => JSON.stringify(value.replace(/\r?\n/g, ' ').trim())
const normalizeKey = (text: string): string => text.normalize('NFKC').replace(/\s+/g, ' ').trim().toLocaleLowerCase('und')
const sha256 = (value: string): string => createHash('sha256').update(value).digest('hex')

function unquoteYaml(raw: string): string {
  const trimmed = raw.trim()
  if (trimmed.startsWith('"') && trimmed.endsWith('"')) {
    try { return String(JSON.parse(trimmed)) } catch { return trimmed.slice(1, -1) }
  }
  if (trimmed.startsWith("'") && trimmed.endsWith("'")) {
    return trimmed.slice(1, -1).replace(/''/g, "'")
  }
  return trimmed
}

/** Portable SOUL.md export: identity & instructions only, never secrets or local paths. */
export function formatSoulMarkdown(agent: AgentIdentity, exportedAt: string): string {
  const lines = [
    '---',
    `name: ${yamlScalar(agent.name)}`,
    `title: ${yamlScalar(agent.title)}`,
    `role: ${agent.defaultRole}`,
    `presetId: ${yamlScalar(agent.presetId)}`,
    `agentId: ${yamlScalar(agent.id)}`,
    `exportedAt: ${yamlScalar(exportedAt)}`,
    '---',
    '',
    `# ${agent.name}`,
    ...(agent.title ? ['', `> ${agent.title}`] : []),
    '',
    '## Instructions',
    '',
    agent.instructions.trim(),
    ''
  ]
  return lines.join('\n')
}

/** Portable MEMORY.md export: active confirmed memories only, never credentials or private file paths. */
export function formatMemoryMarkdown(agent: AgentIdentity, memories: readonly MemoryRecord[], exportedAt: string): string {
  const header = [
    '---',
    `agentId: ${yamlScalar(agent.id)}`,
    `name: ${yamlScalar(agent.name)}`,
    `exportedAt: ${yamlScalar(exportedAt)}`,
    `count: ${memories.length}`,
    '---',
    '',
    `# ${agent.name} Memory`,
    '',
    '<!-- Portable Kun memory snapshot. Importing queues new entries as pending candidates for review. -->',
    ''
  ]
  if (!memories.length) return [...header, '_No confirmed memories yet._', ''].join('\n')
  const rows = memories.map((record) => {
    const contentLines = record.content.replace(/\r\n/g, '\n').trim().split('\n')
    const meta = ` <!-- id:${record.id} updated:${record.updatedAt} -->`
    const first = `- [${record.type}] ${contentLines[0] ?? ''}${contentLines.length === 1 ? meta : ''}`
    if (contentLines.length === 1) return first
    const rest = contentLines.slice(1).map((line, index) =>
      `  ${line}${index === contentLines.length - 2 ? meta : ''}`)
    return [first, ...rest].join('\n')
  })
  return [...header, ...rows, ''].join('\n')
}

/** Accepts either Kun's frontmatter SOUL.md or plain user-authored Markdown instructions. */
export function parseSoulMarkdown(raw: string): ParsedSoulMarkdown {
  let body = raw.replace(/^\uFEFF/, '').replace(/\r\n/g, '\n')
  let name: string | undefined
  let title: string | undefined
  let instructions: string | undefined
  const fm = /^---\n([\s\S]*?)\n---\n?/.exec(body)
  if (fm) {
    body = body.slice(fm[0].length)
    for (const line of fm[1]!.split('\n')) {
      const match = /^([A-Za-z][A-Za-z0-9_-]*):\s*(.*)$/.exec(line.trim())
      if (!match) continue
      const key = match[1]!.toLowerCase()
      const value = unquoteYaml(match[2]!)
      if (key === 'name' && value.trim()) name = value.trim().slice(0, 80)
      if (key === 'title') title = value.trim().slice(0, 160)
    }
    const section = /(?:^|\n)##\s+Instructions\s*\n([\s\S]*)$/i.exec(body)
    if (section) {
      instructions = section[1]!.trim()
    } else {
      let remaining = body.trimStart()
      remaining = remaining.replace(/^#\s+[^\n]+\n+/, '')
      remaining = remaining.replace(/^>\s+[^\n]+\n+/, '')
      const trimmed = remaining.trim()
      instructions = trimmed.length > 0 ? trimmed : undefined
    }
  } else {
    const trimmed = body.trim()
    if (!trimmed) throw new RoomStoreConflictError('SOUL.md cannot be empty')
    instructions = trimmed
  }
  if (instructions !== undefined && instructions.length > MAX_INSTRUCTIONS_CHARS) {
    throw new RoomStoreConflictError(`SOUL.md instructions exceed ${MAX_INSTRUCTIONS_CHARS} characters`)
  }
  if (name === undefined && title === undefined && instructions === undefined) {
    throw new RoomStoreConflictError('SOUL.md contains no profile fields or instructions to import')
  }
  return {
    ...(name ? { name } : {}),
    ...(title !== undefined ? { title } : {}),
    ...(instructions !== undefined ? { instructions } : {})
  }
}

/** Parses bullet list memories (`- [type] text` or `- text`), filtering transient/credential-like items. */
export function parseMemoryMarkdown(raw: string): ParsedMemoryMarkdown {
  let body = raw.replace(/^\uFEFF/, '').replace(/\r\n/g, '\n')
  const fm = /^---\n([\s\S]*?)\n---\n?/.exec(body)
  if (fm) body = body.slice(fm[0].length)

  const rawItems: Array<{ type: z.infer<typeof MemoryType>; lines: string[] }> = []
  let current: { type: z.infer<typeof MemoryType>; lines: string[] } | null = null
  const flush = () => { if (current) { rawItems.push(current); current = null } }

  for (const line of body.split('\n')) {
    const bullet = /^[-*]\s+(.*)$/.exec(line)
    if (bullet) {
      flush()
      const text = bullet[1]!
      const typed = /^\[([a-z]+)\]\s+(.*)$/i.exec(text)
      if (typed && VALID_TYPES.has(typed[1]!.toLowerCase())) {
        current = { type: typed[1]!.toLowerCase() as z.infer<typeof MemoryType>, lines: [typed[2]!] }
      } else {
        current = { type: 'fact', lines: [text] }
      }
      continue
    }
    if (current && /^\s{2,}\S/.test(line)) {
      current.lines.push(line.slice(2))
      continue
    }
    if (line.trim() === '' || line.startsWith('#') || line.trim().startsWith('<!--')) flush()
  }
  flush()

  const entries: ParsedMemoryEntry[] = []
  const seen = new Set<string>()
  let skippedFiltered = 0
  let skippedDuplicates = 0
  let truncated = false

  for (const item of rawItems) {
    const content = item.lines.join('\n').replace(/\s*<!--[\s\S]*?-->\s*$/g, '').trim()
    if (!content) continue
    if (content.length > MAX_MEMORY_CONTENT_CHARS || containsTransientRequest(content) || containsCredentialLikeData({
      content,
      type: item.type,
      confidence: 0.9,
      importance: 0.6,
      observedAt: '2026-01-01T00:00:00.000Z',
      tags: ['imported'],
      sources: [{ id: 'md-import-check', kind: 'imported', trust: 'imported' }]
    })) {
      skippedFiltered += 1
      continue
    }
    const key = normalizeKey(content)
    if (seen.has(key)) {
      skippedDuplicates += 1
      continue
    }
    seen.add(key)
    if (entries.length >= MAX_IMPORT_MEMORIES) {
      truncated = true
      continue
    }
    entries.push({ type: item.type, content })
  }
  return { entries, skippedFiltered, skippedDuplicates, truncated }
}

async function listActiveMemories(rooms: RoomRuntime, agentId: string): Promise<{ memories: MemoryRecord[]; truncated: boolean }> {
  if (!(await rooms.agentMemory.available())) return { memories: [], truncated: false }
  // Portable Markdown cannot preserve a Code grant or its project boundary.
  const now = Date.now()
  const portable = (m: MemoryRecord) => m.agentContext?.agentId === agentId &&
    !m.agentContext.codeProject && memoryLifecycleState(m, now) === 'active'
  const out: MemoryRecord[] = []
  let cursor: string | undefined
  for (let page = 0; page < 10; page += 1) {
    const listed = await rooms.agentMemory.list(agentId, { limit: 100, ...(cursor ? { cursor } : {}), includeDeleted: false })
    for (let i = 0; i < listed.memories.length; i += 1) {
      const m = listed.memories[i]!.memory
      if (!portable(m)) continue
      out.push(m)
      if (out.length >= MAX_EXPORT_MEMORIES) {
        const moreInPage = listed.memories.slice(i + 1).some(({ memory: rest }) =>
          portable(rest))
        return { memories: out, truncated: moreInPage || Boolean(listed.nextCursor) }
      }
    }
    if (!listed.nextCursor) break
    cursor = listed.nextCursor
  }
  return { memories: out, truncated: false }
}

export async function exportAgentMarkdownBundle(rooms: RoomRuntime, agentId: string): Promise<AgentMarkdownBundle> {
  const agent = await rooms.agents.get(agentId)
  const exportedAt = new Date().toISOString()
  const { memories, truncated } = agent.executor ? { memories: [], truncated: false } : await listActiveMemories(rooms, agentId)
  return {
    agentId: agent.id,
    name: agent.name,
    title: agent.title,
    revision: agent.revision,
    exportedAt,
    memoryCount: memories.length,
    truncated,
    soulMarkdown: formatSoulMarkdown(agent, exportedAt),
    memoryMarkdown: formatMemoryMarkdown(agent, memories, exportedAt)
  }
}

/**
 * Imports SOUL.md (updates profile with optimistic revision check) and/or MEMORY.md
 * (queues entries as pending candidates so Kun's memory approval governance is preserved).
 */
export async function importAgentMarkdownBundle(
  rooms: RoomRuntime,
  agentId: string,
  raw: unknown
): Promise<ImportAgentMarkdownResult> {
  const input = ImportAgentMarkdownRequest.parse(raw)
  const receiptKey = agentStableId('agent-md-import', agentId, input.clientRequestId)
  const fingerprint = sha256(JSON.stringify({ agentId, input }))
  const replay = await rooms.deps.store.getRequest(receiptKey)
  if (replay) {
    if (replay.fingerprint !== fingerprint) throw new RoomStoreConflictError('markdown import request changed')
    return replay.result as ImportAgentMarkdownResult
  }

  let agent = await rooms.agents.get(agentId)
  if (input.memoryMarkdown !== undefined) {
    if (agent.executor) throw new RoomStoreConflictError('External coding Agents do not store Kun long-term memory')
    if (!(await rooms.agentMemory.available())) throw new RoomStoreConflictError('agent memory is disabled')
  }

  const parsedSoul = input.soulMarkdown !== undefined ? parseSoulMarkdown(input.soulMarkdown) : undefined
  const parsedMemory = input.memoryMarkdown !== undefined ? parseMemoryMarkdown(input.memoryMarkdown) : undefined

  let profileUpdated = false
  if (parsedSoul) {
    const patch: Record<string, unknown> = {
      clientRequestId: agentStableId('agent-md-soul', agentId, input.clientRequestId),
      expectedRevision: input.expectedRevision!
    }
    if (parsedSoul.instructions !== undefined) patch.instructions = parsedSoul.instructions
    if (parsedSoul.name !== undefined) patch.name = parsedSoul.name
    if (parsedSoul.title !== undefined) patch.title = parsedSoul.title
    const updated = await rooms.agents.update(agentId, patch)
    agent = updated.agent
    profileUpdated = true
  }

  const candidateIds: string[] = []
  let skippedDuplicates = parsedMemory?.skippedDuplicates ?? 0
  const skippedFiltered = parsedMemory?.skippedFiltered ?? 0
  const truncated = parsedMemory?.truncated ?? false

  if (parsedMemory && parsedMemory.entries.length > 0) {
    const { memories: existingMemories } = await listActiveMemories(rooms, agentId)
    const existingKeys = new Set(existingMemories.map((record) => normalizeKey(record.content)))
    const pendingRows = await rooms.deps.store.list<AgentMemoryCandidate>('agent_memory_job', {
      participantAgentId: agentId, phase: 'candidate', status: ['pending', 'conflicted'], limit: 200
    })
    for (const row of pendingRows) existingKeys.add(normalizeKey(row.value.candidate.content))

    const { room } = await openAgentConversation(rooms.agents, rooms.service, agentId)
    const now = new Date().toISOString()
    const runId = agentStableId('agent-md-run', agentId, input.clientRequestId)
    const checks: Array<{ kind: 'agent_memory_job'; id: string; expectedRevision: null }> = []
    const puts: Array<{ kind: 'agent_memory_job'; id: string; roomId: string; value: AgentMemoryCandidate }> = []

    for (const entry of parsedMemory.entries) {
      const key = normalizeKey(entry.content)
      if (existingKeys.has(key)) {
        skippedDuplicates += 1
        continue
      }
      existingKeys.add(key)
      const contentHash = sha256(entry.content)
      const candidateId = agentStableId('agent-memory-md-cand', runId, contentHash)
      if (await rooms.deps.store.get('agent_memory_job', candidateId)) {
        candidateIds.push(candidateId)
        continue
      }
      const record: AgentMemoryCandidate = {
        id: candidateId,
        phase: 'candidate',
        participantAgentId: agentId,
        roomId: room.id,
        rootRequestId: runId,
        status: 'pending',
        action: 'create',
        captureScope: { conversationId: room.id },
        reason: 'markdown_import',
        runId,
        sourceMessageIds: [],
        candidate: {
          content: entry.content,
          type: entry.type,
          confidence: 0.9,
          importance: 0.6,
          observedAt: now,
          tags: ['imported'],
          sources: [{
            id: agentStableId('md-src', contentHash).slice(0, 64),
            kind: 'imported',
            trust: 'imported',
            locator: 'file:MEMORY.md',
            excerpt: entry.content.slice(0, 512),
            contentHash
          }]
        }
      }
      checks.push({ kind: 'agent_memory_job', id: candidateId, expectedRevision: null })
      puts.push({ kind: 'agent_memory_job', id: candidateId, roomId: room.id, value: record })
      candidateIds.push(candidateId)
    }

    const result: ImportAgentMarkdownResult = {
      profileUpdated,
      ...(profileUpdated ? { agent } : {}),
      memory: { candidatesCreated: puts.length, candidateIds, skippedDuplicates, skippedFiltered, truncated }
    }
    await rooms.deps.store.commit({
      requestId: receiptKey,
      fingerprint,
      checks,
      puts,
      ...(puts.length ? { events: [{ roomId: room.id, kind: 'agent.memory.updated', payload: { agentId } }] } : {}),
      result
    })
    return result
  }

  const result: ImportAgentMarkdownResult = {
    profileUpdated,
    ...(profileUpdated ? { agent } : {}),
    memory: { candidatesCreated: 0, candidateIds: [], skippedDuplicates, skippedFiltered, truncated }
  }
  await rooms.deps.store.commit({ requestId: receiptKey, fingerprint, checks: [], puts: [], result })
  return result
}
