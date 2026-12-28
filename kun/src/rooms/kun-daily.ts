import { randomUUID } from 'node:crypto'
import { AgentFeaturesSchema, KUN_DEFAULT_AGENT_ID } from '../contracts/agent-identities.js'
import type { DailyBlock, DailyEvent, DailyItem, DailyPolicy, DailyView } from '../contracts/kun-daily.js'
import { RoomMessageSchema, type Room } from '../contracts/rooms.js'
import { isBoundGmailSensitiveRoom } from '../gmail/thread-data-state.js'
import { readDirectMailHold } from '../agents/agent-direct-mail-hold.js'
import { dailyChecks, dailyPriority } from './kun-daily-checks.js'
import { cleanDailyFile, inspectDailyFile, inspectDailyProject, replaceDailyFile, type DailyWorkspace } from './kun-daily-workspace.js'
import { localGitBinding } from './local-git-patrol.js'
import { roomFingerprint } from './room-fingerprint.js'
import { interactionId } from './room-interaction-store.js'
import { availableLead, kunRoomId } from './room-projects.js'
import type { RoomRuntimeDeps } from './room-runtime-types.js'
import { RoomStoreConflictError, type RoomStoreCommit } from './room-store.js'
import { invalidateTickReads } from './room-tick-reads.js'

const roomId = kunRoomId
const maxJobs = 5
const kind = 'kun_daily' as const
const dayOf = (now: Date) => [now.getFullYear(), String(now.getMonth() + 1).padStart(2, '0'), String(now.getDate()).padStart(2, '0')].join('-')
function nextPatrol(now: Date) {
  const next = new Date(now)
  next.setHours([9, 14, 18].find(h => h > now.getHours()) ?? 33, 0, 0, 0)
  return next.toISOString()
}

type Job = DailyItem & { digest: string; expected?: string; repairable: boolean; reported?: DailyBlock | 'verified' }
type Plan = Pick<DailyView, 'day' | 'mode' | 'status' | 'inspected' | 'lastCheck' | 'nextCheck'> & {
  items: Job[]; cursor: number; started: number; grant?: string
}
const initial = (now: Date): Plan => ({ day: dayOf(now), mode: 'observe', status: 'pending', inspected: 0, items: [], cursor: 0, started: 0 })
const active = (item: Job) => ['working', 'checking', 'retry'].includes(item.phase)
const runnable = (item: Job) => item.phase === 'queued' || active(item)
function event(job: Job, at: string, action: DailyEvent['kind'], reason?: DailyBlock) {
  if (action !== 'found' && action !== 'carried' && action !== 'changed') {
    job.phase = action
    job.block = reason
  }
  job.events.push({ at, kind: action, attempt: job.attempts, reason })
  if (job.events.length > 16) job.events.splice(1, 1)
}

/** The workspace comes only from the single private Kun conversation, never
 * from an inbox entry, the active Code tab, a client path, or an agent prompt. */
async function load(deps: RoomRuntimeDeps, now: Date) {
  invalidateTickReads()
  const { store } = deps
  const row = await store.get<Room>('room', roomId)
  const fail = (status: DailyView['status']) => ({ status } as const)
  if (!row || row.value.id !== roomId || row.value.project || !row.value.privateWorkspace) return fail('unconnected')
  const agent = await availableLead(store, row.value)
  if (agent?.id !== KUN_DEFAULT_AGENT_ID || agent.value.setup?.status === 'pending' ||
      await isBoundGmailSensitiveRoom(deps.threadStore, roomId)) return fail('disabled')
  const flags = await store.get('agent_features', 'features')
  const features = AgentFeaturesSchema.parse(flags?.value ?? {})
  const room = row.value, member = room.members[0], profile = deps.profiles()[agent.value.presetId]
  const limits = [member.presetSnapshot, profile, agent.value.capabilityOverrides, member.capabilityOverrides]
  const permits = (name: string) => limits.every(p => !p?.blockedTools?.includes(name) && (!p?.allowedTools || p.allowedTools.includes(name)))
  if (!features.identities || !features.reminders || !permits('read') || member.executor || member.workbenchPolicy?.code === 'off') return fail('disabled')
  const repo = await localGitBinding(room, agent.value).catch(() => null)
  if (!repo) return fail('unavailable')
  const target: DailyWorkspace = { room, agent: agent.value, repo: repo.id, root: repo.root }
  const scope = roomFingerprint(['kun-daily-v1', roomId, room.privateEpoch, room.privateContextGeneration, repo.id])
  const id = interactionId('daily', scope)
  const saved = await store.get<Plan>(kind, id)
  const plan = saved?.value ?? initial(now)
  const canRepair = !!room.privateExecutionPolicy && room.privateExecutionPolicy.sandboxMode !== 'read-only' &&
    profile?.toolPolicy !== 'readOnly' && member.presetSnapshot?.toolPolicy !== 'readOnly' && permits('edit') && permits('write')
  const grant = roomFingerprint([scope, agent.revision, room.privateExecutionPolicy, flags?.revision, limits, canRepair])
  if (plan.mode === 'repair' && (!canRepair || plan.grant !== grant)) plan.mode = 'observe'
  const revision = saved?.revision ?? -1
  const checks = [row, agent].map(({ kind, id, revision }) => ({ kind, id, expectedRevision: revision }))
  return { target, project: repo.name, scope, id, revision, plan, grant, canRepair,
    checks: [...checks, { kind: 'agent_features' as const, id: 'features', expectedRevision: flags?.revision ?? null },
      { kind, id, expectedRevision: saved?.revision ?? null }] }
}
type Context = Extract<Awaited<ReturnType<typeof load>>, { target: DailyWorkspace }>

export async function dailyView(deps: RoomRuntimeDeps, source: string, now = new Date()): Promise<DailyView> {
  if (source !== roomId) throw new RoomStoreConflictError('Kun conversation required')
  const ctx = await load(deps, now)
  if (!('target' in ctx)) return { roomId, status: ctx.status, scope: '', revision: -1, day: dayOf(now), project: '',
    mode: 'observe', canRepair: false, inspected: 0, items: [] }
  const { plan, canRepair, revision, scope, project, target } = ctx
  const today = dayOf(now)
  return { roomId, scope, revision, day: today, project, workspace: target.root, mode: plan.mode, canRepair,
    status: plan.mode === 'paused' ? 'paused' : plan.status, inspected: plan.inspected, lastCheck: plan.lastCheck,
    nextCheck: plan.mode === 'paused' ? undefined : plan.nextCheck,
    items: plan.items.filter(job => job.phase !== 'verified' || plan.day === today).map(({ id, rule, path, line, count, phase, attempts, events, block }) =>
      ({ id, rule, path, line, count, phase, attempts, events, block })) }
}

async function save(deps: RoomRuntimeDeps, ctx: Context, now: Date, report = false) {
  const { id, plan } = ctx
  const commit: Required<Pick<RoomStoreCommit, 'checks' | 'puts' | 'events'>> = {
    checks: [...ctx.checks], puts: [{ kind, id, roomId, value: plan }], events: [{ kind: 'kun_daily.updated', roomId, payload: { id } }]
  }
  if (report && plan.items.length) {
    // The receipt lives on the finding, not the summary count. Carried holds
    // keep it, but a new occurrence gets its own notification, even at the same path.
    const verified = plan.items.filter(j => j.phase === 'verified' && j.reported !== 'verified')
    const blocked = plan.items.filter(j => j.phase === 'blocked' && j.block !== 'budget' && j.reported !== j.block)
    if (verified.length || blocked.length) {
      for (const job of verified) job.reported = 'verified'
      for (const job of blocked) job.reported = job.block
      const messageId = interactionId('daily-report', id, ctx.revision)
      const permission = blocked.some(j => j.block === 'permission')
      const message = RoomMessageSchema.parse({ id: messageId, roomId, messageSeq: 1, authorKind: 'system', authorLabelSnapshot: '小 Kun',
        status: 'final', createdAt: now.toISOString(), bodyRevision: 0, mentionMemberIds: [], attachmentIds: [],
        body: ['小 Kun · 本地项目巡查', verified.length && `本轮已修复并通过静态复验 ${verified.length} 项。`,
          blocked.length && `${blocked.length} 项暂未修改或未通过复验，可在「每日待办」查看原因。`,
          permission && ctx.canRepair && '当前只巡查。如需自动修复，可在「日常巡视」中授权本项目。'].filter(Boolean).join('\n') })
      commit.checks.push({ kind: 'message', id: messageId, expectedRevision: null })
      commit.puts.push({ kind: 'message', id: messageId, roomId, value: message })
      commit.events.push({ kind: 'message.created', roomId, payload: { id: messageId } })
    }
  }
  await deps.store.commit({ requestId: randomUUID(), ...commit })
}

/** Called only under the protected desktop consent route, in the room lane. */
export async function setDailyPolicy(deps: RoomRuntimeDeps, input: DailyPolicy, now = new Date()) {
  const ctx = await load(deps, now)
  if (input.roomId !== roomId || !('target' in ctx) || ctx.scope !== input.scope || ctx.revision !== input.revision ||
      input.mode === 'repair' && !ctx.canRepair) throw new RoomStoreConflictError('Project or daily policy changed')
  const { plan } = ctx
  plan.mode = input.mode
  plan.grant = input.mode === 'repair' ? ctx.grant : undefined
  plan.status = 'pending'
  plan.nextCheck = undefined
  await deps.assertOwnership()
  await save(deps, ctx, now)
}

function reconcile(ctx: Context, scan: Awaited<ReturnType<typeof inspectDailyProject>>, now: Date) {
  const { plan } = ctx, at = now.toISOString()
  const done = plan.items.filter(job => job.phase === 'verified')
  const pending: Job[] = []
  for (const file of scan.files) for (const finding of file.findings) {
    const id = interactionId('daily-job', ctx.scope, file.path, finding.rule)
    const old = plan.items.find(j => j.id === id)
    const job: Job = old?.digest === file.digest && old.phase !== 'verified' ? old : {
      ...finding, id, path: file.path, digest: file.digest, phase: 'queued', attempts: 0, events: []
    }
    if (!job.events.length) event(job, at, 'found')
    if (!active(job)) {
      const reason = !job.repairable ? 'manual' : plan.mode !== 'repair' ? 'permission' :
        job.attempts >= 2 ? 'failed' : plan.started >= maxJobs ? 'budget' : undefined
      if (reason && reason !== job.block) event(job, at, 'blocked', reason)
      if (!reason && job.phase === 'blocked') event(job, at, 'queued')
    }
    pending.push(job)
  }
  pending.sort((a, b) => dailyPriority[a.rule] - dailyPriority[b.rule] || a.path.localeCompare(b.path))
  plan.items = [...pending.slice(0, 32), ...done.filter(d => !pending.some(p => p.id === d.id))]
  plan.inspected = scan.files.length
  plan.cursor = scan.cursor
  plan.lastCheck = at
  plan.nextCheck = nextPatrol(now)
  plan.status = 'ready'
}

function failed(job: Job, at: string) {
  if (job.attempts < 2) event(job, at, 'retry')
  else event(job, at, 'blocked', 'failed')
}

/** One bounded transition per pass. A write intent (including its exact output
 * digest) is durable before the rename. A crash between rename and receipt
 * therefore resumes by checking bytes, never by blindly applying the edit. */
export async function dailyStep(deps: RoomRuntimeDeps, exclusive: <T>(op: () => Promise<T>) => Promise<T>,
  signal: AbortSignal, now = new Date()): Promise<boolean> {
  const ctx = await load(deps, now)
  if (!('target' in ctx) || ctx.plan.mode === 'paused') return false
  const { target, plan } = ctx, at = now.toISOString()
  const busy = async () => !!await readDirectMailHold(deps.store, roomId, now.getTime()) ||
    (await deps.store.list('request', { roomId, status: ['running', 'pending', 'stopping', 'recovery_required'], limit: 1 })).length > 0
  const guard = async () => {
    signal.throwIfAborted()
    const current = await load(deps, now)
    if (!('target' in current) || current.scope !== ctx.scope || ctx.revision !== current.revision || current.grant !== ctx.grant ||
        current.plan.mode !== plan.mode || await busy()) throw new RoomStoreConflictError('Daily work deferred')
    await deps.assertOwnership()
    signal.throwIfAborted()
  }
  const persist = async (report = false) => exclusive(async () => {
    await guard()
    await save(deps, ctx, now, report)
    return plan.status === 'scanning' || plan.items.some(runnable)
  })
  const newDay = plan.day !== dayOf(now)
  if (newDay) {
    plan.day = dayOf(now)
    // An in-flight job resumes without passing through 'queued' again. Reserve
    // its slot before allowing any new repairs, including after a restart.
    plan.started = plan.items.filter(active).length
    plan.items = plan.items.filter(job => job.phase !== 'verified')
    for (const job of plan.items) {
      if (!active(job)) job.attempts = 0
      event(job, at, 'carried')
    }
    plan.nextCheck = undefined
  }
  const running = plan.items.find(active)
  const due = !plan.nextCheck || Date.parse(plan.nextCheck) <= now.getTime()
  if (!running && !due && !plan.items.some(runnable)) return false
  if (await busy()) return false
  if (!running && due) {
    if (plan.status !== 'scanning') {
      plan.status = 'scanning'
      return persist()
    }
    try {
      const scan = await inspectDailyProject(target, plan.items.filter(j => j.phase !== 'verified').map(j => j.path), plan.cursor, signal)
      reconcile(ctx, scan, now)
    } catch {
      signal.throwIfAborted()
      plan.status = 'deferred'
      plan.nextCheck = new Date(now.getTime() + 15 * 60_000).toISOString()
      return persist()
    }
    return persist(!plan.items.some(runnable))
  }
  const job = running ?? plan.items.find(runnable)!
  const block = (reason: DailyBlock) => event(job, at, 'blocked', reason)
  if (job.phase === 'queued' && plan.started >= maxJobs) {
    for (const j of plan.items) if (j.phase === 'queued') event(j, at, 'blocked', 'budget')
  } else if (job.phase === 'queued' || job.phase === 'retry') {
    if (plan.mode !== 'repair' && !job.expected) block('permission')
    else {
      if (job.phase === 'queued') plan.started++
      job.attempts++
      event(job, at, 'working')
    }
  } else {
    const file = await inspectDailyFile(target.root, job.path)
    const finding = file?.findings.find(f => f.rule === job.rule)
    if (!file) failed(job, at)
    else if (job.expected === file.digest && !finding) {
      event(job, at, job.phase === 'checking' ? 'verified' : 'checking')
    } else if (file.digest !== job.digest) block('modified')
    else if (job.phase === 'checking') failed(job, at)
    else if (plan.mode !== 'repair' || !ctx.canRepair) block('permission')
    else if (!finding?.replacement) block('manual')
    else if (!job.expected) {
      // Verify the proposed transformation before touching the original.
      const remaining = await dailyChecks(job.path, finding.replacement)
      if (remaining.some(f => f.rule === job.rule)) failed(job, at)
      else job.expected = roomFingerprint(finding.replacement)
    } else if (job.expected !== roomFingerprint(finding.replacement)) block('modified')
    else {
      const replacement = finding.replacement
      const clean = await cleanDailyFile(target, file).catch(() => false)
      if (!clean) block('modified')
      else return exclusive(async () => {
        await guard()
        try {
          if (replaceDailyFile(target.root, file, replacement)) event(job, at, 'checking')
          else block('modified')
        } catch { failed(job, at) }
        await save(deps, ctx, now, !plan.items.some(runnable))
        return plan.items.some(runnable)
      })
    }
  }
  return persist(!plan.items.some(runnable))
}
