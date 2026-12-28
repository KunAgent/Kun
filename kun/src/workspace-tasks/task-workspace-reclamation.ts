import { createHash, randomBytes } from 'node:crypto'
import { runWithoutManagerDataMutexContext } from '../manager/data-mutex-context.js'
import { runWithoutTurnMutationFence } from '../manager/turn-mutation-context.js'
import type {
  TaskWorkspaceAdeOwnership,
  TaskWorkspaceReclamation,
  TaskWorkspaceReclaimPreview,
  TaskWorkspaceRecord
} from '../contracts/task-workspace.js'
import { TaskWorkspaceConflictError, TaskWorkspaceDiscardPending } from './task-workspace-integration.js'
import type { ReclaimGitEvaluation, ReclaimGitOptions } from './reclaim-git.js'
import { inspectResidue, quarantineResidue } from './workspace-residue.js'
import type { TaskWorkspaceStore } from './task-workspace-store.js'

export type TaskWorkspaceReclaimOccupancy = 'idle' | 'in-use' | 'unknown'
export type TaskWorkspaceReclaimOccupancyProbe = (
  record: TaskWorkspaceRecord, automatic?: boolean
) => TaskWorkspaceReclaimOccupancy | Promise<TaskWorkspaceReclaimOccupancy>

type ReclaimOperation = NonNullable<TaskWorkspaceReclamation['operation']>

export type ReclaimGit = {
  collect?: (record: TaskWorkspaceRecord, mode: 'apply-patch' | 'merge-branch') => Promise<TaskWorkspaceRecord['deliveryEvidence']>
  evaluate: (record: TaskWorkspaceRecord, mode: ReclaimGitOptions['mode']) => Promise<ReclaimGitEvaluation>
  execute: (record: TaskWorkspaceRecord, evaluation: ReclaimGitEvaluation, mode: ReclaimGitOptions['mode'], deleteMergedBranch?: boolean) =>
    Promise<{ branchKept: boolean; reason?: string }>
}
type Inspection = { preview: TaskWorkspaceReclaimPreview; git?: ReclaimGitEvaluation; unavailable?: true }

const MANUAL_GRACE_MS = 10 * 60_000
const RETENTION_MS = 48 * 60 * 60_000
const JOURNAL_RETRY_MS = 60_000
const PREVIEW_TTL_MS = 5 * 60_000
const OCCUPANCY_TIMEOUT_MS = 5_000

function reason(error: unknown): string {
  return (error instanceof Error ? error.message : String(error)).slice(0, 2_048)
}

export class TaskWorkspaceReclamationService {
  private readonly users = new Map<string, number>()
  private readonly exclusive = new Set<string>()
  private readonly timers = new Map<string, ReturnType<typeof setTimeout>>()
  private readonly previews = new Map<string, { version: string; digest: string; expires: number }>()
  private probe?: TaskWorkspaceReclaimOccupancyProbe

  constructor(private readonly deps: {
    store: TaskWorkspaceStore
    worktreeRoot: string
    /** Desktop starts new automatic operations only on a consented storage sweep. */
    pressureOnly?: boolean
    git: ReclaimGit
    nowIso: () => string
    emit: (id: string) => void
    withGitWrite: <T>(repo: string, operation: () => Promise<T>) => Promise<T>
  }) {}

  setProbe(probe: TaskWorkspaceReclaimOccupancyProbe): void {
    this.probe = probe
    this.recover()
  }

  recover(): void {
    for (const record of this.deps.store.list()) this.schedule(record)
  }

  // The admission check and acquisition must run in the same JS turn as a reclaim claim.
  async withUse<T>(id: string, operation: () => T | Promise<T>): Promise<T> {
    this.assertAvailable(id)
    this.users.set(id, (this.users.get(id) ?? 0) + 1)
    this.invalidate(id)
    try {
      return await operation()
    } finally {
      const remaining = (this.users.get(id) ?? 1) - 1
      if (remaining) this.users.set(id, remaining)
      else this.users.delete(id)
      this.invalidate(id)
    }
  }

  assertAvailable(id: string): void {
    const record = this.require(id)
    if (this.exclusive.has(id) || record.reclamation?.status === 'reclaiming' ||
      record.reclamation?.status === 'reclaimed' || ['removed', 'preserved'].includes(record.state)) {
      throw new TaskWorkspaceConflictError('task workspace is being reclaimed or is no longer available')
    }
  }

  async register(id: string, owner: Omit<TaskWorkspaceAdeOwnership, 'closedAt'>): Promise<TaskWorkspaceRecord> {
    const record = this.require(id)
    this.assertAvailable(id)
    if (record.isolation !== 'worktree') return record
    const previous = record.adeOwnership
    if (previous && (previous.kind !== owner.kind || previous.ownerId !== owner.ownerId)) {
      throw new TaskWorkspaceConflictError('task workspace already has an ADE owner')
    }
    if (previous && (!owner.reusable || previous.reusable)) {
      await this.deps.store.flush()
      return record
    }
    const updated = this.update(id, {
      adeOwnership: {
        kind: owner.kind, ownerId: owner.ownerId,
        ...(previous?.closedAt ? { closedAt: previous.closedAt } : {}),
        ...(previous?.reusable || owner.reusable ? { reusable: true } : {})
      },
      reclamation: record.reclamation ?? { status: 'pending' }
    })
    await this.deps.store.flush()
    this.schedule(updated)
    return updated
  }

  async noteClosure(id: string): Promise<TaskWorkspaceRecord> {
    const record = this.require(id)
    if (!record.adeOwnership || !this.isWorktree(record)) return record
    if (record.adeOwnership.closedAt) {
      await this.deps.store.flush()
      this.schedule(record)
      return record
    }
    this.assertAvailable(id)
    const closedAt = this.deps.nowIso()
    this.update(id, {
      adeOwnership: { ...record.adeOwnership, closedAt },
      reclamation: {
        ...record.reclamation,
        status: record.reclamation?.pinned ? 'kept' : 'pending',
        eligibleAt: new Date(Date.parse(closedAt) + RETENTION_MS).toISOString()
      }
    })
    try {
      await this.deps.store.flush()
    } catch (error) {
      const current = this.require(id)
      if (current.adeOwnership?.closedAt === closedAt && current.reclamation) {
        this.update(id, {
          adeOwnership: { ...current.adeOwnership, closedAt: undefined },
          reclamation: { ...current.reclamation, eligibleAt: undefined }
        })
      }
      throw error
    }
    const current = this.require(id)
    this.schedule(current)
    return current
  }

  async integrated(record: TaskWorkspaceRecord): Promise<void> {
    // The caller already changed Git. On a write failure do not pretend it can be integrated again.
    const closedAt = record.adeOwnership?.closedAt
    const topLevel = !record.adeOwnership && !record.unitId && !record.parallelGroupId
    if ((closedAt || topLevel) && record.delivery && record.deliveryEvidence) {
      record = this.update(record.workspaceId, {
        reclamation: {
          status: 'pending', ...record.reclamation,
          eligibleAt: new Date(Math.max(Date.parse(record.updatedAt), Date.parse(closedAt ?? record.updatedAt)) + RETENTION_MS).toISOString()
        }
      })
    }
    try {
      await this.deps.store.flush()
    } catch (error) {
      const current = this.require(record.workspaceId)
      if (current.deliveryEvidence) {
        this.update(record.workspaceId, {
          deliveryEvidence: undefined,
          lastError: 'integration succeeded; delivery evidence could not be persisted for reclamation'
        })
      }
      throw error
    }
    this.schedule(this.require(record.workspaceId))
  }

  async preview(id: string): Promise<TaskWorkspaceReclaimPreview> {
    const { preview } = await this.inspect(this.require(id), 'manual')
    return { ...preview, version: this.issue(id, preview.version) }
  }

  async keep(id: string, pinned: boolean): Promise<TaskWorkspaceRecord> {
    const record = this.require(id)
    if (record.reclamation?.status === 'reclaimed') return record
    if (!this.isWorktree(record) || record.state === 'removed' ||
      this.exclusive.has(id) || record.reclamation?.status === 'reclaiming') {
      throw new TaskWorkspaceConflictError('task workspace cannot change its keep preference now')
    }
    const updated = this.update(id, {
      reclamation: {
        ...record.reclamation,
        status: pinned ? 'kept' : 'pending',
        pinned,
        reason: pinned ? 'kept by user' : undefined
      }
    })
    await this.deps.store.flush()
    this.schedule(updated)
    return updated
  }

  async reevaluate(id: string): Promise<TaskWorkspaceRecord> {
    const record = this.require(id)
    if (this.deps.pressureOnly && record.reclamation?.status !== 'reclaiming') return record
    if (this.isBusy(id) || !(this.automaticAt(record) <= Date.parse(this.deps.nowIso()))) return record
    return this.run(id, 'automatic')
  }

  private pressureCandidate(record: TaskWorkspaceRecord) {
    if (record.reclamation?.status === 'reclaiming' || record.lastError ||
        !(this.automaticAt(record) <= Date.parse(this.deps.nowIso()))) return
    return this.description(record)
  }

  private description(record: TaskWorkspaceRecord) {
    const kind = record.deliveryEvidence?.kind
    return {
      branch: record.branch, repositoryRoot: record.repositoryRoot,
      mergedBranch: kind === 'merge-branch', pinned: !!record.reclamation?.pinned,
      workspaceId: record.workspaceId, ownerThreadId: record.ownerThreadId, unitId: record.unitId,
      title: record.label || record.branch || record.workspaceId, path: record.path,
      updatedAt: record.updatedAt, worker: !!record.adeOwnership,
      hasCopies: !!record.environmentFill?.copied?.length,
      kind: kind === 'merge-branch' || kind === 'apply-patch' ? 'merged' as const : 'unchanged' as const
    }
  }

  /** Cheap prefilter only. This list never constitutes permission to reclaim. */
  pressureCandidates() {
    return this.deps.store.list().flatMap((record) => this.pressureCandidate(record) ?? [])
      .sort((a, b) => a.updatedAt.localeCompare(b.updatedAt))
  }

  // Generated files may have prevented collection of a no-change proof at closure.
  // A closed owner can qualify for *cache inspection only*, never for checkout removal.
  private residueEligible(record: TaskWorkspaceRecord): boolean {
    if (record.environmentFill?.copied.length) return false
    if (this.pressureCandidate(record)) return true
    const owner = record.adeOwnership, state = record.reclamation
    return this.isWorktree(record) && !!record.reclaimGitIdentity && !!record.reclaimGitEnvironment &&
      !record.deliveryEvidence && !record.delivery && !record.lastError && !record.parallelGroupId &&
      ['ready', 'captured'].includes(record.state) && !!owner?.closedAt && !owner.reusable &&
      (owner.kind !== 'worker' || owner.ownerId === record.unitId) && state?.status === 'pending' && !state.pinned &&
      !state.operation && !!state.eligibleAt && Math.max(Date.parse(state.eligibleAt), Date.parse(owner.closedAt) + RETENTION_MS,
        Date.parse(record.updatedAt) + RETENTION_MS) <= Date.parse(this.deps.nowIso())
  }

  storageInventory() {
    const candidates = this.pressureCandidates()
    const blocked = [], residueOnly = []
    for (const record of this.deps.store.list()) {
      if (!this.isWorktree(record) || record.state === 'removed' || record.reclamation?.status === 'reclaimed' || this.pressureCandidate(record)) continue
      const item = this.description(record)
      if (this.residueEligible(record)) residueOnly.push(item)
      else blocked.push({ ...item, reason: record.reclamation?.pinned ? 'protected' : this.isBusy(record.workspaceId) ||
        record.adeOwnership && !record.adeOwnership.closedAt ? 'active' : Number.isFinite(this.automaticAt(record)) ? 'retained' : 'unverified' })
    }
    return { candidates, ...(blocked.length ? { blocked } : {}), ...(residueOnly.length ? { residueOnly } : {}) }
  }

  /** An unknown runtime probe must not look like a successful empty weekly scan.
   * Do not fall through to a second, potentially different probe after a timeout. */
  async previewStorage(id: string, includeResidue = true) {
    const record = this.require(id)
    const candidate = this.pressureCandidate(record)
    if (candidate) {
      const { preview, git, unavailable } = await this.inspect(record, 'automatic')
      if (unavailable) return { preview: null, unavailable: true }
      if (preview.classification === 'in-use' || this.require(id) !== record) return { preview: null }
      // Unlike explicit integration cleanup, never snapshot staged files here.
      if (preview.classification === 'safe' && git?.uncommittedFiles === 0) {
        return { preview: { ...candidate, version: this.issue(`pressure:${id}`, preview.version) } }
      }
    }
    if (!includeResidue || this.isBusy(id) || !this.residueEligible(record)) return { preview: null }
    const occupancy = await this.occupancy(record, 'automatic')
    if (occupancy === 'unknown') return { preview: null, unavailable: true }
    if (occupancy !== 'idle' || this.require(id) !== record) return { preview: null }
    const items = await inspectResidue(record, this.deps.worktreeRoot, Date.parse(this.deps.nowIso())).catch(() => [])
    if (!items.length || this.isBusy(id) || this.require(id) !== record) return { preview: null }
    const residue = items.map(({ name, kind, bytes, newest, fingerprint, shared }) => ({ name, kind, bytes, newest,
      ...(shared ? { shared: true } : { version: this.issue(`residue:${id}:${name}`, fingerprint) }) }))
    return { preview: null, residue }
  }

  async quarantine(id: string, version: string) {
    const record = this.require(id)
    const idle = async () => this.require(id) === record && this.residueEligible(record) &&
      await this.occupancy(record, 'automatic') === 'idle' && this.require(id) === record
    if (this.isBusy(id) || !record.repositoryRoot || !this.residueEligible(record)) return false
    // A consumed token must be a no-op before inspecting a registration that no longer exists.
    const prefix = `residue:${id}:`
    const now = Date.parse(this.deps.nowIso())
    const issued = Array.from(this.previews).some(([key, grant]) =>
      key.startsWith(prefix) && grant.version === version && grant.expires > now)
    if (!issued) return false
    this.exclusive.add(id)
    try {
      return await this.deps.withGitWrite(record.repositoryRoot, async () => {
        if (!await idle()) return false
        const items = await inspectResidue(record, this.deps.worktreeRoot, Date.parse(this.deps.nowIso()))
        const item = items.find(entry => !entry.shared && this.matches(`residue:${id}:${entry.name}`, version, entry.fingerprint))
        if (!item) return false
        await quarantineResidue(this.deps.worktreeRoot, item, record, Date.parse(this.deps.nowIso()), async () => await idle() &&
          this.matches(`residue:${id}:${item.name}`, version, item.fingerprint))
        this.previews.delete(`residue:${id}:${item.name}`)
        return true
      })
    } finally { this.exclusive.delete(id) }
  }

  async reclaimPressure(id: string, version: string, deleteMergedBranch = false): Promise<TaskWorkspaceRecord> {
    if (!this.pressureCandidate(this.require(id))) throw new TaskWorkspaceConflictError('workspace no longer eligible')
    return this.run(id, 'automatic', version, deleteMergedBranch)
  }

  async reclaim(id: string, version: string): Promise<TaskWorkspaceRecord> {
    return this.run(id, 'manual', version)
  }

  async discard(id: string, confirm: boolean, version?: string): Promise<TaskWorkspaceRecord> {
    const record = this.require(id)
    if (record.state === 'integrated') {
      throw new TaskWorkspaceConflictError('integrated workspaces must use safe reclaim')
    }
    if (!confirm || !version) {
      const inspection = await this.inspect(record, 'discard')
      throw this.discardPending(id, inspection)
    }
    return this.run(id, 'discard', version)
  }

  private async run(id: string, requested: ReclaimOperation, version?: string, deleteMergedBranch = false): Promise<TaskWorkspaceRecord> {
    const initial = this.require(id)
    if (initial.reclamation?.status === 'reclaimed') {
      if (requested === 'automatic' || (initial.reclamation.operation === requested &&
        initial.reclamation.requestVersion === version)) return initial
      throw new TaskWorkspaceConflictError('task workspace has already been reclaimed')
    }
    if (!initial.repositoryRoot || this.isBusy(id)) {
      if (requested === 'automatic') return initial
      throw new TaskWorkspaceConflictError('task workspace is in use or has no managed checkout')
    }
    this.exclusive.add(id)
    try {
      return await this.deps.withGitWrite(initial.repositoryRoot, async () => {
        const record = this.require(id)
        // Ownership or the deadline may have changed while queued behind a Git write.
        const pressure = requested === 'automatic' && version !== undefined
        if (requested === 'automatic' && !(this.automaticAt(record) <= Date.parse(this.deps.nowIso()))) return record
        if (this.deps.pressureOnly && requested === 'automatic' && !pressure && record.reclamation?.status !== 'reclaiming') return record
        const operation = requested
        const inspection = await this.inspect(record, operation, true)
        if (pressure && (!this.pressureCandidate(record) || inspection.git?.uncommittedFiles !== 0 ||
            !this.matches(`pressure:${id}`, version, inspection.preview.version))) {
          throw new TaskWorkspaceConflictError('workspace cleanup preview expired or no longer safe')
        }
        if (requested !== 'automatic' && !this.matches(id, version, inspection.preview.version, requested === 'discard')) {
          const key = requested === 'discard' ? `discard:${id}` : id
          if (this.previews.get(key)?.version === version) this.previews.delete(key)
          if (requested === 'discard') throw this.discardPending(id, inspection)
          throw new TaskWorkspaceConflictError('reclaim preview expired; refresh and review the workspace again')
        }
        const evaluated = inspection.git
        if (!evaluated || inspection.preview.classification !== 'safe') {
          if (requested !== 'automatic') throw new TaskWorkspaceConflictError(inspection.preview.reason)
          const current = this.require(id)
          if (current.reclamation?.status === 'reclaiming' || current.reclamation?.reason === inspection.preview.reason) return current
          const updated = this.update(id, {
            reclamation: { ...current.reclamation, status: 'pending', reason: inspection.preview.reason }
          })
          await this.deps.store.flush()
          return updated
        }
        // A crash can leave either side of the Git removal journaled. On desktop a
        // journal is not a new grant: reconcile an already absent checkout, or
        // release an intact one for a future consented, low-space inspection.
        // Never execute Git writes from a timer without the live desktop probe.
        if (this.deps.pressureOnly && requested === 'automatic' && !pressure) {
          const updated = this.update(id, {
            reclamation: evaluated.absent
              ? { ...record.reclamation, status: 'reclaimed', branchKept: evaluated.branchKept, reason: evaluated.reason }
              : { status: 'pending', eligibleAt: record.reclamation?.eligibleAt }
          })
          try {
            await this.deps.store.flush()
          } catch (error) {
            this.update(id, { reclamation: record.reclamation })
            throw error
          }
          return updated
        }
        if (await this.occupancy(record, operation) !== 'idle') {
          if (requested === 'automatic') return record
          throw new TaskWorkspaceConflictError('task workspace occupancy changed or could not be verified')
        }
        const journal = this.update(id, {
          reclamation: {
            ...record.reclamation, status: 'reclaiming', operation,
            requestVersion: version ?? record.reclamation?.requestVersion,
            branchTip: record.reclamation?.branchTip ?? evaluated.branchTip,
            reason: operation === 'discard' ? 'permanent discard confirmed' : 'reclaiming the managed checkout'
          }
        })
        try {
          await this.deps.store.flush()
          // A probe can change while waiting for durable storage; recheck before Git.
          if (await this.occupancy(journal, operation) !== 'idle') {
            throw new TaskWorkspaceConflictError('task workspace occupancy changed or could not be verified')
          }
        } catch (error) {
          this.update(id, { reclamation: record.reclamation })
          throw error
        }
        const result = await this.deps.git.execute(journal, evaluated, operation === 'discard' ? 'discard' : 'reclaim',
          pressure && deleteMergedBranch && record.deliveryEvidence?.kind === 'merge-branch')
        const updated = this.update(id, {
          ...(operation === 'discard' ? { state: 'removed' as const } : {}),
          reclamation: {
            ...journal.reclamation, status: 'reclaimed', reason: result.reason?.slice(0, 2_048), branchKept: result.branchKept
          }
        })
        try {
          await this.deps.store.flush()
        } catch (error) {
          this.update(id, { state: journal.state, reclamation: journal.reclamation })
          throw error
        }
        return updated
      })
    } finally {
      this.exclusive.delete(id)
      const record = this.deps.store.get(id)
      if (record) this.schedule(record, true)
    }
  }

  private async inspect(record: TaskWorkspaceRecord, operation: ReclaimOperation, hasClaim = false): Promise<Inspection> {
    const eligibleAt = record.reclamation?.eligibleAt
    const response = (
      classification: TaskWorkspaceReclaimPreview['classification'], message: string, git?: ReclaimGitEvaluation
    ): Inspection => ({
      preview: {
        workspaceId: record.workspaceId,
        version: createHash('sha256').update(JSON.stringify([
          operation, record.workspaceId, record.state, record.path, record.repositoryRoot, record.branch,
          record.ownerThreadId, record.updatedAt, record.environmentFill, record.parallelGroupId,
          record.unitId, record.adeOwnership, record.reclamation, record.delivery, record.deliveryEvidence,
          record.reclaimGitIdentity, record.reclaimGitEnvironment, classification, message, git?.fingerprint
        ])).digest('hex'),
        classification, reason: message.slice(0, 2_048),
        ...(eligibleAt ? { eligibleAt } : {}),
        ...(git?.estimatedBytes !== undefined ? { estimatedBytes: git.estimatedBytes } : {})
      },
      git
    })
    if (!this.isWorktree(record)) return response('attention', 'not a host-managed worktree')
    if (record.reclamation?.status === 'reclaimed' || record.state === 'removed') {
      return response('attention', 'workspace has already been removed')
    }
    if ((!hasClaim && this.exclusive.has(record.workspaceId)) || this.users.has(record.workspaceId) ||
      record.state === 'creating' || record.state === 'setting-up') {
      return response('in-use', 'workspace is in use')
    }
    if (record.reclamation?.status === 'reclaiming' &&
      (record.reclamation.operation === 'discard') !== (operation === 'discard')) {
      return response('attention', 'a different reclamation operation is incomplete')
    }
    const occupancy = await this.occupancy(record, operation)
    if (occupancy === 'in-use') return response('in-use', 'workspace is in use')
    if (occupancy !== 'idle') return { ...response('attention', 'workspace occupancy could not be verified'), unavailable: true }
    if (record.reclamation?.pinned) return response('attention', 'workspace is kept by user')
    if (operation === 'automatic' && !(this.automaticAt(record) <= Date.parse(this.deps.nowIso()))) {
      return response('attention', 'workspace is not eligible for automatic reclamation')
    }
    // Explicit cleanup keeps the existing ADE grace, not the automatic retention period.
    if (operation === 'manual' && record.adeOwnership?.closedAt && eligibleAt &&
      Math.min(Date.parse(eligibleAt), Date.parse(record.updatedAt) + MANUAL_GRACE_MS) > Date.parse(this.deps.nowIso())) {
      return response('attention', 'workspace is in the ten-minute grace period')
    }
    try {
      const git = await this.deps.git.evaluate(record, operation === 'discard' ? 'discard' : 'reclaim')
      // Do not issue a safe preview after local admission or metadata changed during Git inspection.
      if (this.deps.store.get(record.workspaceId) !== record || this.users.has(record.workspaceId) ||
        (!hasClaim && this.exclusive.has(record.workspaceId))) {
        return response('in-use', 'workspace changed while being inspected')
      }
      if (!git.fingerprint) return response('attention', 'workspace Git revision is unknown')
      if (record.reclamation?.branchTip && git.branchTip && record.reclamation.branchTip !== git.branchTip) {
        return response('attention', 'task branch changed since reclamation began', git)
      }
      return response(git.classification, git.reason, git)
    } catch (error) {
      return response('attention', `could not verify workspace: ${reason(error)}`)
    }
  }

  private async occupancy(record: TaskWorkspaceRecord, operation: ReclaimOperation): Promise<TaskWorkspaceReclaimOccupancy> {
    const probe = this.probe
    if (!probe) return 'unknown'
    let timeout: ReturnType<typeof setTimeout> | undefined
    try {
      return await Promise.race([
        Promise.resolve(probe(record, operation === 'automatic')),
        new Promise<'unknown'>((resolve) => { timeout = setTimeout(() => resolve('unknown'), OCCUPANCY_TIMEOUT_MS) })
      ])
    } catch {
      return 'unknown'
    } finally {
      if (timeout) clearTimeout(timeout)
    }
  }

  /** A missing deadline is not permission to delete an old directory. Only a verified
   * top-level integration can use the persisted record timestamp as a fallback. */
  private automaticAt(record: TaskWorkspaceRecord): number {
    const { adeOwnership: owner, reclamation, deliveryEvidence: evidence } = record
    if (!this.isWorktree(record) || record.parallelGroupId || !record.reclaimGitIdentity || !record.reclaimGitEnvironment ||
      !evidence || evidence.workspaceId !== record.workspaceId || reclamation?.pinned ||
      reclamation?.status === 'kept' || reclamation?.status === 'reclaimed' ||
      (reclamation?.operation && reclamation.operation !== 'automatic')) return Infinity
    if (owner) {
      if (!owner.closedAt || owner.reusable || !reclamation?.eligibleAt ||
        (owner.kind === 'worker' && record.unitId !== owner.ownerId)) return Infinity
    } else if (record.unitId) return Infinity // Unknown worker, not a top-level task.
    if (evidence.kind === 'research' || evidence.kind === 'no-change') {
      if (!owner || !['ready', 'captured'].includes(record.state)) return Infinity
    } else if (record.state !== 'integrated' || record.delivery?.mode !== evidence.kind || record.lastError) return Infinity

    // Resume a durable automatic intent promptly; never adopt a manual/discard journal.
    if (reclamation?.status === 'reclaiming') return reclamation.operation === 'automatic' ? 0 : Infinity
    // Older releases recorded a ten-minute deadline, sometimes before a later integration.
    return Math.max(Date.parse(record.updatedAt) + RETENTION_MS,
      owner?.closedAt ? Date.parse(owner.closedAt) + RETENTION_MS : 0,
      reclamation?.eligibleAt ? Date.parse(reclamation.eligibleAt) : 0)
  }

  private schedule(record: TaskWorkspaceRecord, afterAttempt = false): void {
    const id = record.workspaceId
    const previous = this.timers.get(id)
    if (previous) clearTimeout(previous)
    this.timers.delete(id)
    // Never abandon a journal that was durably started before a crash or an upgrade.
    if (!this.probe || (this.deps.pressureOnly && record.reclamation?.status !== 'reclaiming')) return
    const remaining = this.automaticAt(record) - Date.parse(this.deps.nowIso())
    if (!Number.isFinite(remaining)) return
    const retry = record.reclamation?.status === 'reclaiming' ? JOURNAL_RETRY_MS : RETENTION_MS
    const timer = setTimeout(() => {
      this.timers.delete(id)
      runWithoutTurnMutationFence(() => runWithoutManagerDataMutexContext(() => {
        void this.reevaluate(id).catch((error: unknown) => {
          console.warn('[kun] could not reclaim task workspace', { id, reason: reason(error) })
        }).finally(() => {
          const current = this.deps.store.get(id)
          if (current && !this.timers.has(id)) this.schedule(current, true)
        })
      }))
    }, Math.min(RETENTION_MS, Math.max(afterAttempt ? retry : 0, remaining)))
    timer.unref?.()
    this.timers.set(id, timer)
  }

  private discardPending(id: string, { preview, git }: Inspection): TaskWorkspaceDiscardPending {
    if (preview.classification !== 'safe') this.previews.delete(`discard:${id}`)
    return new TaskWorkspaceDiscardPending({
      ...(preview.classification === 'safe' ? { version: this.issue(id, preview.version, true) } : {}),
      reason: preview.reason,
      ...(git?.uncommittedFiles !== undefined ? { uncommittedFiles: git.uncommittedFiles } : {}),
      ...(git?.unpushedCommits !== undefined ? { unpushedCommits: git.unpushedCommits } : {})
    })
  }

  private issue(id: string, digest: string, discard = false): string {
    const key = discard ? `discard:${id}` : id
    const existing = this.previews.get(key)
    const now = Date.parse(this.deps.nowIso())
    if (existing && existing.digest === digest && existing.expires > now) return existing.version
    for (const [entry, issued] of this.previews) {
      if (issued.expires <= now) this.previews.delete(entry)
    }
    const version = randomBytes(32).toString('hex')
    this.previews.set(key, { version, digest, expires: now + PREVIEW_TTL_MS })
    return version
  }

  private matches(id: string, version: string | undefined, digest: string, discard = false): boolean {
    const issued = this.previews.get(discard ? `discard:${id}` : id)
    return issued !== undefined && issued.version === version && issued.digest === digest &&
      issued.expires > Date.parse(this.deps.nowIso())
  }

  private invalidate(id: string): void {
    this.previews.delete(id)
    this.previews.delete(`discard:${id}`)
    this.previews.delete(`pressure:${id}`)
    for (const key of this.previews.keys()) if (key.startsWith(`residue:${id}:`)) this.previews.delete(key)
  }

  private isBusy(id: string): boolean {
    return this.exclusive.has(id) || this.users.has(id)
  }

  private isWorktree(record: TaskWorkspaceRecord): boolean {
    return record.isolation === 'worktree' && !!record.repositoryRoot && !!record.baseRevision &&
      record.path !== record.sourceRoot && record.path !== record.repositoryRoot
  }

  private require(id: string): TaskWorkspaceRecord {
    const record = this.deps.store.get(id)
    if (!record) throw new TaskWorkspaceConflictError('task workspace not found')
    return record
  }

  private update(id: string, patch: Partial<TaskWorkspaceRecord>): TaskWorkspaceRecord {
    const next = this.deps.store.update(id, { ...patch, updatedAt: this.deps.nowIso() })
    if (!next) throw new TaskWorkspaceConflictError('task workspace not found')
    this.invalidate(id)
    this.deps.emit(id)
    return next
  }
}
