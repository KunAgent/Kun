import { randomUUID } from 'node:crypto'
import { quotaMetricsForModel } from '../contracts/provider-quota-model.js'
import type { ProviderQuotaEntry } from '../contracts/provider-quota.js'
import type { AccountHealth, QuotaTarget } from '../contracts/quota-coordination.js'
import type { Turn } from '../contracts/turns.js'
import type { ProviderQuotaService } from './provider-quota-service-core.js'

export type ResolveAllowance = (target: QuotaTarget, workspace: string) => ReturnType<ProviderQuotaService['recoverySource']>
export const minute = 60_000
const empty = (): AccountHealth => ({ running: 0, reserved: false, confidence: 'unknown', reason: 'unverified' })
type Route = Pick<Turn, 'harnessId' | 'providerId' | 'accountId' | 'model' | 'credentialMode'>
// Load and reservations span models. Exhaustion and reset windows do not.
export const slot = (route: Route) => JSON.stringify(route.accountId ? ['account', route.accountId] :
  [route.harnessId ?? 'kun', route.providerId || 'default'])
export const sameTarget = (route: Route, target: QuotaTarget) => (route.harnessId ?? 'kun') === target.harnessId &&
  (route.providerId || 'default') === target.providerId && route.accountId === target.accountId && route.model === target.model &&
  (target.harnessId === 'kun' || route.credentialMode === target.credentialMode)

function allowance(entry: ProviderQuotaEntry, model: string, now: number) {
  const observedAt = Date.parse(entry.updatedAt ?? '')
  if (entry.stale || entry.status !== 'available' || !Number.isFinite(observedAt) || observedAt > now + 5000 ||
    now - observedAt > 2 * minute) return
  const windows = quotaMetricsForModel(entry, model).flatMap(metric => {
    const resetsAt = metric.resetsAt ? Date.parse(metric.resetsAt) : undefined
    if (resetsAt !== undefined && (!Number.isFinite(resetsAt) || resetsAt <= now)) return []
    const used = metric.usedPercent ?? (metric.limit && metric.limit > 0 && metric.used !== undefined
      ? 100 * metric.used / metric.limit : undefined)
    const left = used !== undefined ? 100 - used : metric.remaining !== undefined
      ? metric.unit === 'percent' ? metric.remaining : metric.limit && metric.limit > 0 ? 100 * metric.remaining / metric.limit : undefined
      : undefined
    return left !== undefined && left >= 0 && left <= 100 ? [{ left, resetsAt }] : []
  })
  if (!windows.length) return
  const left = Math.min(...windows.map(m => m.left))
  const resetsAt = Math.max(...windows.map(m => m.left === left ? m.resetsAt ?? 0 : 0)) || undefined
  return { left, observedAt, resetsAt }
}

type Sample = { health: AccountHealth; failures: number }
type Scope = { version: string; samples: Map<string, Sample> }
type Lease = { id: string; source: string; target: QuotaTarget; version: string; expires: number }

/** Runtime-local. Credential fingerprints never leave the resolver/health cache. */
export class AccountHealthService {
  private readonly scopes = new Map<string, Scope>()
  private readonly active = new Map<string, { key: string; recovered: boolean }>()
  private readonly leases = new Map<string, Lease>()
  private readonly pending = new Map<string, Promise<AccountHealth>>()
  private readonly bindings = new Map<string, Scope>()
  constructor(private resolve: ResolveAllowance, private now = Date.now) {}

  private load(key: string) {
    const lease = this.leases.get(key)
    if (lease && lease.expires <= this.now()) this.leases.delete(key)
    const active = [...this.active.values()].filter(item => item.key === key)
    return { running: active.length, reserved: this.leases.has(key) || active.some(item => item.recovered) }
  }

  track(turn: Turn, recovered = false) {
    if (!turn.gatewayBinding) this.active.set(turn.id, { key: slot(turn), recovered })
  }
  finish(turnId: string) { this.active.delete(turnId) }
  release(id: string) {
    for (const [key, lease] of this.leases) if (lease.id === id) this.leases.delete(key)
  }
  private bind(target: QuotaTarget, identity: string) {
    const key = slot(target)
    let scope = this.scopes.get(identity)
    if (!scope) {
      scope = { version: randomUUID(), samples: new Map() }
      this.scopes.set(identity, scope)
      if (this.scopes.size > 512) this.scopes.delete(this.scopes.keys().next().value!)
    }
    if (this.bindings.get(key) !== scope) {
      this.bindings.set(key, scope)
      this.leases.delete(key)
      if (this.bindings.size > 512) this.bindings.delete(this.bindings.keys().next().value!)
    }
    return scope
  }

  matches(target: QuotaTarget, identity: string, version: string) {
    const scope = this.scopes.get(identity)
    return scope?.version === version && this.bindings.get(slot(target)) === scope
  }
  async inspect(target: QuotaTarget, workspace: string, mode: 'peek' | 'read' | 'refresh', expected?: string, expectedIdentity?: string): Promise<AccountHealth> {
    const key = slot(target)
    const source = await this.resolve(target, workspace).catch(() => undefined)
    if (!source || expectedIdentity && source.identity !== expectedIdentity) return { ...empty(), ...this.load(key) }
    const scope = this.bind(target, source.identity)
    const version = scope.version
    if (expected && expected !== version) return empty()
    const previous = scope.samples.get(target.model)
    const old = previous?.health
    const now = this.now()
    if (mode === 'peek' || mode === 'read' && ((old?.cooldownUntil ?? 0) > now ||
      old?.observedAt && now - old.observedAt < minute && (!old.resetsAt || old.resetsAt > now))) {
      const fresh = old?.observedAt && now - old.observedAt < minute && (!old.resetsAt || old.resetsAt > now)
      return { ...old, version, ...this.load(key), confidence: fresh ? 'cached' : 'unknown', left: fresh ? old?.left : undefined }
    }
    const id = JSON.stringify([version, target.model, mode])
    let probe = this.pending.get(id)
    if (!probe) {
      probe = (async (): Promise<AccountHealth> => {
        let result = await source.read(mode === 'refresh' || !!previous).catch(() => undefined)
        if (result?.cached && result.entry.status === 'available' && !allowance(result.entry, target.model, this.now())) {
          result = await source.read(true).catch(() => undefined)
        }
        const current = await this.resolve(target, workspace).catch(() => undefined)
        if (current?.identity !== source.identity || this.bindings.get(key) !== scope) return empty()
        const entry = result?.entry
        const at = this.now()
        const reading = entry && allowance(entry, target.model, at)
        const reason = !reading ? entry?.status === 'missing_credentials' ? 'auth' : entry?.status === 'error' ? 'network' : 'unverified'
          : reading.left === 0 ? 'quota' : undefined
        const failures = reason ? (previous?.failures ?? 0) + 1 : 0
        const cooldownUntil = reason ? reading?.resetsAt ?? at + Math.min(15 * minute, minute * 2 ** Math.min(4, failures - 1)) : undefined
        const health: AccountHealth = { version, ...this.load(key), ...reading, reason, cooldownUntil,
          lastSuccess: reading?.observedAt ?? old?.lastSuccess, confidence: !reading ? 'unknown' : result?.cached ? 'cached' : 'live' }
        if (scope.samples.get(target.model) === previous || (reading?.observedAt ?? 0) > (scope.samples.get(target.model)?.health.observedAt ?? 0)) {
          scope.samples.set(target.model, { health, failures })
          if (scope.samples.size > 128) scope.samples.delete(scope.samples.keys().next().value!)
        }
        return scope.samples.get(target.model)?.health ?? empty()
      })().finally(() => this.pending.delete(id))
      this.pending.set(id, probe)
    }
    const result = await probe
    return { ...result, ...this.load(key) }
  }

  // Final compare-and-set is synchronous, after all asynchronous identity checks.
  reserve(source: string, target: QuotaTarget, version: string) {
    const key = slot(target), scope = this.bindings.get(key), load = this.load(key)
    const sample = scope?.samples.get(target.model)?.health
    if (!scope || scope.version !== version || !sample?.left || !sample.observedAt ||
      this.now() - sample.observedAt > minute || (sample.resetsAt ?? Infinity) <= this.now() || load.reserved) return
    for (const lease of this.leases.values()) if (lease.source === source && lease.expires > this.now()) return
    const id = randomUUID()
    this.leases.set(key, { id, source, target, version, expires: this.now() + 90_000 })
    return id
  }

  lease(id: string) {
    return [...this.leases.values()].find(item => item.id === id && item.expires > this.now())
  }
  consume(id: string, turn: Turn) {
    const key = slot(turn), lease = this.leases.get(key), scope = this.bindings.get(key)
    const sample = scope?.samples.get(lease?.target.model ?? '')?.health
    if (!sample?.observedAt || this.now() - sample.observedAt >= minute || (sample.resetsAt ?? Infinity) <= this.now() ||
      !lease || lease.id !== id || lease.expires <= this.now() || scope?.version !== lease.version ||
      !sameTarget(turn, lease.target) || turn.gatewayBinding || !scope.samples.get(lease.target.model)?.health.left) return false
    this.leases.delete(key)
    this.track(turn, true)
    return true
  }
}
