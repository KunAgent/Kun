import {
  applySource, beginSourceSwitch, handoffWorkspace, idleChat, isolateSource, openIsolatedChat,
  restoreSource, reviewedSummary, routeSnapshot, sourceRevision, sourceRoute, taskSummary
} from './composer-handoff'
import { coordination } from '../../agent/quota-coordination'
import { composerSubscriptionQuotaCache, readComposerSubscriptionQuota } from '../../hooks/composer-subscription-quota-cache'
import { exactProviderQuotaEntry, providerQuotaListCache, readProviderQuota } from '../../hooks/provider-quota-list-cache'
import type { ChatState } from '../../store/chat-store-types'
import type { QuotaTurn } from '../../store/quota-handoff-events'
import { formatSourceQuota } from './composer-source-quota-model'
import type { ComposerSource } from './composer-source-types'
import {
  accountLabel, choiceFor, eligible, orderedBackups, orderKey, readOrder, recordSwitch, recoveryTarget, resolveChoice,
  type QuotaChoice
} from './quota-handoff-order'

type Catalog = { sources: readonly ComposerSource[]; currentId: string; model: string; zh: boolean }
export type RecoveryNotice = {
  kind: 'checking' | 'paused' | 'confirm' | 'waiting' | 'failed' | 'sent' | 'unknown' | 'manual' | 'background'
  from: string
  to?: string
  model?: string
  summary?: string
  confirm?: (summary: string) => void
  resume?: () => void
  dismiss: () => void
}

type RecoveryOptions = {
  get: () => ChatState
  catalog: () => Catalog
  notify: (notice: RecoveryNotice | null) => void
  probe?: (source: ComposerSource, model: string) => Promise<number | Reading | undefined>
}

type Reading = { left: number; updatedAt?: number; resetsAt?: number; running?: number; version?: string }
const minute = 60_000

/** The bar can be hidden or displaying used %, and a cached result can predate
 * the failed turn. Force an exact, model-scoped read before spending anything. */
async function readAllowance(source: ComposerSource, model: string): Promise<Reading | undefined> {
  const target = source.quota
  if (!eligible(source, model)) return undefined
  try {
    const cache = target.kind === 'provider' ? providerQuotaListCache : composerSubscriptionQuotaCache
    const revision = cache.invalidationRevision()
    const entry = target.kind === 'provider'
      ? exactProviderQuotaEntry(await readProviderQuota(target.providerId, true, false), target.providerId, target.accountId)
      : target.kind === 'subscription'
        ? (await readComposerSubscriptionQuota(target.request, { force: true })).entry : null
    if (cache.invalidationRevision() !== revision || entry?.status !== 'available' || entry.stale ||
        (source.presetId && entry.presetId && source.presetId !== entry.presetId)) return undefined
    if (target.kind === 'subscription' && target.request.accountId &&
      (entry.providerId !== target.request.providerId || entry.accountId !== target.request.accountId)) return undefined
    const display = formatSourceQuota({ entry, stale: false, loading: false, refreshing: false, failed: false },
      target, model, 'en', 'left')
    if (display.percent === undefined || (entry.updatedAt && !display.updatedAt)) return undefined
    const updatedAt = display.updatedAt ? Date.parse(display.updatedAt) : undefined
    if (updatedAt && (updatedAt > Date.now() + 5000 || Date.now() - updatedAt > 2 * minute)) return undefined
    const resets = display.metrics.flatMap(m => m.percent === display.percent && m.resetsAt ? [Date.parse(m.resetsAt)] : [])
    return { left: display.percent, updatedAt, resetsAt: resets.length ? Math.max(...resets) : undefined }
  } catch { return undefined }
}

export async function probeAllowance(source: ComposerSource, model: string) {
  return (await readAllowance(source, model))?.left
}

function sameExecution(state: ChatState, execution: QuotaTurn['execution']) {
  const live = state.composerExecutionSettings
  return live?.sandboxMode === execution.sandboxMode && live?.approvalPolicy === execution.approvalPolicy &&
    live?.approvalReviewer === execution.approvalReviewer
}
const resumeText = (zh: boolean) => zh
  ? '上一轮因额度用完中断。请先核实已完成的工作，继续原任务，不要重复已经执行的操作。'
  : 'The previous turn ran out of quota. Check the work already done and continue the original task without repeating completed actions.'

/** One live composer owns at most one recovery. Each continuation can only
 * walk forward, and a recovery after a verified reset can happen once. */
export function createQuotaRecovery({ get, catalog, notify, probe }: RecoveryOptions) {
  let generation = 0
  let timer: ReturnType<typeof setTimeout> | undefined
  let lastTurn = ''
  let valid: (() => boolean) | undefined
  function cancel() {
    generation++
    if (timer !== undefined) clearTimeout(timer)
    timer = undefined
    valid = undefined
    notify(null)
  }
  function check() { if (valid && !valid()) cancel() }

  function start(turn: QuotaTurn) {
    const { threadId, turnId, continuation } = turn
    const failureId = `${threadId}:${turnId}`
    const { currentId, sources, model, zh } = catalog()
    const source = sources.find((entry) => entry.id === currentId)
    const thread = get().threads.find((item) => item.id === threadId)
    if (lastTurn === failureId || !source || !thread || thread.executionUnit || thread.archived ||
        (thread.agentSurface && thread.agentSurface !== 'code') || get().lastSettledTurnId !== failureId ||
        !eligible(source, model) || turn.model !== model || source.harnessId !== (turn.harnessId || thread.harnessId || 'kun')) return
    const origin = sourceRoute(source)
    if (!origin || (turn.providerId || 'default') !== origin.providerId || turn.accountId !== origin.accountId ||
      (origin.credentialMode && turn.credentialMode && origin.credentialMode !== turn.credentialMode)) return
    const owner = continuation?.owner ?? orderKey(source)
    const order = readOrder(owner)
    if (!order.enabled || (continuation && JSON.stringify(order) !== JSON.stringify(continuation.order))) return
    const choices = continuation?.remaining ?? orderedBackups(source, sources, order)
    const routeName = (s: ComposerSource) => `${s.harnessId === 'kun' ? 'Kun · ' : ''}${accountLabel(s, sources)}`
    const from = `${routeName(source)} · ${model}`
    const execution = { ...turn.execution }
    const originalRoute = routeSnapshot(get())
    const workspace = thread.workspace
    const current = choiceFor(source, model)
    const lookup = (entry: QuotaChoice) => resolveChoice(catalog().sources, entry)
    const samePolicy = () => sameExecution(get(), execution) && JSON.stringify(readOrder(owner)) === JSON.stringify(order)
    const stillHere = () => {
      const state = get(), latest = catalog(), live = lookup(current)
      const task = state.threads.find(t => t.id === threadId)
      return idleChat(state) && state.activeThreadId === threadId && !!task && !task.archived && task.workspace === workspace &&
        !state.composerGatewayBinding && (state.composerHarnessId || 'kun') === source.harnessId &&
        (state.composerProviderId || 'default') === origin.providerId && state.composerModel === model &&
        (!origin.credentialMode || !state.composerCredentialMode || state.composerCredentialMode === origin.credentialMode) &&
        state.lastSettledTurnId === failureId && latest.currentId === currentId && latest.model === model &&
        !!live && sourceRevision(live) === sourceRevision(source) && routeSnapshot(state) === originalRoute && samePolicy()
    }
    if (!stillHere()) return
    lastTurn = failureId
    cancel()
    const intent = beginSourceSwitch(get)
    const session = generation
    const owns = () => session === generation && intent.current()
    const active = () => owns() && stillHere()
    valid = active
    let noticeId = 0
    const show = (kind: RecoveryNotice['kind'], extra: Partial<RecoveryNotice> = {}) => {
      if (!owns()) return
      const id = ++noticeId
      const currentNotice = () => owns() && id === noticeId
      notify({ kind, from, ...extra, dismiss: () => { if (currentNotice()) cancel() },
        confirm: extra.confirm && ((text) => { if (currentNotice()) extra.confirm?.(text) }),
        resume: extra.resume && (() => { if (currentNotice()) extra.resume?.() }) })
    }
    const finish = (action: 'pause' | 'failed' | 'unknown', to?: string) => {
      if (!owns()) return
      valid = undefined
      recordSwitch({ from, action, to })
      show(action === 'pause' ? 'paused' : action, { to })
    }
    const fail = () => finish('failed')
    const originIds = { threadId, turnId }
    const versions = new Map<string, string>()
    const sample = async (candidate: ComposerSource, model: string, refresh = false): Promise<Reading | undefined> => {
      try {
        if (!probe) {
          const target = recoveryTarget(candidate, model)
          if (!target) return
          const health = await coordination.health(threadId, target, refresh ? 'refresh' : 'read')
          if (!health.version) return
          const previous = versions.get(candidate.id)
          if (previous && previous !== health.version) return
          versions.set(candidate.id, health.version)
          if (health.reserved || health.left === undefined || health.confidence === 'unknown') return
          return { left: health.left, version: health.version, running: health.running,
            updatedAt: health.observedAt, resetsAt: health.resetsAt }
        }
        const value = await probe(candidate, model)
        const reading = typeof value === 'number' ? { left: value } : value
        return reading && reading.left >= 0 && reading.left <= 100 ? reading : undefined
      } catch { return undefined } finally { check() }
    }
    async function submit(entry: QuotaChoice, remaining: QuotaChoice[], summary?: string, recovered = false, manual = false) {
      if (!active()) return check()
      const target = lookup(entry)
      if (!target) return advance(remaining)
      const route = sourceRoute(target)
      const cross = isolateSource(source, target)
      const matches = () => {
        const latest = lookup(entry)
        return !!latest && sourceRevision(latest) === sourceRevision(target)
      }
      const to = `${routeName(target)} · ${entry.model}`
      const previous = { ...get() }
      let destination = threadId
      show('checking', { to })
      if (cross) {
        if (!summary?.trim() || order.policy !== 'confirm' || !handoffWorkspace(previous)) return fail()
        const reading = await sample(target, entry.model, true)
        if (!active()) return check()
        // Consent and edited text belong to exactly one recipient. Walk only
        // the untried tail, producing a new review even for the same Agent.
        if (!reading?.left || !matches()) return advance(remaining)
      }
      let lease: string | undefined
      if (!probe) {
        const recipient = recoveryTarget(target, entry.model)
        if (!recipient) return fail()
        if (manual) {
          const live = await coordination.health(threadId, recipient, 'peek')
          if (!live.version || live.version !== versions.get(target.id) || live.reserved || !active() || !matches()) return fail()
        } else {
          const version = versions.get(target.id)
          if (!version) return fail()
          try { lease = await coordination.reserve(originIds, recipient, version) } catch {
            return recovered ? finish('pause') : advance(remaining)
          }
        }
      }
      let unknown = false
      let accepted = false
      try {
        if (!active()) return check()
        if (!matches()) return fail()
        await deliver(target)
      } finally {
        // If the response was lost the runtime may still be consuming the lease.
        if (lease && !accepted && !unknown) await coordination.release(lease).catch(() => undefined)
      }
      async function deliver(target: ComposerSource) {
      if (cross) {
        valid = () => owns() && samePolicy()
        const created = await openIsolatedChat(get, target, entry.model, intent, () => active() && matches())
        if (!created) return fail()
        destination = created.id
        if (!created.ready || !matches() || !samePolicy() || !owns()) {
          await restoreSource(get, previous, destination, owns)
          return fail()
        }
      }
      if (!owns() || !samePolicy()) return check()
      valid = () => owns() && samePolicy()
      if (cross) applySource(get(), target, entry.model)
      else if (!recovered) get().setComposerModel(entry.model, route.providerId)
      const selected = routeSnapshot(get())
      const unchanged = () => owns() && get().activeThreadId === destination && routeSnapshot(get()) === selected
      const guard = () => {
        const state = get()
        return unchanged() && samePolicy() && state.route === 'chat' && state.runtimeConnection === 'ready' &&
          !state.threadLoadingId && !state.queuedMessages.length && !state.composerGatewayBinding &&
          state.composerModel === entry.model && (state.composerProviderId || 'default') === route.providerId &&
          (state.composerHarnessId || 'kun') === entry.agent && matches() &&
          (!route.credentialMode || route.credentialMode === state.composerCredentialMode) &&
          (cross ? handoffWorkspace(state) === workspace : state.lastSettledTurnId === failureId)
      }
      try {
        accepted = idleChat(get()) && guard() && await get().sendMessage(cross ? reviewedSummary(summary!) : resumeText(zh), cross ? 'agent' : turn.mode, {
          ...route, ...execution, model: entry.model, agentSurface: 'code', orchestration: 'direct',
          expectedThreadId: destination, submissionGuard: guard, waitForRuntimeAdmission: true,
          onQuotaAdmissionUnknown: () => { unknown = true },
          quotaContinuation: { owner, order, remaining, lease, recovered: recovered || !!continuation?.recovered,
            summaryOnly: cross, expectedLatestTurnId: cross ? null : turnId }
        })
      } catch {
        // A rejected promise is not proof that the runtime did not start.
        unknown = true
        if (unchanged()) await get().recoverActiveTurn?.().catch(() => false)
      }
      if (!unchanged()) { if (owns()) cancel(); return }
      if (unknown) return finish('unknown', to)
      if (!accepted) {
        if (!recovered && (cross || get().lastSettledTurnId === failureId)) {
          await restoreSource(get, previous, destination, () => owns() && (get().activeThreadId === threadId && cross || unchanged()))
        }
        return fail()
      }
      valid = undefined
      recordSwitch({ from, to, action: recovered ? 'resume' : cross ? 'handoff' : 'switch' })
      show('sent', { to })
      }
    }
    const failedAt = Date.now()
    let waiting = false
    let sawEmpty = false
    let reset = 0
    let lastSample = -Infinity
    let positives = 0
    let misses = 0
    async function waitForReset() {
      if (!active()) return check()
      const reading = await sample(source!, model, !waiting)
      if (!active()) return check()
      const now = Date.now()
      // A forced read without provider timestamps is an independent sample.
      // Never count the same cached response twice, or a pre-failure sample.
      const observed = reading?.updatedAt ?? now
      if (!reading || observed < failedAt || observed <= lastSample || observed > now + 5000) {
        positives = 0
        misses++
      } else {
        misses = 0
        lastSample = observed
        if (!reading.left) {
          positives = 0
          sawEmpty = true
          reset = reading.resetsAt ?? 0
        } else if (observed >= reset) {
          // Ignore the immediate positive following an exhaustion. Without
          // a zero, require two subsequent successful independent probes.
          if (sawEmpty || (waiting && ++positives >= 2)) return submit(current, [], undefined, true)
        }
      }
      if (!waiting) {
        waiting = true
        recordSwitch({ from, action: 'wait' })
        show('waiting')
      }
      if (now - failedAt >= 30 * minute) {
        show('manual', { resume: () => { if (active()) void submit(current, [], undefined, true, true).catch(fail) } })
        return
      }
      const delay = Math.min(5 * minute, Math.max(minute * 2 ** Math.min(3, Math.max(0, misses - 1)), reset - now))
      timer = setTimeout(() => { void waitForReset().catch(fail) }, Math.min(delay, failedAt + 30 * minute - now))
    }
    async function advance(queue: QuotaChoice[]): Promise<void> {
      if (!active()) return check()
      const strategy = order.strategy ?? 'fixed'
      const samples = new Map<string, Reading>()
      if (strategy === 'same-agent') {
        queue = [...queue].sort((a, b) => Number(b.agent === current.agent) - Number(a.agent === current.agent))
      } else if (strategy !== 'fixed') {
        // Only optional load-based policies inspect the entire authorized tail.
        for (const entry of queue) {
          const candidate = lookup(entry)
          if (!candidate || (order.policy === 'notify' && isolateSource(source, candidate))) continue
          const reading = await sample(candidate, entry.model)
          if (!active()) return check()
          if (reading?.left) samples.set(entry.id, reading)
        }
        const priority = (r: Reading) => strategy === 'remaining' ? -r.left
          : strategy === 'reset' ? r.resetsAt ?? Infinity : r.running ?? Infinity
        queue = queue.filter(item => samples.has(item.id)).sort((a, b) => priority(samples.get(a.id)!) - priority(samples.get(b.id)!))
      }
      for (const [i, entry] of queue.entries()) {
        const candidate = lookup(entry)
        if (!candidate) continue
        const cross = isolateSource(source, candidate)
        if (cross && order.policy === 'notify') continue
        const reading = samples.get(entry.id) ?? await sample(candidate, entry.model)
        if (!active()) return check()
        const latest = lookup(entry)
        if (!reading?.left || !latest || sourceRevision(latest) !== sourceRevision(candidate)) continue
        const tail = queue.slice(i + 1)
        if (!cross) return submit(entry, tail)
        if (!handoffWorkspace(get())) return finish('pause')
        show('confirm', { to: routeName(candidate), model: entry.model, summary: taskSummary(get(), zh), confirm: (text) => {
          if (!text.trim() || !active()) return
          const live = lookup(entry)
          if (!live || sourceRevision(live) !== sourceRevision(candidate)) {
            show('checking')
            void advance(tail).catch(fail)
          } else void submit(entry, tail, text).catch(fail)
        } })
        return
      }
      if (continuation?.recovered) return finish('pause')
      if (order.fallback === 'background') {
        const target = recoveryTarget(source!, model)
        if (!target) return fail()
        const health = await coordination.health(threadId, target, 'refresh')
        if (!active()) return check()
        if (!health.version || health.reason === 'auth') return fail()
        await coordination.watch(originIds, target, health.version)
        if (!owns()) return
        valid = undefined
        recordSwitch({ from, action: 'wait' })
        return show('background')
      }
      if (order.fallback !== 'wait') return finish('pause')
      await waitForReset()
    }
    show('checking')
    void advance(choices).catch(fail)
  }
  return { start, cancel, check }
}
