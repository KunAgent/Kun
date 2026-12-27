import { RoomExecutionPolicySchema } from './room-permissions.js'
import { z } from 'zod'
import { ConversationKind, ParticipantAgentId, AgentModelRef, KUN_DEFAULT_AGENT_ID } from './agent-identities.js'
import { SubagentProfileConfig } from './capabilities-core.js'
import { RoomAvatarReferenceSchema, RoomContentReferenceSchema } from './room-content.js'
import { AgentWorkbenchPolicySchema } from './workbench-policy.js'
import { AgentExecutorSchema } from './agent-executor.js'
import { TurnReasoningEffortSchema } from './turn-reasoning.js'

export const RoomIdSchema = z.string().min(1).max(128).regex(/^[A-Za-z0-9][A-Za-z0-9_-]*$/)
const Revision = z.number().int().nonnegative()
const Timestamp = z.string().datetime({ offset: true })
const UniqueIds = z.array(RoomIdSchema).max(100).refine(
  (ids) => new Set(ids).size === ids.length, 'duplicate identifiers'
)

export const RoomMemberSchema = z.object({
  participantAgentId: ParticipantAgentId.optional(),
  agentRevision: Revision.optional(),
  configuredReviewerAgentId: ParticipantAgentId.optional(),
  taskScopedMemory: z.boolean().optional(),
  agentInstructions: z.string().max(8000).optional(),
  /** Frozen from the Agent identity: how far this Agent may reach into Code and Work. */
  workbenchPolicy: AgentWorkbenchPolicySchema.optional(),
  /** Frozen from the Agent identity: an external engine runs this member's turns. */
  executor: AgentExecutorSchema.optional(),
  presetSnapshot: SubagentProfileConfig.nullable().optional(),
  id: RoomIdSchema,
  displayName: z.string().trim().min(1).max(80),
  presetId: z.string().min(1).max(256),
  role: z.enum(['coordinator', 'developer', 'reviewer', 'diagnostician']),
  roleNotes: z.string().max(8000).default(''),
  avatar: RoomAvatarReferenceSchema.optional(),
  agentTitle: z.string().max(160).optional(),
  fastModelRef: AgentModelRef.optional(),
  enabled: z.boolean().default(true),
  attention: z.enum(['all', 'mentions']).optional(),
  removedAt: Timestamp.optional(),
  defaultRepositoryId: RoomIdSchema.optional(),
  allowedRepositoryIds: UniqueIds.default([]),
  revision: Revision,
  modelRef: z.object({
    providerId: z.string().min(1).max(256),
    model: z.string().min(1).max(256),
    accountId: z.string().min(1).max(256).optional()
  }).strict().optional(),
  capabilityOverrides: z.object({
    allowedTools: z.array(z.string().min(1).max(256)).max(256).optional(),
    blockedTools: z.array(z.string().min(1).max(256)).max(256).default([]),
    blockedMcpServers: z.array(z.string().min(1).max(256)).max(100).default([]),
    blockedSkills: z.array(z.string().min(1).max(256)).max(100).default([]),
    skillsEnabled: z.boolean().optional()
  }).strict().optional(),
  reviewPolicy: z.object({
    reviewerMemberId: RoomIdSchema,
    allowAutomaticRework: z.boolean().default(false),
    maxReworkRounds: z.number().int().min(0).max(2).default(2)
  }).strict().optional()
}).strict()
export type RoomMember = z.infer<typeof RoomMemberSchema>

export const RoomRepositorySchema = z.object({
  id: RoomIdSchema,
  displayName: z.string().trim().min(1).max(120),
  displayPath: z.string().min(1).max(4096),
  canonicalRoot: z.string().min(1).max(4096),
  gitCommonDir: z.string().min(1).max(4096),
  defaultBaseRef: z.string().min(1).max(256).optional(),
  availability: z.enum(['available', 'missing', 'unverified'])
}).strict()
export type RoomRepository = z.infer<typeof RoomRepositorySchema>

/** A project owns one private Lead. Sharing does not grant execution or IM permission. */
export const RoomProjectSchema = z.object({
  goal: z.string().trim().min(1).max(4000),
  acceptance: z.string().trim().max(2000).default(''),
  memory: z.string().trim().max(8000).default(''),
  priority: z.union([z.literal(1), z.literal(2), z.literal(3)]).default(2),
  paused: z.boolean().default(false),
  shareWithKun: z.boolean().default(false),
  dailyBrief: z.boolean().default(false),
  notifyIm: z.boolean().default(false)
}).strict().refine(p => p.shareWithKun || !(p.dailyBrief || p.notifyIm), 'Enable project sharing before reminders')
export type RoomProject = z.infer<typeof RoomProjectSchema>

export const RoomSchema = z.object({
  project: RoomProjectSchema.optional(),
  conversationKind: ConversationKind.optional(),
  participantAgentIds: z.array(ParticipantAgentId).max(100).optional(),
  privateExecutionPolicy: RoomExecutionPolicySchema.optional(),
  privateModelRef: AgentModelRef.optional(),
  /** Model override within the external Agent's fixed engine and credential route. */
  privateExecutorModel: AgentExecutorSchema.shape.model.optional(),
  /** Reasoning effort for this private conversation's next turns; absent uses the model default. */
  privateReasoningEffort: TurnReasoningEffortSchema.optional(),
  privateWorkspace: z.string().max(4096).optional(),
  privateEpoch: z.number().int().nonnegative().optional(),
  /** Host-owned runtime rebuild generation; unlike privateEpoch, it retains transcript continuity. */
  privateContextGeneration: z.number().int().nonnegative().optional(),
  schemaVersion: z.literal(1),
  id: RoomIdSchema,
  name: z.string().trim().min(1).max(120),
  description: z.string().max(8000).default(''),
  avatar: RoomAvatarReferenceSchema.optional(),
  collaborationMode: z.enum(['autonomous', 'directed', 'peer']).default('autonomous'),
  maxDiscussionRounds: z.number().int().min(1).max(3).default(3),
  maxConcurrentTasks: z.number().int().min(1).max(2).default(2),
  pinned: z.boolean().default(false),
  archivedAt: Timestamp.optional(),
  deletedAt: Timestamp.optional(),
  defaultMemberId: RoomIdSchema,
  members: z.array(RoomMemberSchema).min(1).max(100),
  repositories: z.array(RoomRepositorySchema).max(100),
  revision: Revision,
  createdAt: Timestamp,
  updatedAt: Timestamp
}).strict().superRefine((room, ctx) => {
  const issue = (message: string): void => ctx.addIssue({ code: 'custom', message })
  const members = new Set(room.members.map((member) => member.id))
  const repositories = new Set(room.repositories.map((repository) => repository.id))
  const agents = room.members.filter((member) => member.participantAgentId && !member.removedAt).map((member) => member.participantAgentId)
  if (room.project && (room.conversationKind !== 'user_agent' || agents.length !== 1 || room.members.length !== 1 ||
    agents[0] === KUN_DEFAULT_AGENT_ID)) issue('a project requires a dedicated Lead')
  if (new Set(agents).size !== agents.length) issue('duplicate agent membership')
  if (members.size !== room.members.length) issue('duplicate member identifiers')
  if (repositories.size !== room.repositories.length) issue('duplicate repository identifiers')
  const active = (id: string): boolean => room.members.some(
    (member) => member.id === id && member.enabled && !member.removedAt
  )
  if (!active(room.defaultMemberId)) issue('default member must be enabled')
  for (const member of room.members) {
    if (member.allowedRepositoryIds.some((id) => !repositories.has(id))) {
      issue('member references an unknown repository')
    }
    if (member.defaultRepositoryId && !member.allowedRepositoryIds.includes(member.defaultRepositoryId)) {
      issue('default repository must be explicitly allowed')
    }
    if (member.reviewPolicy && (!active(member.reviewPolicy.reviewerMemberId) ||
      member.reviewPolicy.reviewerMemberId === member.id)) {
      issue('reviewer must be a different enabled member')
    }
  }
})
export type Room = z.infer<typeof RoomSchema>

export const SendRoomMessageSchema = z.object({
  /** Opt in only on the Conversations surface; never inferred from shared history. */
  projectAssistant: z.literal(true).optional(),
  clientRequestId: RoomIdSchema,
  rootRequestId: RoomIdSchema.optional(),
  executionIntent: z.enum(['auto', 'discussion', 'execute']).default('auto'),
  body: z.string().max(64000),
  mentionMemberIds: UniqueIds.default([]),
  replyToMessageId: RoomIdSchema.optional(),
  references: z.array(RoomContentReferenceSchema).max(20).optional(),
  pollInvitation: z.object({ pollId: RoomIdSchema, memberIds: UniqueIds }).strict().optional(),
  taskId: RoomIdSchema.optional(),
  designatedAgentIds: UniqueIds.optional(),
  executionAgentId: ParticipantAgentId.optional(),
  repositoryId: RoomIdSchema.optional(),
  attachmentIds: z.array(z.string().min(1).max(256)).max(20).default([])
}).strict().refine((value) => value.body.trim().length > 0 || value.attachmentIds.length > 0 || Boolean(value.references?.length),
  'message requires text or an attachment')
export type SendRoomMessage = z.infer<typeof SendRoomMessageSchema>

export const RoomMessageSchema = z.object({
  id: RoomIdSchema,
  roomId: RoomIdSchema,
  rootRequestId: RoomIdSchema.optional(),
  sourceRequestId: RoomIdSchema.optional(),
  originRunId: RoomIdSchema.optional(),
  originItemId: z.string().min(1).max(256).optional(),
  authorAgentId: ParticipantAgentId.optional(),
  handoffId: RoomIdSchema.optional(),
  displayThreadRootId: RoomIdSchema.optional(),
  replyCount: z.number().int().nonnegative().optional(),
  presentationKind: z.enum(['poll', 'choice', 'setup', 'proposal', 'reminder', 'app_connection', 'workbench_task', 'github_patrol', 'github_patrol_event']).optional(),
  /** Public delivery meaning; message status still tracks persistence/streaming. */
  deliveryPhase: z.enum(['start', 'progress', 'final']).optional(),
  appConnection: z.object({
    serverId: z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,127}$/),
    status: z.enum(['requested', 'connected', 'skipped']),
    resumed: z.boolean().default(false)
  }).strict().optional(),
  pollId: RoomIdSchema.optional(),
  proposalId: RoomIdSchema.optional(),
  reminderId: RoomIdSchema.optional(),
  workbenchLinkId: RoomIdSchema.optional(),
  references: z.array(RoomContentReferenceSchema).max(20).optional(),
  status: z.enum(['streaming', 'final', 'failed']).optional(),
  messageSeq: z.number().int().positive(),
  authorKind: z.enum(['user', 'member', 'system']),
  authorMemberId: RoomIdSchema.optional(),
  authorLabelSnapshot: z.string().max(120),
  body: z.string().max(64000),
  bodyRevision: Revision,
  mentionMemberIds: UniqueIds,
  replyToMessageId: RoomIdSchema.optional(),
  taskId: RoomIdSchema.optional(),
  attachmentIds: z.array(z.string().min(1).max(256)).max(20),
  clientRequestId: RoomIdSchema.optional(),
  requestFingerprint: z.string().regex(/^[a-f0-9]{64}$/).optional(),
  createdAt: Timestamp
}).strict()
export type RoomMessage = z.infer<typeof RoomMessageSchema>
