import { z } from 'zod'
import type { MemoryRecord } from '../contracts/memory.js'

type NodePathModule = typeof import('node:path')
type RuntimeProcess = {
  platform?: string
  getBuiltinModule?: (id: string) => unknown
}

// This module is also pulled into the renderer through memory contracts, so it
// cannot statically import node:path. Runtime enforcement still uses the real
// Node implementation whenever the host builtin is available.
const runtimeProcess = typeof process === 'undefined' ? undefined : process as unknown as RuntimeProcess
const nodePath = runtimeProcess?.getBuiltinModule?.('node:path') as NodePathModule | undefined

function normalizeAbsoluteSegments(segments: string[]): string[] {
  const normalized: string[] = []
  for (const segment of segments) {
    if (!segment || segment === '.') continue
    if (segment === '..') {
      normalized.pop()
      continue
    }
    normalized.push(segment)
  }
  return normalized
}

function normalizeFallbackPosixRoot(path: string): string {
  const segments = normalizeAbsoluteSegments(path.split('/'))
  return '/' + segments.join('/')
}

function normalizeFallbackWindowsRoot(path: string): string | undefined {
  const input = path.replace(/\//g, '\\')
  const drive = input.match(/^([A-Za-z]):\\(.*)$/)
  if (drive) {
    const segments = normalizeAbsoluteSegments((drive[2] ?? '').split('\\'))
    return `${drive[1]}:\\${segments.join('\\')}`
  }
  if (input.startsWith('\\\\')) {
    const parts = input.slice(2).split('\\').filter(Boolean)
    if (parts.length >= 2) {
      const [server, share, ...rest] = parts
      if (!server || !share || server === '.' || server === '..' || share === '.' || share === '..') return undefined
      const segments = normalizeAbsoluteSegments(rest)
      return `\\\\${server}\\${share}\\${segments.join('\\')}`
    }
    const segments = normalizeAbsoluteSegments(parts)
    return `\\${segments.join('\\')}`
  }
  if (input.startsWith('\\')) {
    const segments = normalizeAbsoluteSegments(input.split('\\'))
    return `\\${segments.join('\\')}`
  }
  return undefined
}

function fallbackWindowsPath(path: string): boolean {
  return /^[A-Za-z]:[\\/]/.test(path) || path.startsWith('\\')
}

const Id = z.string().min(1).max(128)
// The host authorizes a real project root. Never infer a grant from cwd, a parent or a worktree.
export function normalizeCodeProject(path?: string): string | undefined {
  if (!path || path.includes('\0')) return undefined
  if (nodePath) {
    if (!nodePath.isAbsolute(path)) return undefined
    const root = nodePath.resolve(path)
    return runtimeProcess?.platform === 'win32' ? root.toLowerCase() : root
  }
  if (fallbackWindowsPath(path)) {
    return normalizeFallbackWindowsRoot(path)?.toLowerCase()
  }
  if (!path.startsWith('/')) return undefined
  return normalizeFallbackPosixRoot(path)
}
const CodeProject = z.string().min(1).max(4096).refine((path) => !!normalizeCodeProject(path),
  'expected an absolute Code project').transform((path) => normalizeCodeProject(path)!)
export const AgentMemoryOwnershipSchema = z.object({
  schemaVersion: z.literal(1), agentId: Id, sourceConversationId: Id,
  sourceRootRequestId: Id.optional(), sourceHandoffId: Id.optional(), sourceTaskId: Id.optional(),
  codeProject: CodeProject.optional(),
  shared: z.boolean().default(false),
  sharedConversationIds: z.array(Id).max(100).default([]),
  sharedProjectRoots: z.array(z.string().min(1).max(4096)).max(100).default([]),
  locked: z.boolean().default(false), originFingerprint: z.string().max(128).optional(),
  lastOperationId: z.string().max(128).optional()
}).strict()
// A namespaced marker in an existing optional field keeps stored records readable
// across upgrades. It is not a grant; the caller must still prove owner and root.
export const ROUTINE_MEMORY_PREFIX = 'routine-fact-v1:'
export const AgentMemoryAccessSchema = z.object({
  agentId: Id, conversationId: Id.optional(), handoffId: Id.optional(), taskId: Id.optional(),
  manage: z.boolean().optional(), excludeCode: z.boolean().optional(), operationId: Id.optional(),
  routine: z.literal(true).optional(),
  expectedFingerprint: z.string().regex(/^[a-f0-9]{64}$/).optional(),
  rebuildCodeSummary: z.literal(true).optional(),
  expectedImpact: z.object({ id: Id, extent: z.enum(['record_and_descendants', 'fact_chain']),
    fingerprint: z.string().regex(/^[a-f0-9]{64}$/) }).strict().optional()
}).strict()
export type AgentMemoryAccess = z.infer<typeof AgentMemoryAccessSchema>
export type AgentMemoryScope = { agent?: AgentMemoryAccess; workspace?: string; project?: string; projectIdentity?: string }

/** Ownership is checked even for list(all), mutations by ID and filesystem fallback. */
export function agentMemoryVisible(record: Pick<MemoryRecord, 'agentContext'>, access: AgentMemoryScope): boolean {
  const owner = record.agentContext, agent = access.agent
  if (!owner) return !agent
  if (!agent || owner.agentId !== agent.agentId) return false
  // Conversation management does not inherit recall sharing.
  if (agent.manage) return agent.conversationId === undefined || owner.sourceConversationId === agent.conversationId
  const routine = owner.originFingerprint?.startsWith(ROUTINE_MEMORY_PREFIX) ?? false
  if (agent.routine) return routine && !agent.taskId && !agent.handoffId && !owner.sourceTaskId && !owner.sourceHandoffId &&
    owner.sourceConversationId === agent.conversationId && (!owner.codeProject ||
      !agent.excludeCode && owner.codeProject === normalizeCodeProject(access.project))
  if (routine) return false
  if (owner.codeProject !== undefined) {
    return !agent.excludeCode && owner.sourceConversationId === agent.conversationId && owner.codeProject === normalizeCodeProject(access.project) &&
      (!owner.sourceTaskId || owner.sourceTaskId === agent.taskId) && (!owner.sourceHandoffId || owner.sourceHandoffId === agent.handoffId)
  }
  if (owner.shared) return true
  if (owner.sharedConversationIds.includes(agent.conversationId ?? '') ||
    owner.sharedProjectRoots.includes(access.project ?? access.workspace ?? '')) return true
  if (owner.sourceTaskId) return owner.sourceTaskId === agent.taskId
  return owner.sourceHandoffId ? owner.sourceHandoffId === agent.handoffId
    : owner.sourceConversationId === agent.conversationId
}

/** Apply before FTS ranking, candidate LIMIT and document materialization. */
export function agentMemoryScopeSql(where: string[], params: Record<string, unknown>,
  access: AgentMemoryScope, prefix = ''): void {
  const field = (key: string) => "json_extract(" + prefix + "record_json,'$.agentContext." + key + "')"
  if (!access.agent) { where.push(field('agentId') + ' IS NULL'); return }
  params.agentOwnerId = access.agent.agentId
  where.push(field('agentId') + '=@agentOwnerId')
  if (access.agent.manage) {
    if (access.agent.conversationId !== undefined) {
      params.agentConversationId = access.agent.conversationId
      where.push(field('sourceConversationId') + '=@agentConversationId')
    }
    return
  }
  params.agentConversationId = access.agent.conversationId ?? ''
  params.agentCodeProject = access.agent.excludeCode ? null : normalizeCodeProject(access.project) ?? null
  params.routinePrefix = ROUTINE_MEMORY_PREFIX
  const routine = `instr(coalesce(${field('originFingerprint')}, ''), @routinePrefix) = 1`
  if (access.agent.routine) {
    where.push(routine, `${field('sourceConversationId')} = @agentConversationId`,
      `${field('sourceTaskId')} IS NULL AND ${field('sourceHandoffId')} IS NULL`,
      `(${field('codeProject')} IS NULL OR ${field('codeProject')} = @agentCodeProject)`)
    if (access.agent.taskId || access.agent.handoffId) where.push('0 = 1')
    return
  }
  params.agentHandoffId = access.agent.handoffId ?? ''
  params.agentTaskId = access.agent.taskId ?? ''
  params.agentProjectRoot = access.project ?? access.workspace ?? ''
  where.push(`NOT (${routine})`)
  where.push(`((${field('codeProject')} = @agentCodeProject AND ${field('sourceConversationId')} = @agentConversationId
    AND (${field('sourceTaskId')} IS NULL OR ${field('sourceTaskId')} = @agentTaskId)
    AND (${field('sourceHandoffId')} IS NULL OR ${field('sourceHandoffId')} = @agentHandoffId))
    OR (${field('codeProject')} IS NULL AND (` + field('shared') + '=1 OR ' +
    '(EXISTS(SELECT 1 FROM json_each(' + prefix + "record_json,'$.agentContext.sharedConversationIds') a WHERE a.value=@agentConversationId)) OR " +
    '(EXISTS(SELECT 1 FROM json_each(' + prefix + "record_json,'$.agentContext.sharedProjectRoots') a WHERE a.value=@agentProjectRoot)) OR " +
    '(' + field('sourceTaskId') + ' IS NOT NULL AND ' + field('sourceTaskId') + '=@agentTaskId) OR ' +
    '(' + field('sourceTaskId') + ' IS NULL AND ' + field('sourceHandoffId') + ' IS NOT NULL AND ' + field('sourceHandoffId') + '=@agentHandoffId) OR ' +
    '(' + field('sourceTaskId') + ' IS NULL AND ' + field('sourceHandoffId') + ' IS NULL AND ' + field('sourceConversationId') + '=@agentConversationId))))')
}
