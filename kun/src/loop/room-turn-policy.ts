import { AGENT_HISTORY_TOOLS } from '../contracts/agent-work-tools.js'
import { AGENT_COLLABORATION_TOOLS } from '../agents/agent-handoff-tools.js'
import { DAILY_NOTES_TOOL_NAMES } from '../contracts/workbench-policy.js'
import { ROOM_REMINDER_TOOL_NAMES } from '../rooms/room-reminder-tools.js'
import { ROOM_APP_TOOL_NAMES } from '../rooms/room-app-connection-tools.js'
import { HIDDEN_ROOM_GOOGLE_MCP_IDS } from '../contracts/room-app-catalog.js'
import type { ThreadRecord } from '../contracts/threads.js'
import type { ToolHostContext } from '../ports/tool-host.js'
import { SUBAGENT_READ_ONLY_TOOL_NAMES } from '../contracts/capabilities-core.js'
import { intersectAllowedToolNames } from './continuation-instructions.js'
import { applyWorkbenchToolPolicy } from './workbench-turn-policy.js'

export function mergeRoomDeniedIds(...lists: Array<readonly string[] | undefined>): string[] {
  return [...new Set(lists.flatMap((list) => list ?? []))]
}

export function roomBlockedProviders(thread: ThreadRecord): string[] {
  const ids = thread.roomContext?.blockedProviderIds ?? []
  const hidden = thread.roomContext?.kind === 'conversation' && thread.roomContext.participantAgentId
    ? HIDDEN_ROOM_GOOGLE_MCP_IDS : []
  return mergeRoomDeniedIds(ids, [...ids, ...hidden].map((id) => id.startsWith('mcp:') ? id : `mcp:${id}`))
}

export function isDesktopDailyNotesTurn(context: ToolHostContext, thread: ThreadRecord): boolean {
  const turn = thread.turns.find(item => item.id === context.turnId)
  return context.clientSurface === 'gui' && !thread.roomContext && !context.imContext && !context.fastContext &&
    context.orchestration !== 'graph' && !context.messageSource && !context.subagentResume &&
    context.allowedReadPaths === undefined && context.allowedWritePaths === undefined &&
    (thread.relation === 'primary' || thread.relation === 'fork') && !thread.executionUnit &&
    !thread.ownerExtensionId && !thread.workbenchOrigin && !thread.taskWorkspaceId &&
    turn?.status === 'running' && (!turn.clientSurface || turn.clientSurface === 'gui') &&
    !turn.messageSource && !turn.imContext && turn.orchestration !== 'graph'
}

/** Re-applied to both discovery and actual execution, never a model instruction. */
export function applyRoomToolPolicy(context: ToolHostContext, thread: ThreadRecord): ToolHostContext {
  context = applyWorkbenchToolPolicy(context, thread)
  const policy = thread.roomContext
  if (!policy) {
    const guiDailyNotes = isDesktopDailyNotesTurn(context, thread)
    return guiDailyNotes || context.guiDailyNotes ? { ...context, guiDailyNotes } : context
  }
  const readOnly = !['execution', 'conversation'].includes(policy.kind) || thread.sandboxMode === 'read-only'
  const fullAccess = policy.kind === 'conversation' && thread.sandboxMode === 'danger-full-access'
  const unattendedCodexDiscussion = policy.kind === 'discussion' && thread.harnessId === 'codex' && thread.approvalPolicy === 'never'
  const discussionHostReads = policy.kind === 'discussion' && !unattendedCodexDiscussion && context.allowedReadPaths === undefined
  const agentTools = policy.participantAgentId ? [...AGENT_COLLABORATION_TOOLS] : []
  const peerTools = policy.kind === 'discussion' && policy.collaborationProtocol === 'peer'
    ? ['read_room_updates', 'send_room_message'] : []
  const pollTools = policy.kind === 'discussion' && policy.allowedToolNames?.includes('vote_room_poll') ? ['vote_room_poll'] : []
  // Drafting a proposal is a data-only room protocol; adoption stays a user route.
  const proposalTools = policy.participantAgentId && ['discussion', 'conversation'].includes(policy.kind) ? ['propose_room_action'] : []
  // Replying in a conversation is intrinsic: even read-only or setup-scoped
  // conversations must be able to publish their visible bubbles.
  const conversationTools = policy.kind === 'conversation' ? ['send_im_message'] : []
  // One-shot reminders belong to private agent conversations only; execution
  // still re-checks the reminders feature flag like the proposal tool.
  const reminderTools = policy.kind === 'conversation' && policy.participantAgentId ? [...ROOM_REMINDER_TOOL_NAMES] : []
  const dailyNotesTools = policy.kind === 'conversation' && policy.participantAgentId ? [...DAILY_NOTES_TOOL_NAMES] : []
  const historyTools = policy.kind === 'conversation' && policy.participantAgentId ? [...AGENT_HISTORY_TOOLS] : []
  const appTools = policy.kind === 'conversation' && policy.participantAgentId ? [...ROOM_APP_TOOL_NAMES] : []
  const intersected = intersectAllowedToolNames(context.allowedToolNames,
    intersectAllowedToolNames(policy.allowedToolNames ? [...policy.allowedToolNames, 'read_room_rules', 'read_room_playbook', ...peerTools, ...agentTools, ...conversationTools, ...proposalTools, ...reminderTools, ...dailyNotesTools, ...appTools, ...historyTools] : undefined, policy.kind === 'coordination' ? ['submit_room_plan', 'read_room_rules', 'read_room_playbook', ...agentTools] :
      readOnly ? [...SUBAGENT_READ_ONLY_TOOL_NAMES, 'read_room_rules', 'read_room_playbook', ...peerTools, ...pollTools, ...agentTools, ...conversationTools, ...proposalTools, ...reminderTools, ...dailyNotesTools, ...appTools, ...historyTools, ...(policy.kind === 'review' ? ['submit_room_review'] : [])] : undefined))
  // Replying is intrinsic to a conversation: a frozen setup or skill allow-list
  // must not drop the publication tool. Explicit blockedToolNames still wins
  // because it is enforced separately at resolution time.
  const allowed = policy.kind === 'conversation' && intersected && !intersected.includes('send_im_message')
    ? [...intersected, 'send_im_message'] : intersected
  return {
    ...context,
    roomStepKind: policy.kind, roomAgent: Boolean(policy.participantAgentId), roomParticipantAgentId: policy.participantAgentId,
    roomPeer: peerTools.length > 0,
    // Native escalations stay denied. Only assigned, workspace-scoped file reads may cross the Kun bridge.
    unattendedRoomReads: unattendedCodexDiscussion
      ? (['read', 'ls'] as const).filter((name) => policy.allowedToolNames?.includes(name) && allowed?.includes(name))
      : undefined,
    guiRoomExcalidrawCanvas: policy.kind === 'conversation' && context.clientSurface === 'gui' &&
      !readOnly && context.threadMode !== 'plan' && !context.guiPlan,
    workspace: thread.workspace,
    additionalWorkspaces: policy.kind === 'conversation' ? thread.additionalWorkspaces : undefined,
    knowledgeBases: policy.kind === 'conversation' ? thread.knowledgeBases : undefined,
    sandboxMode: readOnly ? 'read-only' : fullAccess ? 'danger-full-access' : 'workspace-write',
    approvalPolicy: thread.approvalPolicy,
    approvalReviewer: thread.approvalReviewer,
    // A writable conversation keeps the upstream memory policy: an explicit
    // user directive is stored through memory_create, which already requires
    // explicit approval. Other room kinds host peer or sub agents that must
    // not write the user's long-term memory, so they stay disabled.
    memoryPolicy: policy.kind === 'conversation' && !readOnly
      ? (context.memoryPolicy ?? { enabled: false })
      : { enabled: false },
    allowedToolNames: allowed,
    // Execution and review stay on one checkout. Discussion may read host
    // paths the user names; writes still cannot grow a new mutable root list.
    ...(fullAccess
      ? {
          ...(context.allowedReadPaths ? { allowedReadPaths: context.allowedReadPaths } : {}),
          allowHostReads: undefined
        }
      : discussionHostReads
        ? { allowHostReads: true, allowedReadPaths: undefined }
        : { allowedReadPaths: context.allowedReadPaths ?? ['.'], allowHostReads: undefined }),
    allowedWritePaths: readOnly ? [] : fullAccess ? context.allowedWritePaths : context.allowedWritePaths ?? ['.'],
    allowedSkillIds: policy.skillsEnabled === false ? [] : context.allowedSkillIds,
    blockedSkillIds: mergeRoomDeniedIds(context.blockedSkillIds, policy.blockedSkillIds),
    blockedProviderIds: mergeRoomDeniedIds(context.blockedProviderIds, roomBlockedProviders(thread)),
    blockedToolNames: mergeRoomDeniedIds(context.blockedToolNames, policy.blockedToolNames,
      readOnly ? ['delegate_task', 'generate_subagent'] : [],
      policy.kind === 'conversation' ? [] : ['create_goal'],
      policy.skillsEnabled === false ? ['load_skill', 'load_skill_asset'] : [])
  }
}
