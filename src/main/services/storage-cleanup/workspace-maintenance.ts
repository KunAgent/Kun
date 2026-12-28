import { randomUUID } from 'node:crypto'
import { scheduleFor, type WorkspaceCleanupPreference, type WorkspaceResult, type WorkspaceRules, type WorkspaceRun } from '../../../shared/workspace-cleanup'
import { StorageCleanupConfigStore } from './config-store'
import { freeWorkspaceBytes, inspectWorkspaces, type WorkspaceAction, type WorkspaceCleanupHost, type WorkspacePass } from './workspaces'

const DAY_MS = 86_400_000
const GiB = 1024 ** 3

type Context = { root: string; store: StorageCleanupConfigStore; now: number; current: () => boolean }
type Review = { id: string; root: string; expires: number; actions: Map<string, WorkspaceAction>; rules: WorkspaceRules }

/** All work here is serialized with other storage operations by StorageCleanupService. */
export class WorkspaceMaintenance {
  private review?: Review
  private notice?: { level: number; until: number }
  private lastFailure?: { status: string; until: number }

  constructor(private readonly host: WorkspaceCleanupHost,
    private readonly notify?: (free: number, estimate: number) => Promise<void>) {}

  invalidate() { this.review = undefined }

  async preview(ctx: Context, rules: WorkspaceRules) {
    this.invalidate()
    const actions = new Map<string, WorkspaceAction>()
    const plan = await inspectWorkspaces(ctx.root, this.host, rules, ctx.now, undefined, actions)
    if (!ctx.current()) throw new Error('Workspace cleanup settings changed. Preview again.')
    const id = randomUUID()
    this.review = { id, rules: structuredClone(rules), actions, root: ctx.root, expires: ctx.now + 5 * 60_000 }
    return { ...plan, previewId: id }
  }

  async manual(ctx: Context, input: WorkspaceRun) {
    const review = this.review
    if (!review || input.confirmed !== true || input.previewId !== review.id || review.root !== ctx.root ||
        review.expires <= ctx.now || !ctx.current()) throw new Error('Workspace preview expired. Preview again.')
    const selected = new Map<string, string>()
    for (const id of input.actionIds) {
      const item = review.actions.get(id)
      if (!item || selected.has(item.key)) throw new Error('Invalid workspace selection.')
      selected.set(item.key, item.version)
    }
    if (!selected.size) throw new Error('Select at least one item.')
    this.invalidate()
    return this.run(ctx, review.rules, 'manual', selected, undefined, input.deleteMergedBranches)
  }

  async automatic(ctx: Context, pref: WorkspaceCleanupPreference) {
    if (!pref.consent || !ctx.current()) return
    const { root, now, store } = ctx
    const { intervalDays, lowGiB } = scheduleFor(pref.rules)
    const due = intervalDays > 0 && now >= Date.parse(pref.lastScheduledAt ?? pref.consent.at) + intervalDays * DAY_MS
    const free = await (this.host.freeBytes ?? freeWorkspaceBytes)(root).catch(() => undefined)
    if (!ctx.current()) return
    if (free === undefined || !Number.isFinite(free) || free < 0) {
      if (due) await this.record(ctx, 'scheduled', { status: 'retry', issues: [{ reason: 'unavailable' }],
        workspaces: 0, estimatedBytes: 0, quarantined: 0, trashBytes: 0, skipped: 0 })
      return
    }
    const low = free < lowGiB * GiB
    if (low || due) {
      const outcome = await this.run(ctx, pref.rules, low ? 'pressure' : 'scheduled', undefined, free)
      if (due && !low && ctx.current() && (outcome.status === 'completed' || outcome.status === 'empty')) {
        await store.update(config => ctx.current() && config.workspaceCleanup?.consent?.at === pref.consent?.at ? {
          ...config, workspaceCleanup: { ...pref, lastScheduledAt: new Date(now).toISOString() }
        } : config)
      }
      if (outcome.workspaces || outcome.status !== 'empty' || !ctx.current()) return
    }
    if (!this.notify) return
    const level = [2, 5, 20].find(limit => free < limit * GiB)
    if (!level) { this.notice = undefined; return }
    if (this.notice && this.notice.level <= level && now < this.notice.until) return
    const plan = await inspectWorkspaces(root, this.host, pref.rules, now, undefined, undefined, free)
    if (!plan.unavailable && ctx.current()) {
      await this.notify(free, plan.items.reduce((sum, item) => sum + item.bytes, 0))
      this.notice = { level, until: now + DAY_MS }
    }
  }

  private async record(ctx: Context, mode: WorkspacePass['mode'], result: WorkspaceResult) {
    // A locked desktop must not fill the history every five minutes. Coalesce the
    // history row only, never the scheduled check or the next retry.
    if (mode !== 'manual' && (result.status === 'failed' || result.status === 'retry')) {
      const status = `${mode}:${result.status}:${result.issues?.[0]?.reason}`
      if (this.lastFailure?.status === status && this.lastFailure.until > ctx.now) return
      this.lastFailure = { status, until: ctx.now + DAY_MS }
    } else this.lastFailure = undefined
    if (mode === 'pressure' && (result.status === 'empty' || result.status === 'retry')) return
    await ctx.store.appendHistory({ runId: `workspaces-${randomUUID()}`, startedAt: new Date(ctx.now).toISOString(),
      reason: 'workspacePressure', trigger: mode, ...result })
  }

  private async run(ctx: Context, rules: WorkspaceRules, mode: WorkspacePass['mode'], selected?: Map<string, string>,
    free?: number, deleteMergedBranches = false) {
    const result: WorkspaceResult = { workspaces: 0, estimatedBytes: 0, quarantined: 0, trashBytes: 0, skipped: 0 }
    const issues: NonNullable<WorkspaceResult['issues']> = []
    const issue: WorkspacePass['issue'] = (reason, workspaceId) => {
      if (issues.length < 20) issues.push({ reason, workspaceId })
    }
    const measure = () => (this.host.freeBytes ?? freeWorkspaceBytes)(ctx.root).catch(() => undefined)
    const before = free ?? await measure()
    let latest: number | undefined
    try {
      await inspectWorkspaces(ctx.root, this.host, rules, ctx.now, {
        mode, selected, canReclaim: ctx.current, issue, deleteMergedBranches,
        afterPressureCheck(available) { latest = available },
        onReclaimed(bytes, quarantine, deleted) {
          latest = undefined
          if (deleted) result.deletedBranches = (result.deletedBranches ?? 0) + 1
          if (quarantine) { result.quarantined++; result.trashBytes += bytes }
          else { result.workspaces++; result.estimatedBytes += bytes }
        }
      }, undefined, before)
    } catch {
      // A transport failure may follow a successful write. Never replay its grant.
      issue('failed')
    }
    const done = result.workspaces + result.quarantined
    if (selected) result.skipped = selected.size - done
    if (!ctx.current()) issue('interrupted')
    if (result.skipped && !issues.length) issue('changed')
    if (issues.length) result.issues = issues
    result.status = done ? issues.length ? 'partial' : 'completed' :
      !issues.length ? 'empty' : issues.some(i => i.reason === 'failed') ? 'failed' : 'retry'
    if (done && before !== undefined && Number.isFinite(before)) {
      const after = latest ?? await measure()
      if (after !== undefined && Number.isFinite(after)) result.actualBytes = Math.max(0, after - before)
    }
    await this.record(ctx, mode, result)
    return result
  }
}
