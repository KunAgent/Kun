import { createHash } from 'node:crypto'
import { realpath } from 'node:fs/promises'
import {
  workspaceChangeSnapshot,
  workspaceCommitGit,
  workspaceGit
} from './workspace-git.js'
import type { WorktreeLifecycle } from './worktree-lifecycle.js'
import { captureIntegrateReviewRevisions } from './review-revision.js'
import type { ReviewRevision } from '../contracts/review-revision.js'
import type { TaskWorkspaceStore } from './task-workspace-store.js'
import {
  type PreservedBranchInfo,
  type TaskWorkspaceDiscardPreview,
  type TaskWorkspaceIntegrateOutcome,
  type TaskWorkspaceRecord
} from '../contracts/task-workspace.js'

/** Capture/integrate/discard/cleanup for task workspaces. */

export type TaskWorkspaceArtifacts = {
  put(input: {
    content: string
    source?: string
    origin?: string
    linkedOwners?: string[]
  }): Promise<{ meta: { id: string } }>
}

export type IntegrationBlock = { refusal: 'checks_failed' | 'verdict_required'; userReport: string }
export type WorkspaceIntegrationGate = (
  record: TaskWorkspaceRecord, reviewed: ReviewRevision | undefined
) => Promise<IntegrationBlock | undefined>

export type WorkspaceIntegrationContext = {
  integrationGate?: WorkspaceIntegrationGate
  store: TaskWorkspaceStore
  lifecycle: WorktreeLifecycle
  artifacts?: TaskWorkspaceArtifacts
  nowIso: () => string
  withRepoLock: <T>(repoRoot: string, operation: () => Promise<T>) => Promise<T>
  withWriteContext: <T>(operation: () => Promise<T>) => Promise<T>
  emit: (workspaceId: string) => void
  git?: typeof workspaceGit
  commitGit?: typeof workspaceCommitGit
  collectDelivery?: (record: TaskWorkspaceRecord, mode: 'apply-patch' | 'merge-branch') => Promise<TaskWorkspaceRecord['deliveryEvidence']>
  onIntegrated?: (record: TaskWorkspaceRecord) => Promise<void>
}

export type TaskWorkspaceIntegrateResult = {
  outcome: TaskWorkspaceIntegrateOutcome
  record: TaskWorkspaceRecord
  /** Present only when a supplied preview token matched at execution time. */
  previewTokenValidated?: boolean
  reason?: string
  recovery?: string[]
}

export class TaskWorkspaceConflictError extends Error {
  constructor(message: string) {
    super(message)
  }
}

export class WorkspaceIntegrationBlocked extends TaskWorkspaceConflictError {
  constructor(readonly block: IntegrationBlock) {
    super(block.userReport)
  }
}

export class TaskWorkspaceDiscardPending extends Error {
  constructor(readonly preview: TaskWorkspaceDiscardPreview) {
    super('discard requires confirmation')
  }
}

function boundedError(error: unknown): string {
  return (error instanceof Error ? error.message : String(error)).slice(0, 2_048)
}

function requireRecord(ctx: WorkspaceIntegrationContext, id: string): TaskWorkspaceRecord {
  const record = ctx.store.get(id)
  if (!record) throw new TaskWorkspaceConflictError('task workspace not found')
  return record
}

function requireWorktree(record: TaskWorkspaceRecord): asserts record is TaskWorkspaceRecord & {
  repositoryRoot: string
  path: string
  baseRevision: string
} {
  if (
    record.isolation !== 'worktree' ||
    !record.repositoryRoot ||
    !record.baseRevision ||
    record.path === record.sourceRoot
  ) {
    throw new TaskWorkspaceConflictError(
      `${record.isolation} isolation has no host worktree to operate on`
    )
  }
}

function touch(
  ctx: WorkspaceIntegrationContext,
  id: string,
  patch: Partial<TaskWorkspaceRecord>
): TaskWorkspaceRecord {
  const record = ctx.store.update(id, { ...patch, updatedAt: ctx.nowIso() })
  ctx.emit(id)
  if (!record) throw new TaskWorkspaceConflictError('task workspace not found')
  return record
}

const CAPTURABLE = new Set(['ready', 'captured', 'conflict'])

/**
 * Snapshot of source-checkout dirty files for the merge safety assertion:
 * keys are the uncommitted/untracked paths.
 */
export async function porcelainSnapshot(repoRoot: string): Promise<Record<string, string>> {
  return workspaceChangeSnapshot(repoRoot, undefined)
}

/** Source-checkout dirty files must be byte-identical before and after merge. */
export async function assertSourceUntouched(
  before: Record<string, string>,
  repoRoot: string,
  snapshot: typeof porcelainSnapshot = porcelainSnapshot
): Promise<void> {
  const after = await snapshot(repoRoot)
  for (const path of Object.keys(before)) {
    if (after[path] !== before[path]) {
      throw new Error(`source change modified: ${path}`)
    }
  }
}

/**
 * Unified-diff line stats for a captured patch. `+++`/`---` headers are
 * excluded; binary hunks contribute a changed file but no line counts.
 */
export function patchDiffStats(patch: string): { insertions: number; deletions: number } {
  let insertions = 0
  let deletions = 0
  for (const line of patch.split('\n')) {
    if (line.startsWith('+') && !line.startsWith('+++')) insertions += 1
    else if (line.startsWith('-') && !line.startsWith('---')) deletions += 1
  }
  return { insertions, deletions }
}

/** Capture committed + uncommitted worktree changes into a patch artifact. */
export async function captureTaskWorkspace(
  ctx: WorkspaceIntegrationContext,
  workspaceId: string
): Promise<{ record: TaskWorkspaceRecord; patch: string }> {
  const record = requireRecord(ctx, workspaceId)
  requireWorktree(record)
  if (!CAPTURABLE.has(record.state)) {
    throw new TaskWorkspaceConflictError(
      `cannot capture a task workspace in state ${record.state}`
    )
  }
  return ctx.withRepoLock(record.repositoryRoot, () => captureLocked(ctx, workspaceId))
}

async function captureLocked(ctx: WorkspaceIntegrationContext, workspaceId: string) {
  const record = requireRecord(ctx, workspaceId)
  requireWorktree(record)
  if (!CAPTURABLE.has(record.state)) {
    throw new TaskWorkspaceConflictError(`cannot capture a task workspace in state ${record.state}`)
  }
  const captured = await ctx.withWriteContext(() =>
    ctx.lifecycle.capture({ path: record.path, baseRevision: record.baseRevision }))
  const artifact = ctx.artifacts
    ? await ctx.artifacts.put({
        content: captured.patch,
        source: 'other',
        origin: `task-workspace:${workspaceId}`
      })
    : undefined
  return {
    record: touch(ctx, workspaceId, {
      state: 'captured',
      changedFiles: captured.changedFiles,
      headRevision: captured.headRevision,
      ...(artifact ? { patchArtifactId: artifact.meta.id } : {}),
      lastError: undefined,
      recovery: undefined
    }),
    patch: captured.patch
  }
}

/** Integrate a captured/ready worktree into its source repository. */
export async function integrateTaskWorkspace(
  ctx: WorkspaceIntegrationContext,
  workspaceId: string,
  mode: 'apply-patch' | 'merge-branch',
  previewToken?: string
): Promise<TaskWorkspaceIntegrateResult> {
  const record = requireRecord(ctx, workspaceId)
  requireWorktree(record)
  if (!CAPTURABLE.has(record.state)) {
    throw new TaskWorkspaceConflictError(`cannot integrate a task workspace in state ${record.state}`)
  }
  const repoRoot = record.repositoryRoot as string
  return ctx.withRepoLock(repoRoot, () =>
    ctx.withWriteContext(async () => {
      const current = requireRecord(ctx, workspaceId)
      requireWorktree(current)
      if (!CAPTURABLE.has(current.state)) {
        throw new TaskWorkspaceConflictError(`cannot integrate a task workspace in state ${current.state}`)
      }
      const reviewed = await assertPreviewToken(current, previewToken)
      // Both manual and manager writes go through this point. Never trust a
      // preview-time verdict, or stage even the first file before admission.
      if (current.parallelGroupId !== undefined || current.unitId || current.adeOwnership) {
        if (!ctx.integrationGate) throw new TaskWorkspaceConflictError('workspace integration quality gate unavailable')
        const block = await ctx.integrationGate(current, reviewed)
        if (block) throw new WorkspaceIntegrationBlocked(block)
        // The repo lock cannot prevent external edits while reading evidence.
        if (previewToken) await assertPreviewToken(current, previewToken)
      }
      if (requireRecord(ctx, workspaceId) !== current) {
        throw new TaskWorkspaceConflictError('workspace changed during integration review; refresh and retry')
      }
      const settled = mode === 'apply-patch'
        ? await integrateApplyPatch(ctx, current)
        : await integrateMergeBranch(ctx, current)
      if (settled.record.state === 'integrated') {
        await ctx.onIntegrated?.(settled.record)
      }
      return previewToken ? { ...settled, previewTokenValidated: true } : settled
    }))
}

async function assertPreviewToken(record: TaskWorkspaceRecord, previewToken?: string): Promise<ReviewRevision | undefined> {
  if (!previewToken) {
    if ('parallelGroupId' in record && record.parallelGroupId !== undefined) {
      throw new TaskWorkspaceConflictError('parallel workspace integration requires a reviewed preview token')
    }
    return
  }
  const current = await captureIntegrateReviewRevisions(record)
  if (!current.previewToken || current.previewToken !== previewToken) {
    throw new TaskWorkspaceConflictError('integration preview expired; refresh and review both checkouts again')
  }
  return current.targetRevision
}

async function integrateApplyPatch(
  ctx: WorkspaceIntegrationContext,
  record: TaskWorkspaceRecord
): Promise<TaskWorkspaceIntegrateResult> {
  // Re-capture so integrate always applies the latest diff.
  const captured = await ctx.lifecycle.capture({
    path: record.path,
    baseRevision: record.baseRevision as string
  })
  const artifact = ctx.artifacts
    ? await ctx.artifacts.put({
        content: captured.patch,
        source: 'other',
        origin: `task-workspace:${record.workspaceId}`
      })
    : undefined
  // Historical changedFiles are not ownership: a user can edit them after delivery.
  // Treat all current overlapping checkout changes as outside this integration.
  const result = await ctx.lifecycle.applyPatch(
    {
      repositoryRoot: record.repositoryRoot as string,
      baseRevision: record.baseRevision as string,
      changedFiles: captured.changedFiles,
      patch: captured.patch
    },
    { ownedPaths: new Set(), patchLabel: 'task workspace patch' }
  )
  if (result.outcome === 'applied') {
    const next = await recordDelivery(ctx, record, {
      changedFiles: captured.changedFiles,
      headRevision: captured.headRevision,
      patchArtifactId: artifact?.meta.id,
      delivery: {
        mode: 'apply-patch', baseRevision: record.baseRevision as string,
        patchDigest: createHash('sha256').update(captured.patch).digest('hex'), patchArtifactId: artifact?.meta.id
      }
    })
    return { outcome: 'applied', record: next }
  }
  const recovery = [
    `Review ${result.outcome === 'needs_human' ? 'the source checkout' : 'the conflict'} in ${record.repositoryRoot}`,
    `The worktree is preserved at ${record.path}`,
    'Resolve manually, then retry integrate or mark the workspace ready'
  ]
  const next = touch(ctx, record.workspaceId, {
    state: 'conflict',
    changedFiles: captured.changedFiles,
    headRevision: captured.headRevision,
    lastError: result.reason,
    recovery
  })
  return { outcome: result.outcome, record: next, reason: result.reason, recovery }
}

async function integrateMergeBranch(
  ctx: WorkspaceIntegrationContext,
  record: TaskWorkspaceRecord
): Promise<TaskWorkspaceIntegrateResult> {
  const repoRoot = record.repositoryRoot as string
  const worktree = record.path
  const branch = record.branch
  const target = record.targetBranch
  if (!branch || !target) {
    return conflictResult(ctx, record, 'needs_human',
      'no local integration branch (detached or remote start point)',
      ['Integrate manually, or start the workspace from a local branch'])
  }
  const git = ctx.git ?? workspaceGit
  const commitGit = ctx.commitGit ?? workspaceCommitGit
  let delivered: { baseRevision: string; headRevision: string } | undefined
  try {
    // 1. Commit pending worktree changes so the branch carries them.
    await commitGit(worktree, ['add', '-A'])
    const staged = await git(worktree, ['diff', '--cached', '--quiet'])
      .then(() => false, () => true)
    if (staged) {
      await commitGit(worktree, [
        'commit', '-m',
        `chore(ade): ${record.label ?? 'task workspace'} (${record.workspaceId})`
      ])
    }
    // 2. Rebase onto the target branch when it advanced past the base.
    const targetRef = `refs/heads/${target}`
    const targetSha = (await git(repoRoot, ['rev-parse', '--verify', `${targetRef}^{commit}`])).trim()
    if (targetSha !== record.baseRevision) {
      try {
        await commitGit(worktree, ['rebase', targetSha])
      } catch (error) {
        return conflictResult(ctx, record, 'conflict',
          `rebase onto ${target} failed: ${boundedError(error)}`,
          [
            `cd ${worktree}`,
            'git status shows the in-progress rebase; resolve or `git rebase --abort`',
            `The branch ${branch} and worktree are preserved`
          ])
      }
    }
    const headRevision = (await git(worktree, ['rev-parse', '--verify', 'HEAD^{commit}'])).trim()
    const branchRevision = (await git(repoRoot, ['rev-parse', '--verify', `refs/heads/${branch}^{commit}`])).trim()
    if (branchRevision !== headRevision) {
      throw new Error('worktree HEAD no longer matches its task branch')
    }
    // 3. Fast-forward the target only when safety allows; the source
    //    checkout's uncommitted files must be untouched on every path.
    const before = await workspaceChangeSnapshot(repoRoot)
    const checkedOut = await git(repoRoot, ['symbolic-ref', '--quiet', '--short', 'HEAD'])
      .then((out) => out.trim(), () => '')
    if ((await git(repoRoot, ['rev-parse', '--verify', `${targetRef}^{commit}`])).trim() !== targetSha) {
      throw new Error('target branch moved during integration; refresh and retry')
    }
    if (checkedOut === target) {
      try {
        await commitGit(repoRoot, ['merge', '--ff-only', headRevision])
      } catch (error) {
        const message = boundedError(error)
        const dirtyOverlap = /local changes|would be overwritten|untracked working tree/i.test(message)
        return conflictResult(ctx, record, dirtyOverlap ? 'needs_human' : 'conflict',
          `fast-forward merge failed: ${message}`,
          [
            `Commit or stash the dirty files in ${repoRoot}`,
            `The worktree is preserved at ${worktree} on branch ${branch}`
          ])
      }
    } else {
      // The target is not checked out: move the ref only when it stays a
      // fast-forward (target must be an ancestor of the worktree branch).
      const ancestor = await git(repoRoot, [
        'merge-base', '--is-ancestor', targetSha, headRevision
      ]).then(() => true, () => false)
      if (!ancestor) {
        return conflictResult(ctx, record, 'needs_human',
          `target branch ${target} diverged; merge manually`,
          [
            `cd ${repoRoot} && git merge ${branch}`,
            `The worktree is preserved at ${worktree}`
          ])
      }
      // The expected old OID prevents overwriting a concurrent external ref update.
      const worktrees = await git(repoRoot, ['worktree', 'list', '--porcelain', '-z'])
      if (worktrees.split('\0').includes(`branch ${targetRef}`)) {
        throw new Error('target branch is checked out in another worktree')
      }
      await commitGit(repoRoot, ['update-ref', targetRef, headRevision, targetSha])
    }
    delivered = { baseRevision: targetSha, headRevision }
    await assertSourceUntouched(before, repoRoot)
    const artifact = await (async () => {
      if (!ctx.artifacts) return undefined
      const patch = await git(repoRoot, ['diff', '--binary', '--no-ext-diff', '--no-textconv', targetSha, headRevision, '--'])
      return ctx.artifacts.put({ content: patch, source: 'other', origin: `task-workspace:${record.workspaceId}` })
    })().catch(() => undefined)
    const next = await recordDelivery(ctx, record, {
      patchArtifactId: artifact?.meta.id,
      headRevision,
      delivery: { mode: 'merge-branch', targetRef, baseRevision: targetSha, headRevision, patchArtifactId: artifact?.meta.id }
    })
    return { outcome: 'merged', record: next }
  } catch (error) {
    if (delivered) {
      // Git already moved the target. Preserve the checkout and never offer a second merge.
      const reason = boundedError(error)
      const next = touch(ctx, record.workspaceId, {
        state: 'integrated', headRevision: delivered.headRevision,
        patchArtifactId: undefined, delivery: undefined, lastError: reason
      })
      return { outcome: 'needs_human', record: next, reason }
    }
    return conflictResult(ctx, record, 'needs_human', boundedError(error), [
      `Inspect ${repoRoot} and ${worktree}`,
      `The worktree is preserved at ${worktree} on branch ${branch}`
    ])
  }
}

async function recordDelivery(
  ctx: WorkspaceIntegrationContext,
  record: TaskWorkspaceRecord,
  patch: Partial<TaskWorkspaceRecord> & { delivery: NonNullable<TaskWorkspaceRecord['delivery']> }
): Promise<TaskWorkspaceRecord> {
  const integrated = { ...record, ...patch, state: 'integrated' as const }
  let deliveryEvidence: TaskWorkspaceRecord['deliveryEvidence']
  try {
    // Reclamation needs the delivered tree in the managed index. Only stage after
    // successful application, never during preview/conflict or over staged work.
    if (ctx.collectDelivery && patch.delivery.mode === 'apply-patch') {
      const git = ctx.git ?? workspaceGit
      const staged = await git(record.path, ['diff', '--cached', '--name-only', '-z', 'HEAD'])
      if (!staged && patch.changedFiles?.length) {
        await (ctx.commitGit ?? workspaceCommitGit)(record.path, ['--literal-pathspecs', 'add', '-A', '--', ...patch.changedFiles])
      }
    }
    deliveryEvidence = await ctx.collectDelivery?.(integrated, patch.delivery.mode)
    if (deliveryEvidence && patch.delivery.mode === 'apply-patch') {
      const indexPatch = await (ctx.git ?? workspaceGit)(record.path, [
        'diff', '--cached', '--binary', '--no-ext-diff', patch.delivery.baseRevision
      ])
      if (createHash('sha256').update(indexPatch).digest('hex') !== patch.delivery.patchDigest) {
        deliveryEvidence = undefined
      }
    }
  } catch {
    deliveryEvidence = undefined
  }
  return touch(ctx, record.workspaceId, {
    ...patch, state: 'integrated', deliveryEvidence,
    lastError: ctx.collectDelivery && !deliveryEvidence ? 'integration succeeded; delivery could not be verified for reclamation' : undefined,
    recovery: undefined
  })
}

function conflictResult(
  ctx: WorkspaceIntegrationContext,
  record: TaskWorkspaceRecord,
  outcome: 'needs_human' | 'conflict',
  reason: string,
  recovery: string[]
): TaskWorkspaceIntegrateResult {
  const next = touch(ctx, record.workspaceId, {
    state: 'conflict',
    lastError: reason,
    recovery
  })
  return { outcome, record: next, reason, recovery }
}

/** Legacy preserved branches and branches retained by reclamation. */
export async function preservedBranchesForRepo(
  ctx: WorkspaceIntegrationContext,
  repoRoot: string
): Promise<PreservedBranchInfo[]> {
  const git = ctx.git ?? workspaceGit
  // Records store the resolved repository root; callers may pass a
  // symlinked spelling of the same path (e.g. /var → /private/var).
  const resolved = await realpath(repoRoot).catch(() => repoRoot)
  const normalized = resolved.replaceAll('\\', '/').replace(/\/+$/g, '')
  const records = ctx.store.list().filter((record) =>
    (record.state === 'preserved' || record.reclamation?.branchKept) &&
    record.branch &&
    (record.repositoryRoot ?? '').replaceAll('\\', '/').replace(/\/+$/g, '') === normalized)
  const out: PreservedBranchInfo[] = []
  for (const record of records) {
    const branch = record.branch as string
    const base = record.targetBranch ?? record.baseRevision ?? 'HEAD'
    const [lastCommit, aheadBy] = await Promise.all([
      git(repoRoot, ['rev-parse', '--short', `${branch}^{commit}`])
        .then((out) => out.trim(), () => ''),
      git(repoRoot, ['rev-list', '--count', `${base}..${branch}`])
        .then((out) => Number.parseInt(out.trim(), 10) || 0, () => 0)
    ])
    out.push({ branch, lastCommit, aheadBy })
  }
  return out
}
