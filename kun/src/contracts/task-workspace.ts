import { z } from 'zod'
import { ReviewRevisionSchema } from './review-revision.js'

/** Host-managed task workspaces. */

export const TaskWorkspaceIsolationSchema = z.enum([
  'worktree',     // host-created git worktree (default)
  'local',        // the user's own checkout (one-to-one default; workers need opt-in)
  'directory'     // non-git directory, no isolation
])
export type TaskWorkspaceIsolation = z.infer<typeof TaskWorkspaceIsolationSchema>

export const StartFromSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('default-branch') }).strict(),                 // repo default branch (origin/HEAD first, local fallback)
  z.object({ kind: z.literal('current-head') }).strict(),
  z.object({ kind: z.literal('branch'), name: z.string().min(1).max(256) }).strict(),
  z.object({ kind: z.literal('commit'), sha: z.string().regex(/^[a-f0-9]{7,64}$/) }).strict(),
  z.object({ kind: z.literal('remote-branch'), remote: z.string().max(128), name: z.string().max(256) }).strict(),
  z.object({ kind: z.literal('change-request'), number: z.number().int().positive() }).strict()   // P2
])
export type StartFrom = z.infer<typeof StartFromSchema>

export const TaskWorkspaceStateSchema = z.enum([
  'creating', 'setting-up', 'ready', 'failed',
  'captured', 'integrated', 'conflict', 'preserved', 'removed', 'orphaned'
])
export type TaskWorkspaceState = z.infer<typeof TaskWorkspaceStateSchema>

export const TaskWorkspaceProgressSchema = z.object({
  step: z.enum(['resolve', 'fetch', 'worktree', 'share', 'copy', 'setup']),
  message: z.string().max(256)
}).strict()
export type TaskWorkspaceProgress = z.infer<typeof TaskWorkspaceProgressSchema>

export const TaskWorkspaceSetupSchema = z.object({
  status: z.enum(['pending', 'running', 'succeeded', 'failed', 'skipped', 'not-approved']),
  logArtifactId: z.string().optional(),
  durationMs: z.number().int().nonnegative().optional()
}).strict()
export type TaskWorkspaceSetup = z.infer<typeof TaskWorkspaceSetupSchema>

/** Result of sharing/copying ignored paths into a new worktree. */
export const TaskWorkspaceEnvironmentFillSchema = z.object({
  shared: z.array(z.string().max(4_096)).max(256).default([]),
  copied: z.array(z.string().max(4_096)).max(256).default([]),
  skipped: z
    .array(z.object({
      path: z.string().max(4_096),
      reason: z.string().max(64)
    }).strict())
    .max(256)
    .default([]),
  warnings: z.array(z.string().max(256)).max(64).default([])
}).strict()
export type TaskWorkspaceEnvironmentFill = z.infer<typeof TaskWorkspaceEnvironmentFillSchema>

/** One CI check row from the forge's status rollup. */
export const ChangeRequestCheckSchema = z.object({
  name: z.string().max(256),
  status: z.enum(['pending', 'in_progress', 'completed']),
  /** Raw conclusion: success / failure / neutral / skipped / timed_out. */
  conclusion: z.string().max(64).optional(),
  detailsUrl: z.string().max(2_048).optional(),
  durationMs: z.number().int().nonnegative().optional()
}).strict()
export type ChangeRequestCheck = z.infer<typeof ChangeRequestCheckSchema>

/** Persisted change-request snapshot on the workspace record. */
export const ChangeRequestSnapshotSchema = z.object({
  provider: z.literal('github'),
  number: z.number().int().positive(),
  url: z.string().min(1).max(2_048),
  title: z.string().max(512),
  state: z.enum(['open', 'merged', 'closed']),
  isDraft: z.boolean().optional(),
  base: z.string().max(256).optional(),
  head: z.string().max(256).optional(),
  checks: z.array(ChangeRequestCheckSchema).max(200).default([]),
  checkedAt: z.string()
}).strict()
export type ChangeRequestSnapshot = z.infer<typeof ChangeRequestSnapshotSchema>

const WorkspaceOidSchema = z.string().regex(/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/)
const ReclaimVersionSchema = z.string().regex(/^[a-f0-9]{64}$/)
const ReclaimPathSchema = z.string().min(1).max(4_096).regex(/^[^\r\n\0]+$/)
const ReclaimWorkspaceIdSchema = z.string().regex(/^tws_[a-z0-9]{8,32}$/)
const GitFileIdentitySchema = z.tuple([
  z.string().regex(/^\d{1,30}$/), z.string().regex(/^\d{1,30}$/), z.string().regex(/^-?\d{1,30}$/)
])

export const TaskWorkspaceReclaimGitIdentitySchema = z.object({
  workspaceId: ReclaimWorkspaceIdSchema,
  path: ReclaimPathSchema,
  repositoryRoot: ReclaimPathSchema,
  branch: z.string().min(1).max(256),
  baseRevision: WorkspaceOidSchema,
  commonDir: ReclaimPathSchema,
  gitDir: ReclaimPathSchema,
  commonFile: GitFileIdentitySchema,
  adminFile: GitFileIdentitySchema,
  checkoutFile: GitFileIdentitySchema,
  dotGitFile: GitFileIdentitySchema
}).strict()

const ReclaimEvidenceFields = {
  version: z.literal(1), workspaceId: ReclaimWorkspaceIdSchema, baseRevision: WorkspaceOidSchema,
  tree: ReclaimVersionSchema
}
const ReclaimTargetRefSchema = z.string().min(12).max(4_096).startsWith('refs/heads/')
export const TaskWorkspaceDeliveryEvidenceSchema = z.discriminatedUnion('kind', [
  z.object({ ...ReclaimEvidenceFields, kind: z.literal('apply-patch'), patchDigest: ReclaimVersionSchema,
    targetRef: ReclaimTargetRefSchema, target: ReclaimVersionSchema }).strict(),
  z.object({ ...ReclaimEvidenceFields, kind: z.literal('merge-branch'), headRevision: WorkspaceOidSchema,
    targetRef: ReclaimTargetRefSchema }).strict(),
  z.object({ ...ReclaimEvidenceFields, kind: z.literal('no-change') }).strict(),
  z.object({ ...ReclaimEvidenceFields, kind: z.literal('research'),
    report: z.object({ path: ReclaimPathSchema, oid: ReclaimVersionSchema }).strict() }).strict()
])

const TaskWorkspaceReclaimGitEnvironmentSchema = z.record(
  ReclaimPathSchema.refine((path) => !path.includes('\\') && path.split('/').every((part) =>
    part && part !== '.' && part !== '..' && part !== '.git')),
  ReclaimVersionSchema
)

export const TaskWorkspaceAdeOwnershipSchema = z.object({
  kind: z.enum(['dispatch', 'worker']),
  ownerId: z.string().min(1).max(128),
  /** Explicitly reusable worktrees are never reclaimed automatically. */
  reusable: z.boolean().optional(),
  closedAt: z.string().datetime().optional()
}).strict()
export type TaskWorkspaceAdeOwnership = z.infer<typeof TaskWorkspaceAdeOwnershipSchema>

export const TaskWorkspaceReclamationSchema = z.object({
  status: z.enum(['pending', 'reclaiming', 'reclaimed', 'kept']),
  reason: z.string().max(2_048).optional(),
  eligibleAt: z.string().datetime().optional(),
  pinned: z.boolean().optional(),
  branchKept: z.boolean().optional(),
  /** Journal intent distinguishes an automatic retry from an explicit action. */
  operation: z.enum(['automatic', 'manual', 'discard']).optional(),
  requestVersion: ReclaimVersionSchema.optional(),
  /** Bound to the original branch tip before any physical changes. */
  branchTip: WorkspaceOidSchema.optional()
}).strict()
export type TaskWorkspaceReclamation = z.infer<typeof TaskWorkspaceReclamationSchema>

export const TaskWorkspaceReclaimPreviewSchema = z.object({
  workspaceId: z.string(),
  version: ReclaimVersionSchema,
  classification: z.enum(['safe', 'attention', 'in-use']),
  reason: z.string().max(2_048),
  estimatedBytes: z.number().int().nonnegative().optional(),
  eligibleAt: z.string().datetime().optional()
}).strict()
export type TaskWorkspaceReclaimPreview = z.infer<typeof TaskWorkspaceReclaimPreviewSchema>

export const ReclaimTaskWorkspaceRequestSchema = z.object({ version: ReclaimVersionSchema }).strict()
export const StorageReclaimRequestSchema = ReclaimTaskWorkspaceRequestSchema.extend({ deleteMergedBranch: z.literal(true).optional() })
export const KeepTaskWorkspaceRequestSchema = z.object({ keep: z.boolean() }).strict()

export const TaskWorkspaceRecordSchema = z.object({
  workspaceId: z.string().regex(/^tws_[a-z0-9]{8,32}$/),
  ownerThreadId: z.string().min(1),          // initiator: manager thread, one-to-one thread, or Graph thread
  unitId: z.string().optional(),             // bound execution unit
  /** Host-issued batch intent; never accepted on a workspace creation request. */
  parallelGroupId: z.string().min(1).optional(),
  label: z.string().max(120).optional(),
  isolation: TaskWorkspaceIsolationSchema,
  sourceRoot: z.string().max(4_096),         // project directory the user picked
  repositoryRoot: z.string().max(4_096).optional(),
  path: z.string().max(4_096),               // cwd the execution unit actually uses
  startFrom: StartFromSchema,
  baseRevision: z.string().regex(/^[a-f0-9]{40,64}$/).optional(),
  branch: z.string().max(256).optional(),
  /** Local branch merge-branch integration targets (none for detached starts). */
  targetBranch: z.string().max(256).optional(),
  headRevision: z.string().regex(/^[a-f0-9]{40,64}$/).optional(),
  state: TaskWorkspaceStateSchema,
  progress: TaskWorkspaceProgressSchema.optional(),
  setup: TaskWorkspaceSetupSchema,
  environmentFill: TaskWorkspaceEnvironmentFillSchema.optional(),
  changedFiles: z.array(z.string().max(4_096)).max(10_000).default([]),
  patchArtifactId: z.string().optional(),
  adeOwnership: TaskWorkspaceAdeOwnershipSchema.optional(),
  reclamation: TaskWorkspaceReclamationSchema.optional(),
  /** Server-captured allocation identity and the pre-setup environment baseline. */
  reclaimGitIdentity: TaskWorkspaceReclaimGitIdentitySchema.optional(),
  reclaimGitEnvironment: TaskWorkspaceReclaimGitEnvironmentSchema.optional(),
  deliveryEvidence: TaskWorkspaceDeliveryEvidenceSchema.optional(),
  delivery: z.discriminatedUnion('mode', [
    z.object({
      mode: z.literal('apply-patch'),
      baseRevision: WorkspaceOidSchema,
      patchDigest: ReclaimVersionSchema,
      patchArtifactId: z.string().optional()
    }).strict(),
    z.object({
      mode: z.literal('merge-branch'),
      baseRevision: WorkspaceOidSchema,
      headRevision: WorkspaceOidSchema,
      targetRef: z.string(),
      patchArtifactId: z.string().optional()
    }).strict()
  ]).optional(),
  /** Latest known forge change-request state; refreshed on poll. */
  changeRequest: ChangeRequestSnapshotSchema.optional(),
  lastError: z.string().max(2_048).optional(),
  /** User-facing recovery steps set alongside lastError on conflicts. */
  recovery: z.array(z.string().max(512)).max(8).optional(),
  createdAt: z.string().datetime(),
  updatedAt: z.string().datetime()
}).strict()
export type TaskWorkspaceRecord = z.infer<typeof TaskWorkspaceRecordSchema>

/** POST /v1/task-workspaces request body. */
export const CreateTaskWorkspaceRequestSchema = z.object({
  ownerThreadId: z.string().min(1).max(128),
  unitId: z.string().min(1).max(128).optional(),
  label: z.string().min(1).max(120).optional(),
  sourceRoot: z.string().min(1).max(4_096),
  isolation: TaskWorkspaceIsolationSchema.default('worktree'),
  startFrom: StartFromSchema.default({ kind: 'default-branch' })
}).strict()
export type CreateTaskWorkspaceRequest = z.infer<typeof CreateTaskWorkspaceRequestSchema>

/** POST /v1/task-workspaces/:id/integrate request body. */
export const IntegrateTaskWorkspaceRequestSchema = z.object({
  mode: z.enum(['apply-patch', 'merge-branch']).default('apply-patch'),
  /** Optional for legacy callers; new UI passes the reviewed preview token. */
  previewToken: z.string().regex(/^[a-f0-9]{64}$/).optional()
}).strict()
export type IntegrateTaskWorkspaceRequest = z.infer<typeof IntegrateTaskWorkspaceRequestSchema>

/** POST /v1/task-workspaces/:id/discard request body. */
export const DiscardTaskWorkspaceRequestSchema = z.object({
  confirm: z.literal(true).optional(),
  version: ReclaimVersionSchema.optional()
}).strict()
export type DiscardTaskWorkspaceRequest = z.infer<typeof DiscardTaskWorkspaceRequestSchema>

export const TaskWorkspaceIntegrateOutcomeSchema = z.enum([
  'applied', 'merged', 'needs_human', 'conflict'
])
export type TaskWorkspaceIntegrateOutcome = z.infer<typeof TaskWorkspaceIntegrateOutcomeSchema>

/** POST /v1/task-workspaces/:id/change-request body. */
export const CreateChangeRequestSchema = z.object({
  base: z.string().min(1).max(256).optional(),
  title: z.string().min(1).max(256).optional(),
  body: z.string().max(32_768).optional()
}).strict()
export type CreateChangeRequestRequest = z.infer<typeof CreateChangeRequestSchema>

/** `gh`/forge availability + the persisted or freshly read snapshot. */
export type ChangeRequestStatus = {
  available: boolean
  forge?: 'github' | 'gitlab' | 'other'
  /** Machine-stable reason when `available` is false. */
  reason?: 'no-remote' | 'forge-not-supported' | 'gh-not-installed' | 'gh-not-authed' | 'no-branch'
  /** Transient refresh failure detail (persisted snapshot still returns). */
  error?: string
  request?: ChangeRequestSnapshot
}

/**
 * GET /v1/task-workspaces/:id/integrate-preview response.
 * Computed with read-only git commands; never mutates workspace or repo.
 */
export const TaskWorkspaceIntegratePreviewSchema = z.object({
  canApplyPatch: z.boolean(),
  applyBlockReason: z.string().max(2_048).optional(),
  canMergeBranch: z.boolean(),
  mergeBlockReason: z.string().max(2_048).optional(),
  hasUncommitted: z.boolean(),
  hasRemote: z.boolean(),
  sourceRevision: ReviewRevisionSchema.optional(),
  targetRevision: ReviewRevisionSchema.optional(),
  targetBranchRevision: z.string().regex(/^[a-f0-9]{40,64}$/).optional(),
  previewToken: z.string().regex(/^[a-f0-9]{64}$/).optional()
}).strict()
export type TaskWorkspaceIntegratePreview = z.infer<typeof TaskWorkspaceIntegratePreviewSchema>

/** Preview returned with HTTP 409 when discard lacks `confirm: true`. */
export const TaskWorkspaceDiscardPreviewSchema = z.object({
  uncommittedFiles: z.number().int().nonnegative().optional(),
  unpushedCommits: z.number().int().nonnegative().optional(),
  version: ReclaimVersionSchema.optional(),
  reason: z.string().max(2_048).optional()
}).strict()
export type TaskWorkspaceDiscardPreview = z.infer<typeof TaskWorkspaceDiscardPreviewSchema>

export type PreservedBranchInfo = {
  branch: string
  lastCommit: string
  aheadBy: number
}

/**
 * Runtime event emitted on every progress/state transition, attached to
 * `threadId = ownerThreadId` so the ActivityStore can refresh the row's
 * workspace fields.
 */
export const TaskWorkspaceEventPayloadSchema = z.object({
  workspaceId: z.string().min(1).max(128),
  unitId: z.string().min(1).max(128).optional(),
  state: TaskWorkspaceStateSchema,
  progress: TaskWorkspaceProgressSchema.optional(),
  setup: TaskWorkspaceSetupSchema.optional(),
  reclamation: TaskWorkspaceReclamationSchema.optional(),
  workspace: z.object({
    path: z.string().max(4_096),
    sourceRoot: z.string().max(4_096).optional(),
    kind: TaskWorkspaceIsolationSchema,
    branch: z.string().max(256).optional()
  }).strict().optional()
}).strict()
export type TaskWorkspaceEventPayload = z.infer<typeof TaskWorkspaceEventPayloadSchema>

/** `<prefix><slug>-<workspaceId tail>`; non-ASCII labels collapse to `task`. */
export function taskBranchName(prefix: string, label: string, workspaceId: string): string {
  const slug = label
    .normalize('NFKD')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '')
    .slice(0, 40) || 'task'
  return `${prefix}${slug}-${workspaceId.slice(-6)}`
}
