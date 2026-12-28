import type { AttachmentAliases } from '../contracts/attachment-aliases.js'
import { graphSource } from '../shared/ultra-routing.js'
import { createHash } from 'node:crypto'
import { PaperTurnContextSchema, type PaperTurnContext } from '../contracts/paper-turn-context.js'
import type { HarnessGatewayBinding } from '../contracts/harness-gateway-binding.js'
import type {
  ActingTurnModelRoute,
  GuiDesignArtifactContextJson,
  GuiPlanContextJson,
  InterruptedTurnResume,
  ScheduleMissedPolicy,
  Turn,
  TurnClientSurface,
  TurnReasoningEffort,
  SubagentResumeRequest,
  TurnServiceTier,
  TurnStatus
} from '../contracts/turns.js'
import type {
  ApprovalPolicy,
  ApprovalReviewer,
  SandboxMode
} from '../contracts/policy.js'
import type { GraphOrchestrationStrategy } from '../contracts/graph.js'
import type { HarnessCredentialMode } from '../contracts/harness.js'
import type { ThreadMode } from '../contracts/threads.js'
import type { TurnItem, UserMessageSource } from '../contracts/items.js'
import type { ComposerContextAttachmentJson } from '../contracts/composer-context.js'
import type {
  DesignDocumentTarget,
  DesignTaskProfile
} from '../contracts/design-task-profile.js'
import type { WriteTurnContext } from '../contracts/write-turn-context.js'

export type TurnEntity = Turn

export function createTurnRecord(input: {
  id: string
  threadId: string
  clientRequestId?: string
  clientRequestFingerprint?: string
  admissionPending?: boolean
  paperContext?: PaperTurnContext
  prompt: string
  messageSource?: UserMessageSource
  subagentResume?: SubagentResumeRequest
  interruptedResume?: InterruptedTurnResume
  model?: string
  providerId?: string
  harnessId?: string
  collaborationEnabled?: boolean
  gatewayBinding?: HarnessGatewayBinding
  credentialMode?: HarnessCredentialMode
  harnessAgentId?: string
  harnessSettings?: Record<string, string | boolean>
  accountId?: string
  actingModelRoute?: ActingTurnModelRoute
  reasoningEffort?: TurnReasoningEffort
  serviceTier?: TurnServiceTier
  clientSurface?: TurnClientSurface
  approvalPolicy?: ApprovalPolicy
  sandboxMode?: SandboxMode
  approvalReviewer?: ApprovalReviewer
  attachmentIds?: string[]
  attachmentAliases?: AttachmentAliases
  composerContexts?: ComposerContextAttachmentJson[]
  guiPlan?: GuiPlanContextJson
  guiDesignCanvas?: boolean
  guiExcalidrawCanvas?: boolean
  guiDesignMode?: boolean
  guiBlender?: boolean
  guiCodeLearning?: boolean
  agentSurface?: 'code' | 'write' | 'design'
  designProfile?: DesignTaskProfile
  designDocumentTarget?: DesignDocumentTarget
  writeContext?: WriteTurnContext
  /** Turn-scoped persona text; stored so replay reconstructs the same request. */
  persona?: string
  guiDesignArtifact?: GuiDesignArtifactContextJson
  mode?: ThreadMode
  orchestration?: GraphOrchestrationStrategy
  disableUserInput?: boolean
  imContext?: boolean
  planBuild?: boolean
  workspaceCheckpointId?: string
  workspaceCheckpointRequestId?: string
  extensionBudgetTokenBaseline?: number
  graphPlanningLifecycle?: import('../contracts/turns.js').GraphPlanningLifecycle
  scheduledFor?: string
  scheduleTimeZone?: string
  scheduleMissedPolicy?: ScheduleMissedPolicy
  createdAt?: string
  status?: TurnStatus
}): TurnEntity {
  const paperContext = input.paperContext ? PaperTurnContextSchema.parse(input.paperContext) : undefined
  const model = input.model?.trim()
  const providerId = input.providerId?.trim()
  const accountId = input.accountId?.trim()
  const clientRequestId = input.clientRequestId?.trim()
  const reasoningEffort = normalizeReasoningEffort(input.reasoningEffort)
  return {
    id: input.id,
    threadId: input.threadId,
    ...(clientRequestId ? { clientRequestId } : {}),
    ...(input.clientRequestFingerprint
      ? { clientRequestFingerprint: input.clientRequestFingerprint }
      : {}),
    ...(input.admissionPending ? { admissionPending: true as const } : {}),
    status: input.status ?? 'queued',
    prompt: input.prompt,
    ...(paperContext ? {
      paperContext,
      paperContextSha256: createHash('sha256').update(JSON.stringify(paperContext)).digest('hex'),
      paperModelRequests: 0
    } : {}),
    ...(input.messageSource ? { messageSource: input.messageSource } : {}),
    ...(input.subagentResume ? { subagentResume: { ...input.subagentResume } } : {}),
    ...(input.interruptedResume ? { interruptedResume: { ...input.interruptedResume } } : {}),
    orchestration: input.orchestration ?? 'direct',
    ...(input.orchestration === 'graph' ? { orchestrationSource: graphSource(input) } : {}),
    steering: [],
    items: [],
    attachmentIds: [...(input.attachmentIds ?? [])],
    ...(input.attachmentAliases !== undefined ? { attachmentAliases: structuredClone(input.attachmentAliases) } : {}),
    composerContexts: [...(input.composerContexts ?? [])],
    activeSkillIds: [],
    injectedMemoryIds: [],
    injectedMemorySummaries: [],
    injectedDirectiveIds: [],
    injectedDirectiveSummaries: [],
    injectedInstructionSources: [],
    ...(model ? { model } : {}),
    ...(providerId ? { providerId } : {}),
    ...(input.harnessId?.trim() ? { harnessId: input.harnessId.trim() } : {}),
    ...(input.collaborationEnabled !== undefined
      ? { collaborationEnabled: input.collaborationEnabled } : {}),
    ...(input.credentialMode ? { credentialMode: input.credentialMode } : {}),
    ...(input.harnessAgentId?.trim() ? { harnessAgentId: input.harnessAgentId.trim() } : {}),
    ...(input.harnessSettings && Object.keys(input.harnessSettings).length
      ? { harnessSettings: { ...input.harnessSettings } } : {}),
    ...(input.gatewayBinding ? { gatewayBinding: structuredClone(input.gatewayBinding) } : {}),
    ...(accountId ? { accountId } : {}),
    ...(input.actingModelRoute ? { actingModelRoute: { ...input.actingModelRoute } } : {}),
    ...(reasoningEffort ? { reasoningEffort } : {}),
    ...(input.serviceTier ? { serviceTier: input.serviceTier } : {}),
    ...(input.clientSurface ? { clientSurface: input.clientSurface } : {}),
    ...(input.approvalPolicy ? { approvalPolicy: input.approvalPolicy } : {}),
    ...(input.paperContext ? { sandboxMode: 'read-only' as const } : input.sandboxMode ? { sandboxMode: input.sandboxMode } : {}),
    ...(input.approvalReviewer ? { approvalReviewer: input.approvalReviewer } : {}),
    ...(input.guiPlan ? { guiPlan: input.guiPlan } : {}),
    ...(input.guiDesignCanvas ? { guiDesignCanvas: true } : {}),
    ...(input.guiExcalidrawCanvas ? { guiExcalidrawCanvas: true } : {}),
    ...(input.guiDesignMode ? { guiDesignMode: true } : {}),
    ...(input.clientSurface === 'gui' && input.guiBlender ? { guiBlender: true } : {}),
    ...(input.clientSurface === 'gui' && input.guiCodeLearning !== undefined
      ? { guiCodeLearning: input.guiCodeLearning } : {}),
    ...(input.agentSurface ? { agentSurface: input.agentSurface } : {}),
    ...(input.designProfile ? { designProfile: input.designProfile } : {}),
    ...(input.designDocumentTarget ? { designDocumentTarget: input.designDocumentTarget } : {}),
    ...(input.writeContext ? { writeContext: input.writeContext } : {}),
    ...(input.persona?.trim() ? { persona: input.persona.trim() } : {}),
    ...(input.guiDesignArtifact ? { guiDesignArtifact: input.guiDesignArtifact } : {}),
    ...(input.mode ? { mode: input.mode } : {}),
    ...(input.disableUserInput ? { disableUserInput: true } : {}),
    ...(input.imContext ? { imContext: true } : {}),
    ...(input.planBuild ? { planBuild: true } : {}),
    ...(input.workspaceCheckpointId ? { workspaceCheckpointId: input.workspaceCheckpointId } : {}),
    ...(input.workspaceCheckpointRequestId
      ? { workspaceCheckpointRequestId: input.workspaceCheckpointRequestId }
      : {}),
    ...(input.extensionBudgetTokenBaseline !== undefined
      ? {
          extensionBudgetTokenBaseline: input.extensionBudgetTokenBaseline,
          extensionModelRequests: 0,
          extensionToolInvocations: 0
        }
      : {}),
    ...(input.graphPlanningLifecycle
      ? { graphPlanningLifecycle: { ...input.graphPlanningLifecycle } }
      : {}),
    ...(input.scheduledFor ? { scheduledFor: input.scheduledFor } : {}),
    ...(input.scheduleTimeZone?.trim() ? { scheduleTimeZone: input.scheduleTimeZone.trim() } : {}),
    ...(input.scheduleMissedPolicy ? { scheduleMissedPolicy: input.scheduleMissedPolicy } : {}),
    createdAt: input.createdAt ?? new Date().toISOString()
  }
}

function normalizeReasoningEffort(effort: TurnReasoningEffort | undefined): TurnReasoningEffort | undefined {
  return effort && effort !== 'auto' ? effort : undefined
}

export function appendTurnItem(turn: TurnEntity, item: TurnItem): TurnEntity {
  if (turn.items.some((existing) => existing.id === item.id)) {
    return {
      ...turn,
      items: turn.items.map((existing) => (existing.id === item.id ? item : existing))
    }
  }
  return { ...turn, items: [...turn.items, item] }
}

export function replaceTurnItem(
  turn: TurnEntity,
  itemId: string,
  patch: Partial<TurnItem>
): TurnEntity {
  return {
    ...turn,
    items: turn.items.map((existing) =>
      existing.id === itemId ? ({ ...existing, ...patch } as TurnItem) : existing
    )
  }
}

export function startTurn(turn: TurnEntity, startedAt?: string): TurnEntity {
  return {
    ...turn,
    status: 'running',
    startedAt: startedAt ?? new Date().toISOString()
  }
}

export function finishTurn(
  turn: TurnEntity,
  status: Extract<TurnStatus, 'completed' | 'failed' | 'aborted'>,
  finishedAt?: string
): TurnEntity {
  return {
    ...turn,
    status,
    finishedAt: finishedAt ?? new Date().toISOString(),
    steering: []
  }
}
