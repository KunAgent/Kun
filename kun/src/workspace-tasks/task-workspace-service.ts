import { runWithoutTurnMutationFence } from '../manager/turn-mutation-context.js'
import { checkWorktreeCapacity } from '../shared/worktree-admission.js'
import { existingTaskWorkspaceOwner } from './task-workspace-owner.js'
import { mkdir, realpath, stat } from 'node:fs/promises'
import { randomBytes } from 'node:crypto'
import { homedir } from 'node:os'
import { join, relative, resolve } from 'node:path'
import type { RuntimeEventDraft } from '../services/runtime-event-recorder.js'
import { withManagerDataMutex } from '../manager/data-mutex.js'
import { workingTreeChangedFiles, workspaceGit, workspaceWriteMutexContext } from './workspace-git.js'
import { resolveStartFrom } from './start-from-resolver.js'
import type { WorktreeLifecycle } from './worktree-lifecycle.js'
import type { TaskWorkspaceStore } from './task-workspace-store.js'
import {
  captureTaskWorkspace,
  patchDiffStats,
  integrateTaskWorkspace,
  preservedBranchesForRepo,
  type TaskWorkspaceArtifacts,
  type TaskWorkspaceIntegrateResult,
  type WorkspaceIntegrationContext,
  type WorkspaceIntegrationGate
} from './task-workspace-integration.js'
import {
  captureReclaimGitEnvironment, captureReclaimGitIdentity, collectDeliveryEvidence,
  collectNoChangeReclaimEvidence, evaluateReclaimGit, executeReclaimGit, expectedReclaimWorktreePath
} from './reclaim-git.js'
import { TaskWorkspaceReclamationService, type ReclaimGit, type TaskWorkspaceReclaimOccupancyProbe } from './task-workspace-reclamation.js'
import { taskWorkspaceIntegratePreview } from './task-workspace-preview.js'
import { captureIntegrateReviewRevisions } from './review-revision.js'
import type { KunProjectWorktreeConfig } from '../config/project-config.js'
import type {
  ApprovedSetupStep,
  SetupRunOptions
} from './setup-runner.js'
import type { EnvFillResult } from './environment-fill.js'
import {
  taskBranchName,
  TaskWorkspaceDeliveryEvidenceSchema,
  TaskWorkspaceReclaimGitIdentitySchema,
  type CreateTaskWorkspaceRequest,
  type TaskWorkspaceIntegratePreview,
  type TaskWorkspaceAdeOwnership,
  type TaskWorkspaceReclaimPreview,
  type TaskWorkspaceRecord,
  type TaskWorkspaceSetup
} from '../contracts/task-workspace.js'

export type { TaskWorkspaceReclaimOccupancy, TaskWorkspaceReclaimOccupancyProbe } from './task-workspace-reclamation.js'
export type SetupStep = ApprovedSetupStep

export type TaskWorkspaceServiceOptions = {
  store: TaskWorkspaceStore
  lifecycle: WorktreeLifecycle
  events?: { record(draft: RuntimeEventDraft): Promise<unknown> | unknown }
  /** Root under which task worktrees live; defaults to ~/.kun/worktrees/tasks. */
  worktreeRoot?: string
  /** GUI supplies consent, disk pressure and live editor guards instead of a timer. */
  pressureOnly?: boolean
  fetchTimeoutMs?: number
  nowIso?: () => string
  newId?: () => string
  /** Live `.kun/project.json` resolution; absent → no env fill, setup 'skipped'. */
  projectConfig?: (repoRoot: string) => Promise<TaskWorkspaceProjectConfig | null>
  /** Approved setup steps for a repo; absent/[] → 'not-approved'. */
  approvedSetup?: (repoRoot: string) => Promise<SetupStep[]>
  /** Runs the approved setup steps; absent → 'not-approved' when declared. */
  setupRunner?: {
    run(
      workspaceId: string,
      cwd: string,
      steps: SetupStep[],
      signal: AbortSignal,
      options?: SetupRunOptions
    ): Promise<TaskWorkspaceSetup>
  }
  /** shareDirectories + copyIncludedFiles; absent → no env fill. */
  environmentFill?: (input: {
    repoRoot: string
    worktreePath: string
    config: KunProjectWorktreeConfig | undefined
  }) => Promise<EnvFillResult>
  /** Patch/log artifact storage; absent → capture keeps no patch. */
  artifacts?: TaskWorkspaceArtifacts
  /** Git override for the read-only integrate preview (tests). */
  git?: typeof workspaceGit
  reclaimGit?: ReclaimGit
}

/** Shape this service needs from `.kun/project.json`. */
export type TaskWorkspaceProjectConfig = {
  worktree?: KunProjectWorktreeConfig
}

const WRITE_MUTEX_RESOURCE = 'ade/task-workspace-git'

function boundedError(error: unknown): string {
  return (error instanceof Error ? error.message : String(error)).slice(0, 2_048)
}

/** Host-owned task workspace lifecycle. */
export class TaskWorkspaceService {
  private readonly options: TaskWorkspaceServiceOptions
  private readonly nowIso: () => string
  private readonly newId: () => string
  private readonly worktreeRoot: string
  private readonly reclamation: TaskWorkspaceReclamationService
  private readonly reclaimGit: ReclaimGit
  private integrationGate?: WorkspaceIntegrationGate
  private readonly repoLocks = new Map<string, Promise<void>>()
  private readonly provisionedHere = new Set<string>()
  private readonly controllers = new Map<string, AbortController>()
  private readonly listeners = new Set<(record: TaskWorkspaceRecord) => void>()

  constructor(options: TaskWorkspaceServiceOptions) {
    this.options = options
    this.nowIso = options.nowIso ?? (() => new Date().toISOString())
    this.newId =
      options.newId ??
      (() => `tws_${randomBytes(9).toString('base64url').toLowerCase().replace(/[^a-z0-9]/g, '0')}`)
    this.worktreeRoot =
      options.worktreeRoot ?? join(homedir(), '.kun', 'worktrees', 'tasks')
    this.reclaimGit = options.reclaimGit ?? {
      collect: async (record, mode) => {
        if (!record.reclaimGitIdentity || !record.reclaimGitEnvironment) return undefined
        const proof = TaskWorkspaceDeliveryEvidenceSchema.safeParse(
          await collectDeliveryEvidence(record, mode, { worktreeRoot: await realpath(this.worktreeRoot) }))
        return proof.success && proof.data.kind === mode ? proof.data : undefined
      },
      evaluate: async (record, mode) => {
        if (!record.reclaimGitEnvironment) {
          return { classification: 'attention', reason: 'Missing durable pre-setup workspace baseline', fingerprint: '' }
        }
        return evaluateReclaimGit(record, { worktreeRoot: await realpath(this.worktreeRoot), mode })
      },
      execute: async (record, evaluation, mode, deleteMergedBranch) => executeReclaimGit(record, evaluation, {
        worktreeRoot: await realpath(this.worktreeRoot), mode, deleteMergedBranch
      })
    }
    this.reclamation = new TaskWorkspaceReclamationService({
      worktreeRoot: this.worktreeRoot,
      store: options.store,
      pressureOnly: options.pressureOnly,
      git: this.reclaimGit,
      nowIso: this.nowIso,
      emit: (workspaceId) => this.emit(workspaceId),
      withGitWrite: (repoRoot, operation) => this.withRepoLock(repoRoot, () => this.withWriteContext(operation))
    })
  }

  /** creating/setting-up records from a previous process are stale. */
  recoverInterrupted(): number {
    let recovered = 0
    for (const record of this.options.store.list()) {
      if (record.state === 'creating' || record.state === 'setting-up') {
        this.options.store.update(record.workspaceId, {
          state: 'failed',
          lastError: 'interrupted: runtime restarted while the workspace was being created',
          updatedAt: this.nowIso()
        })
        recovered += 1
      }
    }
    this.reclamation.recover()
    return recovered
  }

  onChange(listener: (record: TaskWorkspaceRecord) => void): () => void {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  get(workspaceId: string): TaskWorkspaceRecord | undefined {
    return this.options.store.get(workspaceId)
  }

  list(filter?: { ownerThreadId?: string; boundThreadId?: string }): TaskWorkspaceRecord[] {
    return this.options.store.list(filter)
  }

  async registerAdeOwnership(
    workspaceId: string,
    owner?: Omit<TaskWorkspaceAdeOwnership, 'closedAt'>
  ): Promise<TaskWorkspaceRecord> {
    const record = this.get(workspaceId)
    if (!record) throw new TaskWorkspaceError('not_found', 'task workspace not found')
    // Reusing an existing checkout must not promote history to auto-reclaim.
    if (!record.adeOwnership && !this.provisionedHere.has(workspaceId)) return record
    const registered = await this.reclamation.register(workspaceId, owner ?? {
      kind: record.unitId ? 'worker' : 'dispatch', ownerId: record.unitId ?? record.ownerThreadId
    })
    this.provisionedHere.delete(workspaceId)
    return registered
  }

  setReclaimOccupancyProbe(probe: TaskWorkspaceReclaimOccupancyProbe): void {
    this.reclamation.setProbe(probe)
  }

  /** Host only: establish a fresh no-change proof before making a closed checkout eligible. */
  async recordReclaimClosureEvidence(workspaceId: string, report?: { path: string; oid: string }): Promise<void> {
    const initial = this.get(workspaceId)
    if (!initial?.repositoryRoot || !initial.reclaimGitIdentity || !initial.reclaimGitEnvironment ||
        !initial.adeOwnership || initial.deliveryEvidence || !['ready', 'captured'].includes(initial.state)) return
    await this.withReclaimUse(workspaceId, () => this.withRepoLock(initial.repositoryRoot!, async () => {
      const record = this.get(workspaceId)
      if (!record?.reclaimGitIdentity || !record.reclaimGitEnvironment || record.deliveryEvidence ||
          !['ready', 'captured'].includes(record.state)) return
      // A cached empty capture is not a host zero-change result. Check the
      // live allocation baseline before asking the engine to verify raw data.
      let proof: TaskWorkspaceRecord['deliveryEvidence']
      try {
        if (!report && ((await workspaceGit(record.path, ['rev-parse', '--verify', 'HEAD^{commit}'])).trim() !== record.baseRevision ||
          (await workingTreeChangedFiles(record.path)).length !== 0)) return
        const root = report ? await realpath(record.sourceRoot) : undefined
        const reportPath = report && root ? resolve(root, report.path) : undefined
        if (report && (!root || !reportPath || !/^\.kun\/research\/.+\.md$/i.test(report.path) ||
            relative(root, reportPath).split('\\').join('/') !== report.path)) return
        const parsed = TaskWorkspaceDeliveryEvidenceSchema.parse(await collectNoChangeReclaimEvidence(
          record, { worktreeRoot: await realpath(this.worktreeRoot) }, reportPath))
        if (report ? parsed.kind !== 'research' || parsed.report.oid !== report.oid : parsed.kind !== 'no-change') return
        proof = parsed
      } catch {
        // Unknown or changed work remains in the checkout.
        return
      }
      if (this.get(workspaceId) !== record) return
      // A post-quarantine proof is maintenance, not new activity. Preserve the
      // existing closed-task clock; a fresh preview still has to pass every gate.
      this.options.store.update(workspaceId, { deliveryEvidence: proof,
        updatedAt: record.adeOwnership?.closedAt ? record.updatedAt : this.nowIso() })
      try {
        await this.options.store.flush()
      } catch (error) {
        this.options.store.update(workspaceId, { deliveryEvidence: undefined })
        throw error
      }
      this.emit(workspaceId)
    }))
  }

  noteReclaimClosure(workspaceId: string): Promise<TaskWorkspaceRecord> {
    return this.reclamation.noteClosure(workspaceId)
  }

  reevaluateReclaim(workspaceId: string): Promise<TaskWorkspaceRecord> {
    return this.reclamation.reevaluate(workspaceId)
  }

  withReclaimUse<T>(workspaceId: string, operation: () => T | Promise<T>): Promise<T> {
    return this.reclamation.withUse(workspaceId, operation)
  }

  storageInventory() { return this.reclamation.storageInventory() }

  previewStorage(id: string) { return this.reclamation.previewStorage(id) }

  async quarantineResidue(id: string, version: string) {
    const moved = await this.reclamation.quarantine(id, version)
    // A fresh no-change proof can become possible once ignored output is gone.
    // Never remove an additional checkout on the original residue grant.
    if (moved) {
      await this.recordReclaimClosureEvidence(id).catch(() => undefined)
      await this.previewPressure(id).catch(() => null)
    }
    return moved
  }

  pressureCandidates() {
    return this.reclamation.pressureCandidates()
  }

  async previewPressure(workspaceId: string) {
    return (await this.reclamation.previewStorage(workspaceId, false)).preview
  }

  reclaimPressure(workspaceId: string, version: string, deleteMergedBranch = false) {
    return this.reclamation.reclaimPressure(workspaceId, version, deleteMergedBranch)
  }

  previewReclaim(workspaceId: string): Promise<TaskWorkspaceReclaimPreview> {
    return this.reclamation.preview(workspaceId)
  }

  reclaim(workspaceId: string, version: string): Promise<TaskWorkspaceRecord> {
    return this.reclamation.reclaim(workspaceId, version)
  }

  setReclaimKeep(workspaceId: string, keep: boolean): Promise<TaskWorkspaceRecord> {
    return this.reclamation.keep(workspaceId, keep)
  }

  /** Rebind an existing workspace to a different execution unit. */
  bindUnit(workspaceId: string, unitId: string): TaskWorkspaceRecord | undefined {
    if (!this.get(workspaceId)) return undefined
    this.reclamation.assertAvailable(workspaceId)
    const record = this.options.store.update(workspaceId, {
      unitId,
      updatedAt: this.nowIso()
    })
    if (record) this.emit(workspaceId)
    return record
  }

  /** Persist the latest change-request snapshot so every client sees it. */
  setChangeRequest(
    workspaceId: string,
    changeRequest: TaskWorkspaceRecord['changeRequest']
  ): TaskWorkspaceRecord | undefined {
    const record = this.options.store.update(workspaceId, {
      changeRequest,
      updatedAt: this.nowIso()
    })
    if (record) this.emit(workspaceId)
    return record
  }

  assertWorktreeCapacity(requested = 1): void {
    const pending = this.options.store.list().filter(item => item.isolation === 'worktree' && item.state === 'creating')
    try {
      checkWorktreeCapacity(this.worktreeRoot, pending.map(item => item.workspaceId), requested)
    } catch (error) {
      throw new TaskWorkspaceError('conflict', boundedError(error))
    }
  }

  async resolveParallelStart(sourceRoot: string, selector: CreateTaskWorkspaceRequest['startFrom'], signal: AbortSignal) {
    const repo = await this.detectRepository(sourceRoot)
    if (!repo) throw new Error('Parallel workers require a Git repository.')
    const start = await resolveStartFrom(repo, selector, { signal, fetchTimeoutMs: this.options.fetchTimeoutMs })
    const targetBranch = await this.resolveTargetBranch(repo.root, selector, start, signal)
    signal.throwIfAborted()
    return { sha: start.sha, targetBranch, warning: start.warning }
  }

  create(input: CreateTaskWorkspaceRequest, callerSignal?: AbortSignal,
    parallel?: { parallelGroupId: string; targetBranch?: string; warning?: string }): TaskWorkspaceRecord {
    if (parallel) {
      if (!input.unitId || input.isolation !== 'worktree' || input.startFrom.kind !== 'commit' ||
          !/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(input.startFrom.sha)) {
        throw new TaskWorkspaceError('conflict', 'Parallel workers require a pinned isolated checkout')
      }
      const previous = this.list({ ownerThreadId: input.ownerThreadId }).find(record =>
        record.parallelGroupId === parallel.parallelGroupId && record.unitId === input.unitId)
      if (previous) {
        this.reclamation.assertAvailable(previous.workspaceId)
        if (previous.sourceRoot !== input.sourceRoot || previous.startFrom.kind !== 'commit' ||
            previous.startFrom.sha !== input.startFrom.sha || previous.targetBranch !== parallel.targetBranch) {
          throw new TaskWorkspaceError('conflict', 'Parallel worker baseline changed')
        }
        return previous
      }
    }
    const existing = existingTaskWorkspaceOwner(this.list({ ownerThreadId: input.ownerThreadId }), input)
    if (existing) {
      this.reclamation.assertAvailable(existing.workspaceId)
      this.provisionedHere.delete(existing.workspaceId)
      return existing
    }
    if (input.isolation === 'worktree') this.assertWorktreeCapacity()
    const now = this.nowIso()
    const record = this.options.store.insert({
      workspaceId: this.newId(),
      ownerThreadId: input.ownerThreadId,
      ...(input.unitId ? { unitId: input.unitId } : {}),
      ...(input.label ? { label: input.label } : {}),
      isolation: input.isolation,
      sourceRoot: input.sourceRoot,
      path: input.sourceRoot,
      startFrom: input.startFrom,
      ...(parallel ? { parallelGroupId: parallel.parallelGroupId, targetBranch: parallel.targetBranch } : {}),
      state: 'creating',
      setup: { status: 'pending' },
      changedFiles: [],
      createdAt: now,
      updatedAt: now
    })
    const controller = new AbortController()
    if (callerSignal) {
      if (callerSignal.aborted) controller.abort()
      else callerSignal.addEventListener('abort', () => controller.abort(), { once: true })
    }
    this.controllers.set(record.workspaceId, controller)
    if (record.isolation === 'worktree') this.provisionedHere.add(record.workspaceId)
    void this.runCreate(record.workspaceId, input, controller.signal, parallel?.warning)
    return record
  }

  retry(workspaceId: string): TaskWorkspaceRecord {
    const record = this.options.store.get(workspaceId)
    if (!record) throw new TaskWorkspaceError('not_found', 'task workspace not found')
    if (record.state !== 'failed') {
      throw new TaskWorkspaceError('conflict', `task workspace is ${record.state}, not failed`)
    }
    if (this.controllers.has(workspaceId)) {
      throw new TaskWorkspaceError('conflict', 'task workspace creation is still running')
    }
    const input: CreateTaskWorkspaceRequest = {
      ownerThreadId: record.ownerThreadId,
      ...(record.unitId ? { unitId: record.unitId } : {}),
      ...(record.label ? { label: record.label } : {}),
      sourceRoot: record.sourceRoot,
      isolation: record.isolation,
      startFrom: record.startFrom
    }
    const controller = new AbortController()
    this.controllers.set(workspaceId, controller)
    this.options.store.update(workspaceId, {
      state: 'creating',
      lastError: undefined,
      updatedAt: this.nowIso()
    })
    this.emit(workspaceId)
    void this.runCreate(workspaceId, input, controller.signal)
    return this.options.store.get(workspaceId) ?? record
  }

  markReady(workspaceId: string): TaskWorkspaceRecord {
    const record = this.options.store.get(workspaceId)
    if (!record) throw new TaskWorkspaceError('not_found', 'task workspace not found')
    if (record.state !== 'failed') {
      throw new TaskWorkspaceError('conflict', `task workspace is ${record.state}, not failed`)
    }
    return this.finish(workspaceId, { state: 'ready' })
  }

  cancel(workspaceId: string): TaskWorkspaceRecord {
    const record = this.options.store.get(workspaceId)
    if (!record) throw new TaskWorkspaceError('not_found', 'task workspace not found')
    const controller = this.controllers.get(workspaceId)
    if (!controller || (record.state !== 'creating' && record.state !== 'setting-up')) {
      throw new TaskWorkspaceError('conflict', `task workspace is ${record.state}; nothing to cancel`)
    }
    controller.abort()
    return this.options.store.get(workspaceId) ?? record
  }

  /** Capture committed + uncommitted worktree changes into a patch artifact. */
  async capture(workspaceId: string): Promise<TaskWorkspaceRecord> {
    return this.withReclaimUse(workspaceId, async () => {
      const { record } = await captureTaskWorkspace(this.integrationContext(), workspaceId)
      return record
    })
  }

  /**
   * Capture plus the dispatch-facing diff stat: changed-file count,
   * insertions/deletions parsed from the patch, and the patch artifact id.
   */
  async captureForDispatch(workspaceId: string): Promise<{
    record: TaskWorkspaceRecord
    stat: {
      changedFiles: number
      insertions: number
      deletions: number
      patchArtifactId?: string
    }
  }> {
    const { record, patch } = await this.withReclaimUse(workspaceId, () =>
      captureTaskWorkspace(this.integrationContext(), workspaceId))
    return {
      record,
      stat: {
        changedFiles: record.changedFiles.length,
        ...patchDiffStats(patch),
        ...(record.patchArtifactId ? { patchArtifactId: record.patchArtifactId } : {})
      }
    }
  }

  /**
   * Working-tree baseline sha for the ADE user-takeover interval.
   * Only worktree-isolated workspaces have a host worktree to snapshot.
   */
  async snapshotBaseline(workspaceId: string): Promise<string | undefined> {
    const record = this.options.store.get(workspaceId)
    if (
      !record?.path ||
      record.isolation !== 'worktree' ||
      record.path === record.sourceRoot ||
      !['ready', 'captured', 'conflict'].includes(record.state)
    ) {
      return undefined
    }
    return this.withReclaimUse(workspaceId, () => this.options.lifecycle.snapshot(record.path))
      .catch(() => undefined)
  }

  /** Diff stats between a snapshotBaseline() sha and the live worktree. */
  async diffSinceBaseline(
    workspaceId: string,
    baseTree: string
  ): Promise<{ changedFiles: number; insertions: number; deletions: number } | undefined> {
    const record = this.options.store.get(workspaceId)
    if (
      !record?.path ||
      record.isolation !== 'worktree' ||
      record.path === record.sourceRoot
    ) {
      return undefined
    }
    const diff = await this.withReclaimUse(workspaceId, () => this.options.lifecycle
      .diffSince({ path: record.path, baseTree }))
      .catch(() => undefined)
    if (!diff) return undefined
    return { changedFiles: diff.changedFiles.length, ...patchDiffStats(diff.patch) }
  }

  /**
   * Reviewer input for cross-review: the live committed+uncommitted
   * patch against the workspace's start point. Undefined when the workspace
   * is local-isolated or has no git baseline.
   */
  async reviewSnapshot(workspaceId: string): Promise<{
    record: TaskWorkspaceRecord
    changedFiles: string[]
    patch: string
  } | undefined> {
    const record = this.options.store.get(workspaceId)
    if (
      !record?.path ||
      !record.baseRevision ||
      record.isolation !== 'worktree' ||
      record.path === record.sourceRoot
    ) {
      return undefined
    }
    const baseTree = record.baseRevision
    const diff = await this.withReclaimUse(workspaceId, () => this.options.lifecycle
      .diffSince({ path: record.path, baseTree }))
      .catch(() => undefined)
    if (!diff) return undefined
    return { record, changedFiles: diff.changedFiles, patch: diff.patch }
  }

  /**
   * Read-only integrate preview: reports which modes the Review
   * panel may enable. Never stages or writes.
   */
  async integratePreview(workspaceId: string): Promise<TaskWorkspaceIntegratePreview> {
    const deps = { store: this.options.store, git: this.options.git }
    const record = this.options.store.get(workspaceId)
    if (!record || record.reclamation?.status === 'reclaiming' || record.reclamation?.status === 'reclaimed') {
      return taskWorkspaceIntegratePreview(deps, workspaceId)
    }
    return this.withReclaimUse(workspaceId, async () => {
      const preview = await taskWorkspaceIntegratePreview(deps, workspaceId)
      if (record.isolation !== 'worktree' || !['ready', 'captured', 'conflict'].includes(record.state)) return preview
      const revisions = await captureIntegrateReviewRevisions(record)
      if (revisions.previewToken) return { ...preview, ...revisions }
      const reason = 'review revision is incomplete; refresh when both checkouts are stable'
      return {
        ...preview, ...revisions,
        canApplyPatch: false,
        applyBlockReason: preview.applyBlockReason ?? reason,
        canMergeBranch: false,
        mergeBlockReason: preview.mergeBlockReason ?? reason
      }
    })
  }

  /** Installed by the manager composition once the ADE stores are available. */
  setIntegrationGate(gate: WorkspaceIntegrationGate): void {
    this.integrationGate = gate
  }

  /** Integrate into the source repository; serialized per repo. */
  async integrate(
    workspaceId: string,
    mode: 'apply-patch' | 'merge-branch' = 'apply-patch',
    previewToken?: string
  ): Promise<TaskWorkspaceIntegrateResult> {
    return this.withReclaimUse(workspaceId, () =>
      integrateTaskWorkspace(this.integrationContext(), workspaceId, mode, previewToken))
  }

  /** Permanent discard requires confirmation of a fresh, item-specific preview. */
  async discard(workspaceId: string, confirm: boolean, version?: string): Promise<TaskWorkspaceRecord> {
    return this.reclamation.discard(workspaceId, confirm, version)
  }

  /** The legacy cleanup route cannot bypass a fresh reclaim preview. */
  async cleanupIntegrated(workspaceId: string, version?: string): Promise<TaskWorkspaceRecord> {
    const record = this.get(workspaceId)
    if (!record) throw new TaskWorkspaceError('not_found', 'task workspace not found')
    if (record.state !== 'integrated' || !version) {
      throw new TaskWorkspaceError('conflict', 'refresh the reclaim preview and submit its version')
    }
    return this.reclaim(workspaceId, version)
  }

  async preservedBranches(repoRoot: string) {
    return preservedBranchesForRepo(this.integrationContext(), repoRoot)
  }

  private integrationContext(): WorkspaceIntegrationContext {
    return {
      store: this.options.store,
      lifecycle: this.options.lifecycle,
      artifacts: this.options.artifacts,
      nowIso: this.nowIso,
      withRepoLock: (repoRoot, operation) => this.withRepoLock(repoRoot, operation),
      withWriteContext: (operation) => this.withWriteContext(operation),
      emit: (workspaceId) => this.emit(workspaceId),
      integrationGate: this.integrationGate,
      collectDelivery: this.reclaimGit.collect,
      onIntegrated: (record) => this.reclamation.integrated(record)
    }
  }

  // ------------------------------------------------------------------

  private async runCreate(
    workspaceId: string,
    input: CreateTaskWorkspaceRequest,
    signal: AbortSignal,
    warning?: string
  ): Promise<void> {
    try {
      signal.throwIfAborted()
      const repo = await this.detectRepository(input.sourceRoot)
      if (!repo) {
        if (input.isolation === 'worktree') {
          this.fail(
            workspaceId,
            'source is not a git repository; choose local or directory isolation'
          )
          return
        }
        this.finish(workspaceId, {
          state: 'ready',
          path: input.sourceRoot,
          setup: { status: 'skipped' }
        })
        return
      }
      if (input.isolation !== 'worktree') {
        this.finish(workspaceId, {
          state: 'ready',
          path: input.sourceRoot,
          repositoryRoot: repo.root,
          setup: { status: 'skipped' }
        })
        return
      }

      const existing = this.options.store.get(workspaceId)
      const resumable =
        existing?.baseRevision !== undefined &&
        existing.path !== input.sourceRoot &&
        (await stat(existing.path).then(() => true, () => false))
      if (resumable && existing) {
        // Retry after a post-worktree failure: keep the existing checkout.
        await this.runSettingUp(workspaceId, repo.root, existing.path, signal)
        return
      }

      await this.progress(workspaceId, 'resolve', 'Resolving start point')
      const start = existing?.parallelGroupId && input.startFrom.kind === 'commit'
        ? { sha: input.startFrom.sha, warning }
        : await resolveStartFrom(repo, input.startFrom, { signal, fetchTimeoutMs: this.options.fetchTimeoutMs })
      if (start.warning) {
        await this.progress(workspaceId, 'resolve', start.warning.slice(0, 256))
      }
      await this.progress(workspaceId, 'worktree', 'Creating worktree')
      const root = await this.ensureWorktreeRoot()
      const path = expectedReclaimWorktreePath(root, repo.root, workspaceId)
      const config = this.options.projectConfig
        ? await this.options.projectConfig(repo.root)
        : null
      const branch = taskBranchName(
        config?.worktree?.branchPrefix ?? 'kun/',
        input.label ?? 'task',
        workspaceId
      )
      const targetBranch = existing?.parallelGroupId ? existing.targetBranch
        : await this.resolveTargetBranch(repo.root, input.startFrom, start, signal)
      await this.withRepoLock(repo.root, () => this.withWriteContext(async () => {
        // The creating record already reserves this slot. Re-check the physical
        // volume inside the write fence, including retries and other runtimes.
        this.assertWorktreeCapacity(0)
        await this.options.lifecycle.create({ repositoryRoot: repo.root, path, startRevision: start.sha, branch })
        const allocated = this.options.store.update(workspaceId, {
          repositoryRoot: repo.root, path, baseRevision: start.sha, branch,
          ...(targetBranch ? { targetBranch } : {}), updatedAt: this.nowIso()
        })
        if (!allocated) throw new Error('Allocated worktree record is missing')
        try {
          const reclaimGitIdentity = TaskWorkspaceReclaimGitIdentitySchema.parse(
            await captureReclaimGitIdentity(allocated, { worktreeRoot: root, signal })
          )
          this.options.store.update(workspaceId, { reclaimGitIdentity })
          await this.options.store.flush()
        } catch (error) {
          // Identity must be captured once, before any setup, and durably recorded.
          this.options.store.update(workspaceId, { reclaimGitIdentity: undefined })
          signal.throwIfAborted()
          console.warn(`[kun] Worktree ${workspaceId} retained without a verified allocation identity:`, boundedError(error))
        }
      }))
      if (this.options.environmentFill) {
        await this.progress(workspaceId, 'share', 'Linking shared directories')
        const fill = await this.options.environmentFill({
          repoRoot: repo.root,
          worktreePath: path,
          config: config?.worktree
        })
        this.options.store.update(workspaceId, {
          environmentFill: {
            shared: fill.shared.slice(0, 256),
            copied: fill.copied.slice(0, 256),
            skipped: fill.skipped.slice(0, 256),
            warnings: fill.warnings.slice(0, 64)
          },
          updatedAt: this.nowIso()
        })
        const summary =
          `shared ${fill.shared.length}, copied ${fill.copied.length}, skipped ${fill.skipped.length}`
        await this.progress(workspaceId, 'copy', `Local files: ${summary}`.slice(0, 256))
      }
      const allocated = this.get(workspaceId)
      if (allocated?.reclaimGitIdentity) {
        try {
          const reclaimGitEnvironment = await captureReclaimGitEnvironment(allocated, { worktreeRoot: root, signal })
          this.options.store.update(workspaceId, { reclaimGitEnvironment })
          await this.options.store.flush()
        } catch (error) {
          this.options.store.update(workspaceId, { reclaimGitIdentity: undefined, reclaimGitEnvironment: undefined })
          signal.throwIfAborted()
          console.warn(`[kun] Worktree ${workspaceId} retained without a durable pre-setup baseline:`, boundedError(error))
        }
      }
      await this.runSettingUp(workspaceId, repo.root, path, signal)
    } catch (error) {
      // Provisioning may have populated user files. Keep the checkout for retry or reviewed discard.
      return this.fail(workspaceId, signal.aborted ? 'cancelled' : boundedError(error))
    }
  }

  private async runSettingUp(
    workspaceId: string,
    repoRoot: string,
    path: string,
    signal: AbortSignal
  ): Promise<void> {
    this.options.store.update(workspaceId, {
      state: 'setting-up',
      repositoryRoot: repoRoot,
      path,
      updatedAt: this.nowIso()
    })
    this.emit(workspaceId)
    signal.throwIfAborted()
    const config = this.options.projectConfig
      ? await this.options.projectConfig(repoRoot)
      : null
    const declared = config?.worktree?.setup ?? []
    let setup: TaskWorkspaceSetup
    if (!declared.length) {
      setup = { status: 'skipped' }
    } else {
      const approved = this.options.approvedSetup
        ? await this.options.approvedSetup(repoRoot)
        : []
      if (!approved.length || !this.options.setupRunner) {
        setup = { status: 'not-approved' }
      } else {
        await this.progress(workspaceId, 'setup', 'Running setup')
        this.options.store.update(workspaceId, {
          setup: { status: 'running' },
          updatedAt: this.nowIso()
        })
        this.emit(workspaceId)
        const fill = this.options.store.get(workspaceId)?.environmentFill
        const logHeader = fill
          ? [
              `shared: ${fill.shared.join(', ') || '-'}`,
              `copied: ${fill.copied.join(', ') || '-'}`,
              `skipped: ${fill.skipped.map((entry) => `${entry.path} (${entry.reason})`).join(', ') || '-'}`,
              ...fill.warnings.map((warning) => `warning: ${warning}`)
            ].join('\n')
          : undefined
        setup = await this.options.setupRunner.run(
          workspaceId, path, approved, signal,
          logHeader ? { logHeader } : {}
        )
      }
    }
    signal.throwIfAborted()
    this.finish(workspaceId, {
      state: setup.status === 'failed' ? 'failed' : 'ready',
      setup
    })
  }

  /**
   * Local branch that `merge-branch` integration targets. Remote-tracking
   * starts map to their local counterpart when it exists; detached/commit
   * starts have no target.
   */
  private async resolveTargetBranch(
    repoRoot: string,
    startFrom: CreateTaskWorkspaceRequest['startFrom'],
    start: { sha: string; ref?: string },
    signal: AbortSignal
  ): Promise<string | undefined> {
    if (startFrom.kind === 'branch') return startFrom.name
    if (startFrom.kind !== 'current-head' && startFrom.kind !== 'default-branch') return undefined
    const ref = start.ref
      ?? await workspaceGit(repoRoot, ['symbolic-ref', '--quiet', '--short', 'HEAD'], signal)
        .then((out) => out.trim(), () => '')
    if (!ref) return undefined
    if (ref.startsWith('origin/')) {
      const local = ref.slice('origin/'.length)
      const exists = await workspaceGit(repoRoot, [
        'rev-parse', '--verify', `refs/heads/${local}^{commit}`
      ], signal).then(() => true, () => false)
      return exists ? local : undefined
    }
    return ref
  }

  private async detectRepository(sourceRoot: string): Promise<{ root: string } | null> {
    try {
      const topLevel = (await workspaceGit(sourceRoot, ['rev-parse', '--show-toplevel'])).trim()
      const root = await realpath(topLevel).catch(() => topLevel)
      return { root }
    } catch {
      return null
    }
  }

  private async ensureWorktreeRoot(): Promise<string> {
    await mkdir(this.worktreeRoot, { recursive: true })
    return realpath(this.worktreeRoot)
  }

  private withRepoLock<T>(repoRoot: string, operation: () => Promise<T>): Promise<T> {
    const previous = this.repoLocks.get(repoRoot) ?? Promise.resolve()
    const run = previous.catch(() => undefined).then(operation)
    this.repoLocks.set(repoRoot, run.then(() => undefined, () => undefined))
    return run
  }

  private withWriteContext<T>(operation: () => Promise<T>): Promise<T> {
    return withManagerDataMutex(WRITE_MUTEX_RESOURCE, (context) =>
      workspaceWriteMutexContext.run(context, operation))
  }

  private async progress(
    workspaceId: string,
    step: 'resolve' | 'fetch' | 'worktree' | 'share' | 'copy' | 'setup',
    message: string
  ): Promise<void> {
    this.options.store.update(workspaceId, {
      progress: { step, message },
      updatedAt: this.nowIso()
    })
    this.emit(workspaceId)
  }

  private finish(
    workspaceId: string,
    patch: Partial<TaskWorkspaceRecord>
  ): TaskWorkspaceRecord {
    const record = this.options.store.update(workspaceId, {
      progress: undefined,
      ...patch,
      updatedAt: this.nowIso()
    })
    this.controllers.delete(workspaceId)
    this.emit(workspaceId)
    if (!record) throw new TaskWorkspaceError('not_found', 'task workspace not found')
    return record
  }

  private fail(workspaceId: string, reason: string): void {
    this.finish(workspaceId, { state: 'failed', lastError: reason.slice(0, 2_048) })
  }

  private emit(workspaceId: string): void {
    runWithoutTurnMutationFence(() => {
      const record = this.options.store.get(workspaceId)
      if (!record) return
      for (const listener of this.listeners) {
        try {
          listener(record)
        } catch {
          // listeners are best-effort
        }
      }
      if (!this.options.events) return
      try {
        void Promise.resolve(this.options.events.record({
          kind: 'task_workspace',
          threadId: record.ownerThreadId,
          taskWorkspace: {
            workspaceId: record.workspaceId,
            ...(record.unitId ? { unitId: record.unitId } : {}),
            state: record.state,
            ...(record.progress ? { progress: record.progress } : {}),
            setup: record.setup,
            ...(record.reclamation ? { reclamation: record.reclamation } : {}),
            workspace: {
              path: record.path,
              sourceRoot: record.sourceRoot,
              kind: record.isolation,
              ...(record.branch ? { branch: record.branch } : {})
            }
          }
        })).catch(() => undefined)
      } catch {
        // event fan-out must never break workspace operations
      }
    })
  }
}

export class TaskWorkspaceError extends Error {
  constructor(
    readonly code: 'not_found' | 'conflict',
    message: string
  ) {
    super(message)
  }
}
