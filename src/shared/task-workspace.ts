/**
 * Renderer-facing mirrors of kun/src/contracts/task-workspace.ts and the
 * /v1/task-workspaces diff responses. The wire shape is
 * owned by the kun contract; keep field names aligned.
 */
import type { ReviewRevision } from './review-revision'

export type TaskWorkspaceIsolation = 'worktree' | 'local' | 'directory'

export type TaskWorkspaceState =
  | 'creating'
  | 'setting-up'
  | 'ready'
  | 'failed'
  | 'captured'
  | 'integrated'
  | 'conflict'
  | 'preserved'
  | 'removed'
  | 'orphaned'

export type TaskWorkspaceRecord = {
  workspaceId: string
  ownerThreadId: string
  unitId?: string
  label?: string
  isolation: TaskWorkspaceIsolation
  sourceRoot: string
  repositoryRoot?: string
  path: string
  baseRevision?: string
  branch?: string
  targetBranch?: string
  headRevision?: string
  state: TaskWorkspaceState
  changedFiles: string[]
  patchArtifactId?: string
  /** Latest forge change-request snapshot. */
  changeRequest?: ChangeRequestSnapshot
  lastError?: string
  recovery?: string[]
  reclamation?: TaskWorkspaceReclamation
  createdAt: string
  updatedAt: string
}

export type TaskWorkspaceListResponse = { records: TaskWorkspaceRecord[] }

export type TaskWorkspaceReclamation = {
  status: 'pending' | 'reclaiming' | 'reclaimed' | 'kept'
  reason?: string
  eligibleAt?: string
  pinned?: boolean
  branchKept?: boolean
}

export type TaskWorkspaceReclaimPreview = {
  workspaceId: string
  version: string
  classification: 'safe' | 'attention' | 'in-use'
  reason: string
  estimatedBytes?: number
  eligibleAt?: string
}

export type TaskWorkspaceReclaimPreviewResponse = { preview: TaskWorkspaceReclaimPreview }

export function isTaskWorkspaceGone(record: TaskWorkspaceRecord): boolean {
  return record.state === 'removed' || record.reclamation?.status === 'reclaimed'
}

export function taskWorkspacePathUnavailable(record: TaskWorkspaceRecord): boolean {
  return isTaskWorkspaceGone(record) || record.reclamation?.status === 'reclaiming'
}

export type TaskWorkspaceDiffFileStatus =
  | 'added'
  | 'modified'
  | 'deleted'
  | 'renamed'

export type TaskWorkspaceDiffFile = {
  path: string
  oldPath?: string
  status: TaskWorkspaceDiffFileStatus
  patchDigest?: string
  insertions: number
  deletions: number
  binary: boolean
  tooLarge: boolean
}

export type TaskWorkspaceDiffListResponse = {
  files: TaskWorkspaceDiffFile[]
  headRevision?: string
  revision?: ReviewRevision
}

export type TaskWorkspaceDiffFileResponse = TaskWorkspaceDiffFile & {
  patch?: string
  oldText?: string
  newText?: string
}

/** GET /v1/task-workspaces/:id/integrate-preview. */
export type TaskWorkspaceIntegratePreview = {
  canApplyPatch: boolean
  applyBlockReason?: string
  canMergeBranch: boolean
  mergeBlockReason?: string
  hasUncommitted: boolean
  hasRemote: boolean
  sourceRevision?: ReviewRevision
  targetRevision?: ReviewRevision
  targetBranchRevision?: string
  previewToken?: string
}

export type TaskWorkspaceIntegratePreviewResponse = {
  preview: TaskWorkspaceIntegratePreview
}

export type TaskWorkspaceIntegrateOutcome =
  | 'applied'
  | 'merged'
  | 'needs_human'
  | 'conflict'

export type TaskWorkspaceIntegrateMode = 'apply-patch' | 'merge-branch'

export type TaskWorkspaceIntegrateResponse = {
  record: TaskWorkspaceRecord
  outcome: TaskWorkspaceIntegrateOutcome
  previewTokenValidated?: boolean
  reason?: string
  recovery?: string[]
}

export type TaskWorkspaceRecordResponse = { record: TaskWorkspaceRecord }

/** POST /v1/task-workspaces `startFrom` discriminated union. */
export type TaskWorkspaceStartFrom =
  | { kind: 'default-branch' }
  | { kind: 'current-head' }
  | { kind: 'branch'; name: string }
  | { kind: 'commit'; sha: string }
  | { kind: 'remote-branch'; remote: string; name: string }

/** POST /v1/task-workspaces request body. */
export type CreateTaskWorkspaceRequest = {
  ownerThreadId: string
  unitId?: string
  label?: string
  sourceRoot: string
  isolation?: TaskWorkspaceIsolation
  startFrom?: TaskWorkspaceStartFrom
}

/** `task_workspace` runtime-event payload projected onto the owner thread. */
export type TaskWorkspaceThreadEvent = {
  threadId: string
  turnId?: string
  workspaceId: string
  unitId?: string
  state: TaskWorkspaceState
  progress?: { step?: string; percent?: number; message?: string }
  workspace?: { path?: string; sourceRoot?: string; kind?: string; branch?: string }
}

/** 409 body of POST discard without `confirm` (damage preview). */
export type TaskWorkspaceDiscardPreview = {
  version: string
  uncommittedFiles: number
  unpushedCommits: number
}

/**
 * Branch kept for human review after cleanup declined to delete it
 * (`git branch -d` refused — unmerged commits). Listed by
 * GET /v1/task-workspaces/preserved-branches.
 */
export type PreservedBranchInfo = {
  branch: string
  lastCommit: string
  aheadBy: number
}

export type PreservedBranchesResponse = { branches: PreservedBranchInfo[] }

/** GET/POST /v1/task-workspaces/:id/change-request. */
export type ChangeRequestCheck = {
  name: string
  status: 'pending' | 'in_progress' | 'completed'
  conclusion?: string
  detailsUrl?: string
  durationMs?: number
}

export type ChangeRequestSnapshot = {
  provider: 'github'
  number: number
  url: string
  title: string
  state: 'open' | 'merged' | 'closed'
  isDraft?: boolean
  base?: string
  head?: string
  checks: ChangeRequestCheck[]
  checkedAt: string
}

export type ChangeRequestStatus = {
  available: boolean
  forge?: 'github' | 'gitlab' | 'other'
  reason?: 'no-remote' | 'forge-not-supported' | 'gh-not-installed' | 'gh-not-authed' | 'no-branch'
  error?: string
  request?: ChangeRequestSnapshot
}

export type CreateChangeRequestRequest = {
  base?: string
  title?: string
  body?: string
}

/** GET /v1/task-workspaces/:id/attribution?path=. */
export type TaskWorkspaceAttributionLine = {
  /** 1-based line in the file's current content. */
  line: number
  unitId?: string
  harnessId?: string
  dispatchId?: string
  /** Worker/agent display label resolved from the team roster. */
  label?: string
}

export type TaskWorkspaceAttribution = {
  workspaceId: string
  path: string
  /** Only attributed lines are listed; absence means human-or-unknown. */
  lines: TaskWorkspaceAttributionLine[]
  tooLarge?: boolean
}
