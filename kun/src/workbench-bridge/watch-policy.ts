import { CHAT_ENTRY_ID } from '../agents/agent-chat-entry.js'
import { AgentFeaturesSchema, KUN_DEFAULT_AGENT_ID, type AgentIdentity } from '../contracts/agent-identities.js'
import type { WatchCandidate, WatchEntry } from '../contracts/session-watch.js'
import type { ThreadRecord } from '../contracts/threads.js'
import type { UserInputRequest } from '../ports/user-input-gate.js'
import { redactSecretText } from '../config/secret-redaction.js'
import { interactionFingerprint, interactionRoom } from '../rooms/room-interaction-store.js'
import { RoomStoreConflictError } from '../rooms/room-store.js'
import { WorkbenchBridge } from './bridge.js'
import { narrowWorkbenchCapabilities } from './dispatch-capabilities.js'
import { citableCodeThread } from './references.js'
import { hasUserSteering } from './disconnect-recovery.js'

export function conflict(text = '会话或跟进状态已变化，请刷新后重试。'): never { throw new RoomStoreConflictError(text) }
export const clip = (text: string, length = 600) => redactSecretText(text.slice(0, length))
export async function watchScope(bridge: WorkbenchBridge, roomId: string) {
  const { store } = bridge
  const entry = (await store.get<{ agentId: string; roomId: string }>('agent_bootstrap', CHAT_ENTRY_ID))?.value
  if (entry?.agentId !== KUN_DEFAULT_AGENT_ID || entry.roomId !== roomId ||
    !AgentFeaturesSchema.parse((await store.get('agent_features', 'features'))?.value ?? {}).identities) conflict('仅支持小 Kun 本人私聊。')
  const { value: room } = await interactionRoom(store, roomId)
  const member = room.members.find(m => m.id === room.defaultMemberId)
  if (room.deletedAt || room.archivedAt || room.conversationKind !== 'user_agent' || member?.participantAgentId !== entry.agentId ||
    !member.enabled || member.removedAt) conflict('小 Kun 已不可用。')
  const agent = (await store.get<AgentIdentity>('agent_identity', entry.agentId))?.value
  if (!agent || agent.archivedAt || agent.executor) conflict('请使用原生小 Kun。')
  const scope = await bridge.agentScope(agent.id)
  const cap = await narrowWorkbenchCapabilities(bridge, roomId, member.id)
  const allowed = (name: string) => !cap.blockedToolNames.includes(name) && !member.presetSnapshot?.blockedTools?.includes(name) &&
    (!cap.allowedToolNames || cap.allowedToolNames.includes(name)) && (!member.presetSnapshot?.allowedTools || member.presetSnapshot.allowedTools.includes(name))
  if (scope.policy.code === 'off' || !allowed('read_code_thread')) conflict('小 Kun 没有读取 Code 会话的权限。')
  const policy = room.privateExecutionPolicy
  const restricted = !!policy && (!['on-request', 'auto'].includes(policy.approvalPolicy) ||
    !['workspace-write', 'danger-full-access'].includes(policy.sandboxMode)) || cap.allowedReadPaths !== undefined || cap.allowedWritePaths !== undefined || !!cap.allowedToolNames || !!member.presetSnapshot?.allowedTools ||
    ['message_code_task', 'read', 'ls', 'glob', 'grep', 'design_open', 'write', 'edit', 'verify_changes', 'fast_context', 'user_input'].some(n => !allowed(n))
  return { scope, agent, room, member, restricted }
}
export type WatchScope = Awaited<ReturnType<typeof watchScope>>

export async function watchRoute(deps: WorkbenchBridge['deps'], access: WatchScope) {
  const { agentModelOptions } = await import('../agents/agent-models.js')
  const { main, mainAvailable } = await agentModelOptions(deps, access.agent, access.room.id)
  const provider = (await deps.modelSnapshot?.())?.providers.find(p => p.id === main.providerId)
  const available = mainAvailable && (!deps.modelSnapshot || provider && provider.kind === 'http' && provider.accountId === main.accountId)
  return { main, available, fingerprint: interactionFingerprint([main, provider?.baseUrl, provider?.endpoints]) }
}

/** Rechecks run project code. A repair is purposely narrower than the original
 * turn; derive this ceiling from the original grant, never from the last repair. */
export function canVerifyWatch(access: WatchScope, thread: ThreadRecord) {
  const origin = [...thread.turns].reverse().find(t => !t.sessionWatch)
  const personal = access.room.privateExecutionPolicy
  return !!origin && !access.restricted && !access.scope.allowedRoots && access.member.presetSnapshot?.toolPolicy !== 'readOnly' && personal?.sandboxMode === 'danger-full-access' && personal.approvalPolicy === 'auto' &&
    thread.sandboxMode === 'danger-full-access' && thread.approvalPolicy === 'auto' &&
    (origin.sandboxMode ?? thread.sandboxMode) === 'danger-full-access' && (origin.approvalPolicy ?? thread.approvalPolicy) === 'auto'
}

async function watchRestriction(bridge: WorkbenchBridge, access: WatchScope, thread: ThreadRecord,
  turn: ThreadRecord['turns'][number]): Promise<WatchCandidate['observeReason']> {
  if (access.restricted || [thread.sandboxMode, turn.sandboxMode].some(mode => mode && !['workspace-write', 'danger-full-access'].includes(mode)) ||
      [thread.approvalPolicy, turn.approvalPolicy].some(mode => mode && !['on-request', 'auto'].includes(mode))) return 'permissions'
  if (thread.additionalWorkspaces?.length) return 'workspace'
  if (thread.queueControl || thread.pendingExecutionConfig || thread.turns.some(t => t.status === 'queued') || hasUserSteering(turn)) return 'queue'
  if ([turn.harnessId, thread.harnessId].some(id => id && id !== 'kun')) return 'harness'
  if (thread.mode !== 'agent' || turn.guiDesignMode || turn.guiPlan || turn.mode === 'plan' || turn.orchestration === 'graph') return 'mode'
  if (thread.workbenchOrigin || turn.scheduledFor || turn.messageSource && !turn.sessionWatch ||
      thread.goal && thread.goal.status !== 'complete') return 'managed'
  // Code enables collaboration by default. Only an actual owner should exclude a
  // watch. Re-read on admission and every guard, even after collaboration is turned off.
  try {
    if (!bridge.deps.watchAutopilot) return 'unavailable'
    if (await bridge.deps.watchAutopilot(thread.id)) return 'autopilot'
    if (thread.collaboration?.enabled || thread.collaboration?.everEnabled || turn.collaborationEnabled) {
      if (!bridge.deps.watchWorkerBusy) return 'unavailable'
      if (await bridge.deps.watchWorkerBusy(thread.id, turn.id)) return 'workers'
    }
  } catch { return 'unavailable' }
}

export async function watchCandidate(bridge: WorkbenchBridge, access: WatchScope, thread: ThreadRecord | null, hydrate = false): Promise<WatchCandidate | undefined> {
  if (!citableCodeThread(thread) || thread.status === 'archived' || thread.relation !== 'primary' || thread.ownerExtensionId ||
      !thread.workspace || !WorkbenchBridge.withinAgentLimits(access.scope, thread.workspace)) return
  const turn = thread.turns.at(-1)
  if (!turn || turn.imContext || turn.clientSurface === 'im' || turn.paperContext || turn.admissionPending) return
  const root = await bridge.resolveDirectory(thread.workspace)
  if (!root || !WorkbenchBridge.withinAgentLimits(access.scope, root)) return
  const observeReason = await watchRestriction(bridge, access, thread, turn)
  const state = bridge.deps.approvals.pending(thread.id).length ? '等待权限审批' : bridge.deps.inputs.pending(thread.id).length ? '等待回答'
    : ({ queued: '排队中', running: '进行中', completed: '本轮已完成', aborted: '已中止', failed: '运行失败' })[turn.status]
  const requirement = await watchRequirement(bridge, thread, hydrate)
  return { threadId: thread.id, turnId: turn.id, title: clip(thread.title, 180), workspace: thread.workspace,
    state, requirement, observeOnly: !!observeReason, observeReason }
}

// Hybrid metadata intentionally has no prompt. Read the pinned user message, not the
// assistant reply, a background continuation, or the instruction sent by a watch.
export async function watchRequirement(bridge: WorkbenchBridge, thread: ThreadRecord, hydrate: boolean) {
  const turns = thread.turns.filter(t => !t.messageSource && !t.sessionWatch && !t.scheduledFor && !t.imContext && !t.paperContext)
  const source = turns.at(-1)
  if (!source) return ''
  const sessions = bridge.deps.sessions
  const read = async (turn: typeof source) => {
    if (turn.prompt?.trim() || !hydrate) return turn.prompt?.trim() ?? ''
    const items = sessions.loadItemPage ? (await sessions.loadItemPage(thread.id, {
      turnId: turn.id, anchorTurnId: turn.id, maxItems: 2, maxBytes: 32768 })).items : await sessions.loadItems(thread.id)
    const user = items.find(i => i.kind === 'user_message' && i.threadId === thread.id && i.turnId === turn.id && !i.messageSource && !i.watchAction && i.role === 'user')
    return user?.kind === 'user_message' ? user.text.trim() : ''
  }
  let text = await read(source)
  // Resolve short references like “按这个设计实现” without pulling unrelated older tasks into scope.
  if (text && text.length <= 80 && /^(?:继续|接着|按(?:照)?(?:这|上|刚|原)|就按|照着|同上|再改|帮我继续|go ahead|continue|implement (?:this|that)|as (?:above|discussed))/i.test(text)) {
    const prior = turns.at(-2)
    const previous = prior && await read(prior)
    if (previous) text = `${previous.slice(0, 1000)}\n${text}`
  }
  return clip(text, 1200)
}

// Bind the single-select UI to its full request including descriptions, not just a recycled input id.
export function watchInput(request: UserInputRequest) {
  const q = request.questions[0]
  if (!q || request.questions.length !== 1 || q.selectionMode === 'multiple' || q.options.length < 2 || q.options.length > 8 ||
    q.options.some(o => !o.label.trim() || o.label.length > 160 || o.label === 'Other') || new Set(q.options.map(o => o.label)).size !== q.options.length) return
  return { id: request.id, question: clip(q.question), options: q.options.map(o => clip(o.label, 160)), descriptions: q.options.map(o => clip(o.description)) }
}
export const inputFingerprint = (r: UserInputRequest) => interactionFingerprint([r.id, r.threadId, r.turnId, r.itemId, r.prompt, r.questions, r.nativeQuestion, r.deadlineAtMs])

/** Only literal, affirmative, reversible presentation preferences. A model vote never grants permission. */
export function safePreference(entry: WatchEntry, request: UserInputRequest, option: number, evidence?: string) {
  const q = request.questions[0], label = q?.options[option]?.label.trim()
  if (!watchInput(request) || !label || !evidence || evidence.length < 3 || !entry.requirement.includes(evidence) ||
      !evidence.includes(label) || !/排序|排列|布局|列表|主题|颜色|字号|间距|对齐|显示格式|日期格式|sort order|layout|theme|font size|alignment/i.test(q.question) ||
      !/^(?:按)?(?:最近活跃(?:时间)?(?:优先)?|创建时间|更新时间|升序|降序|从新到旧|从旧到新|深色|浅色|跟随系统|左对齐|右对齐|居中|列表|网格|单列|双列|紧凑|宽松|小号|中号|大号|\d{1,2}px|dark|light|ascending|descending|grid|list|center|left|right)$/i.test(label)) return false
  if (/不|别|禁|否|不要|勿|避免|不能|除外|改为|取消|no\b|not\b|instead|avoid|don't|[?？]/i.test(entry.requirement) ||
      q.options.some((o, i) => i !== option && entry.requirement.includes(o.label))) return false
  return !/批准|授权|同意|权限|实施|开发|实现|执行|命令|运行|提交|发布|部署|删除|移除|上传|外发|覆盖|重置|密钥|密码|付费|支付|生产|数据|隐私|帐号|账户|安全|合并|推送|sudo|delete|approv|permission|implement|run\b|deploy|publish|push|merge|token|secret|password|pay|send|https?:|[<>`]/i.test(JSON.stringify([request.prompt, request.questions]))
}
