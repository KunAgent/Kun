import { newAgentExecutionPolicy } from './agent-permission-snapshot.js'
import { randomUUID } from 'node:crypto'
import { z } from 'zod'
import { AgentIdentitySchema, AgentModelRef, KUN_DEFAULT_AGENT_ID } from '../contracts/agent-identities.js'
import { RoomProjectSchema, RoomSchema } from '../contracts/rooms.js'
import { agentStableId, type AgentIdentityService } from './agent-identity-service.js'
import { DEFAULT_AGENT_TEMPLATES, DIAGNOSTICIAN_AGENT_TEMPLATE } from './agent-defaults.js'
import { roomFingerprint } from '../rooms/room-service.js'
import { RoomStoreConflictError } from '../rooms/room-store.js'

export const CHAT_ENTRY_ID = 'private-chat-entry-v3'
export const QuickAgentRequest = z.object({ clientRequestId: z.string().min(1).max(128), name: z.string().trim().min(1).max(80).optional(),
  project: RoomProjectSchema.optional(), workspace: z.string().min(1).max(4096).optional(),
  maxActiveTasks: z.number().int().min(1).max(5).optional(),
  templateId: z.string().min(1).max(80).optional(), setupMode: z.enum(['chat', 'form']).optional(), modelRef: AgentModelRef.optional() }).strict()
const kun = { templateId: 'kun', templateVersion: 1, name: '小 Kun', title: '你的日常 AI 助手', defaultRole: 'developer' as const,
  presetId: 'general', avatar: { kind: 'builtin' as const, id: 'navigator' as const },
  instructions: '你是小 Kun，用户长期使用的 AI 助手。自然、简洁地交流，帮助问答、写作、研究、分析资料和处理文件。首次对话不铺陈自我介绍或能力清单，直接回应用户并推进一件具体的事。用户请求实际工作时，优先检查已有进行中的任务或会话，避免重复派发；使用当前可用工具完成并验证结果。确实缺少关键信息时，一次最多只问一个最关键的问题并给出选项。绝不编造文件路径、链接或未执行的验证结果。不要把普通聊天解释为代码评审或团队协调；工作目录是你的授权范围，资料与记忆不能扩大权限。' }
export async function chatEntryState(directory: AgentIdentityService) {
  const state = await directory.store.get<{ agentId: string; roomId: string; seen: boolean }>('agent_bootstrap', CHAT_ENTRY_ID)
  return { version: 3, initialized: Boolean(state), revision: state?.revision ?? null, ...state?.value }
}
export function projectLeadTemplate(goal: string) {
  if (/代码|开发|修复|编程|bug|implement|debug|refactor/i.test(goal)) return 'developer'
  if (/研究|调研|竞品|分析|research|compare/i.test(goal)) return 'researcher'
  if (/设计|原型|design|prototype/i.test(goal)) return 'designer'
  return 'coordinator'
}

export async function quickCreateAgent(directory: AgentIdentityService, raw: unknown, defaultEntry = false, validateModel?: (model: z.infer<typeof AgentModelRef>) => Promise<void>,
  validateWorkspace?: (path: string) => Promise<string>) {
  const input = QuickAgentRequest.parse(raw), store = directory.store
  const key = defaultEntry ? CHAT_ENTRY_ID : 'agent-quick:' + input.clientRequestId
  const fingerprint = roomFingerprint(defaultEntry ? { defaultEntry: true } : input)
  const previous = await store.getRequest(key)
  if (previous) {
    if (previous.fingerprint !== fingerprint) throw new RoomStoreConflictError('creation request changed')
    return previous.result as { agentId: string; roomId: string }
  }
  if ((input.workspace || input.maxActiveTasks) && !input.project) throw new Error('Project required')
  if (input.project) {
    if (defaultEntry || !input.name || input.setupMode || input.project.paused) throw new Error('Invalid project creation')
    input.templateId ??= projectLeadTemplate(input.project.goal)
    if (!['coordinator', 'developer', 'designer', 'researcher'].includes(input.templateId)) throw new Error('Invalid project Lead')
  }
  if (input.workspace && !validateWorkspace) throw new Error('Workspace validation unavailable')
  const privateWorkspace = input.workspace ? await validateWorkspace!(input.workspace) : undefined
  const interview = !defaultEntry && !input.templateId && input.setupMode !== 'form'
  if (interview && !input.modelRef) throw new RoomStoreConflictError('Choose a provider, account and model before creating this Agent')
  if (!(await directory.features()).identities) throw new RoomStoreConflictError('Agent conversations are disabled')
  const selected = defaultEntry ? kun : input.templateId ? [...DEFAULT_AGENT_TEMPLATES, DIAGNOSTICIAN_AGENT_TEMPLATE].find((item) => item.templateId === input.templateId) : undefined
  if (input.templateId && !selected) throw new Error('Agent template not found')
  const now = new Date().toISOString(), id = defaultEntry ? KUN_DEFAULT_AGENT_ID : 'agent-' + randomUUID()
  const { examples: _examples, ...template } = { examples: [] as string[], ...selected }
  const agent = AgentIdentitySchema.parse({ ...template, ...(input.modelRef ? { modelRef: input.modelRef } : {}), id, schemaVersion: 1, name: input.name ?? selected?.name ?? '新 Agent',
    instructions: selected?.instructions ?? kun.instructions.replace('你是小 Kun，', '你是'), createdAt: now, updatedAt: now, revision: 0,
    ...(input.project ? { workbench: { code: 'confirm', work: 'confirm', maxActiveTasks: input.maxActiveTasks ?? 2 } } : {}),
    ...(interview ? { setup: { status: 'pending' as const, startedAt: now } } : {}) })
  const roomId = agentStableId('agent-direct', id)
  const room = RoomSchema.parse({ schemaVersion: 1, id: roomId, name: agent.name, description: agent.title,
    ...(input.project ? { project: input.project, privateWorkspace } : {}),
    privateExecutionPolicy: newAgentExecutionPolicy(agent, directory.profiles()[agent.presetId]),
    conversationKind: 'user_agent', collaborationMode: 'peer', members: [directory.asMember(agent)], defaultMemberId: id,
    participantAgentIds: [id], repositories: [], revision: 0, createdAt: now, updatedAt: now })
  const result = { agentId: id, roomId }
  if (input.modelRef) await validateModel?.(input.modelRef)
  const committed = await store.commit({ requestId: key, fingerprint,
    checks: [{ kind: 'agent_identity', id, expectedRevision: null }, { kind: 'room', id: roomId, expectedRevision: null },
      ...(defaultEntry ? [{ kind: 'agent_bootstrap' as const, id: CHAT_ENTRY_ID, expectedRevision: null }] : [])],
    puts: [{ kind: 'agent_identity', id, value: agent }, { kind: 'room', id: roomId, roomId, value: room },
      ...(defaultEntry ? [{ kind: 'agent_bootstrap' as const, id: CHAT_ENTRY_ID, value: { ...result, seen: false } }] : [])],
    events: [{ roomId: 'agent-directory', kind: 'agent.created', payload: { id } }, { roomId, kind: 'room.created', payload: { id: roomId } }], result })
  return committed.result as typeof result
}
