import { quotaStrategies, QuotaTargetSchema } from '../../../../../kun/src/contracts/quota-coordination'
import { isOpenCodeGoQuota } from '../../../../../kun/src/contracts/provider-quota-model'
import { managedAccountForRoute } from '../../../../../kun/src/contracts/harness-accounts'
import type { QuotaChoice, QuotaOrder } from '../../store/quota-handoff-events'
import { sourceQuotaTarget } from './composer-source-quota-target'
import type { ComposerSource } from './composer-source-types'

export type { QuotaChoice, QuotaOrder }
export type AgentChoice = QuotaOrder['agents'][number]
export const agentId = (item: AgentChoice) => item === 'kun' ? item : item.agent
export const choiceKey = (item: AgentChoice) => item === 'kun' ? item : JSON.stringify([item.agent, item.id])
export function accountLabel(source: ComposerSource, sources: readonly ComposerSource[]) {
  const { agentLabel, label, harnessId, quota } = source
  const name = harnessId === 'kun' || !label || label === agentLabel ? label || agentLabel : `${agentLabel} · ${label}`
  if (!sources.some((s) => s.id !== source.id && s.harnessId === harnessId && s.label === label)) return name
  const profile = quota.kind === 'subscription' ? quota.request.providerId || 'default' : source.groupId
  return `${name} (${profile})`
}
export const unboundGo = (source: ComposerSource) => isOpenCodeGoQuota({
  presetId: source.presetId, providerId: source.quota.kind === 'provider' ? source.quota.providerId : ''
})
export const choiceFor = (source: ComposerSource, model = source.models[0]): QuotaChoice => ({
  id: source.id, agent: source.harnessId, model, preset: source.presetId ?? ''
})
export const orderKey = (current: ComposerSource) => `kun.quotaOrder.v2:${JSON.stringify([current.harnessId, current.id, current.presetId])}`
export const emptyOrder = (): QuotaOrder => ({ enabled: false, plans: [], agents: [], policy: 'confirm', fallback: 'pause' })

function isChoice(item: unknown): item is QuotaChoice {
  if (!item || typeof item !== 'object') return false
  const value = item as QuotaChoice
  return typeof value.preset === 'string' && [value.id, value.agent, value.model].every((field) =>
    typeof field === 'string' && field.length > 0 && field.length <= 2048)
}

export function readOrder(key: string): QuotaOrder {
  try {
    const data = JSON.parse(window.localStorage.getItem(key) ?? 'null') as QuotaOrder | null
    if (data && typeof data.enabled === 'boolean' && ['confirm', 'notify'].includes(data.policy) &&
        ['wait', 'pause', 'background'].includes(data.fallback) && (data.strategy === undefined || quotaStrategies.includes(data.strategy)) &&
        Array.isArray(data.agents) && Array.isArray(data.plans) &&
        data.plans.every((entry) => isChoice(entry) && entry.agent === 'kun') &&
        data.agents.every((entry) => entry === 'kun' || (isChoice(entry) && entry.agent !== 'kun')) &&
        new Set(data.agents.map(choiceKey)).size === data.agents.length &&
        new Set(data.plans.map((entry) => entry.id)).size === data.plans.length) return data
  } catch { /* Unsupported or corrupt preferences cannot grant permission. */ }
  return emptyOrder()
}

export function writeOrder(key: string, order: QuotaOrder): boolean {
  try {
    window.localStorage.setItem(key, JSON.stringify(order))
    window.dispatchEvent(new Event('kun:quota-order'))
    return true
  } catch { return false }
}

/** Fail closed for pools, metered API profiles, unverified gateways, and missing models. */
export function eligible(source: ComposerSource, model: string): boolean {
  if (!model || source.disabledReason || unboundGo(source) || source.billing !== 'subscription' || !source.models.includes(model)) return false
  const target = sourceQuotaTarget(source, model)
  if (source.harnessId === 'kun') return target.kind === 'provider' && target.providerId === source.groupId
  if (source.harnessId === 'antigravity' || target.kind !== 'subscription') return false
  const { harnessId, credentialMode, providerId, accountId, gatewayBinding } = target.request
  if (harnessId !== source.harnessId || gatewayBinding) return false
  // Older SDK catalogs may only identify the editable slot, not its owner.
  if (providerId && providerId !== 'default' && managedAccountForRoute(harnessId, credentialMode) && !accountId) return false
  return credentialMode === 'native-login' || (harnessId === 'cursor' && credentialMode === 'provider')
}

export function recoveryTarget(source: ComposerSource, model: string) {
  if (!eligible(source, model)) return
  const quota = source.quota
  const route = quota.kind === 'subscription' ? quota.request : quota.kind === 'provider' ? quota : undefined
  if (!route) return
  const result = QuotaTargetSchema.safeParse({ harnessId: source.harnessId, model,
    providerId: route.providerId || 'default', accountId: route.accountId || undefined,
    credentialMode: quota.kind === 'subscription' ? quota.request.credentialMode : 'provider', preset: source.presetId })
  return result.success ? result.data : undefined
}

export function resolveChoice(sources: readonly ComposerSource[], entry: QuotaChoice): ComposerSource | undefined {
  return sources.find((source) => source.id === entry.id && entry.agent === source.harnessId &&
    entry.preset === (source.presetId ?? '') && eligible(source, entry.model))
}

/** A native Codex login cannot prove independence from a ChatGPT subscription.
 * Never infer that two distinct, explicitly addressed Kun accounts are the same. */
export function sharesAllowance(a: ComposerSource, b: ComposerSource): boolean {
  if (a.id === b.id) return true
  const first = a.quota, second = b.quota
  if (first.kind === 'provider' && second.kind === 'provider') {
    return first.providerId === second.providerId && first.accountId === second.accountId ||
      Boolean(first.accountId && first.accountId === second.accountId && a.presetId && a.presetId === b.presetId)
  }
  if (first.kind === 'subscription' && second.kind === 'subscription') {
    return first.request.harnessId === second.request.harnessId && (
      (first.request.providerId || 'default') === (second.request.providerId || 'default') ||
      Boolean(first.request.accountId && first.request.accountId === second.request.accountId))
  }
  const native = first.kind === 'subscription' ? first.request : second.kind === 'subscription' ? second.request : null
  const provider = first.kind === 'provider' ? first : second.kind === 'provider' ? second : null
  if (!native || !provider) return false
  const preset = (first.kind === 'provider' ? a.presetId : b.presetId) ?? provider.providerId
  return (native.providerId !== 'default' && native.providerId === provider.providerId) ||
    (native.harnessId === 'codex' && preset === 'codex') ||
    (native.harnessId === 'claude-code' && preset === 'claude-subscription')
}

/** The same ordered list drives the preview and execution. Missing entries
 * stay visible in settings but may never silently resolve to another route. */
export function orderedBackups(current: ComposerSource, sources: readonly ComposerSource[], order: QuotaOrder): QuotaChoice[] {
  if (!order.enabled) return []
  const seen = [current]
  const sequence = current.harnessId === 'kun' ? ['kun' as const, ...order.agents] : order.agents
  return sequence.flatMap((agent) => {
    // Only Kun can safely keep a live session while changing identities.
    if (order.policy === 'notify' && !(current.harnessId === 'kun' && agent === 'kun')) return []
    return (agent === 'kun' ? order.plans : [agent]).filter((entry) => {
      const source = resolveChoice(sources, entry)
      if (!source || seen.some((selected) => sharesAllowance(selected, source))) return false
      seen.push(source)
      return true
    })
  })
}

export type SwitchRecord = {
  at: number
  from: string
  to?: string
  action: 'switch' | 'handoff' | 'wait' | 'pause' | 'resume' | 'failed' | 'unknown'
}
const historyKey = 'kun.quotaHistory.v1'
export function readSwitchHistory(): SwitchRecord[] {
  try {
    const rows = JSON.parse(window.localStorage.getItem(historyKey) ?? '[]')
    return Array.isArray(rows) ? rows.filter((row) => row && Number.isFinite(row.at) && typeof row.from === 'string' &&
      (!row.to || typeof row.to === 'string') && ['switch', 'handoff', 'wait', 'pause', 'resume', 'failed', 'unknown'].includes(row.action)).slice(0, 40) : []
  } catch { return [] }
}
export function recordSwitch(record: Omit<SwitchRecord, 'at'>): void {
  try {
    window.localStorage.setItem(historyKey, JSON.stringify([{ at: Date.now(), ...record }, ...readSwitchHistory()].slice(0, 40)))
  } catch { /* Local history is optional. Never store task text or errors here. */ }
}
