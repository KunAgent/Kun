import { isOpenCodeGoQuota, unsupportedGoQuota } from '../contracts/provider-quota-model.js'
import { validClaudeToken } from './provider-subscription-quota-metrics.js'
import { parseStoredGrokOAuthCredentials } from './grok-oauth-credential-refresher.js'
import { scopedQuotaFetch, providerQuotaIdentity } from './provider-quota-security.js'
import { createHash, randomUUID } from 'node:crypto'
import {
  ProviderQuotaListResponseSchema,
  type ProviderLocalCostSummary,
  type ProviderQuotaEntry,
  type ProviderQuotaListResponse
} from '../contracts/provider-quota.js'
import {
  ProviderQuotaMissingCredentialError,
  type ProviderQuotaFetch,
  type ProviderQuotaProbeProfile,
  type SubscriptionQuotaProbeKind,
  type SubscriptionQuotaRuntime
} from './provider-subscription-quota.js'
import { isSubscriptionQuotaProbe, proxyAwareFetch, runProbe } from './provider-quota-service-probe.js'
import { exactHostname, quotaErrorMessage } from './provider-quota-service-metrics.js'
import type { QuotaTarget } from '../contracts/quota-coordination.js'
import { selectSubscriptionProfile, queryComposerSubscriptionQuota, type NativeSubscriptionProfileResolver } from './composer-subscription-quota.js'
import type { ComposerSubscriptionQuotaQuery, ComposerSubscriptionQuotaResponse } from '../contracts/composer-subscription-quota.js'
import type { SpawnCaptured } from '../harness/harness-detector.js'
import { readAntigravityCliQuota, type AntigravityQuotaLaunch } from './antigravity-cli-quota.js'
import { ANTIGRAVITY_QUOTA_GUIDANCE, isAntigravitySubscriptionProfile } from './antigravity-native-quota-profile.js'

export const QUOTA_TIMEOUT_MS = 12_000

export const MAX_RESPONSE_BYTES = 256 * 1024

export const QUOTA_CONCURRENCY = 4

/** Per-provider cache retention; the route refresh and the GUI share it. */
export const QUOTA_CACHE_TTL_MS = 5 * 60_000
export const QUOTA_STALE_TTL_MS = 15 * 60_000
const QUOTA_FAILURE_CACHE_TTL_MS = 30_000

type QuotaSnapshot = { entry: ProviderQuotaEntry; fetchedAt: number }
type CachedQuota = QuotaSnapshot & { lastAvailable?: QuotaSnapshot; boundObservation?: boolean }

function liveQuotaMetrics(entry: ProviderQuotaEntry, now: number) {
  return entry.metrics.filter((metric) => !metric.resetsAt || Date.parse(metric.resetsAt) > now)
}

export type ProviderQuotaListOptions = {
  /** Exact connection ID for a targeted read; never aggregates local costs. */
  providerId?: string
  /** Restrict probing to these provider ids (matched case-insensitively). */
  providerIds?: readonly string[]
  /** Read only current, identity-matched observations, without probes or cost aggregation. */
  cachedOnly?: boolean
  /** Aggregate local cost summaries; pass false for routing refreshes. */
  includeLocalCosts?: boolean
  /** Bypass the per-provider cache (manual refresh). */
  forceRefresh?: boolean
}

export type ProviderQuotaProbeKind =
  | 'deepseek'
  | 'openrouter'
  | 'moonshot-cn'
  | 'moonshot-global'
  | 'zai'
  | 'bigmodel'
  | 'minimax-global'
  | 'minimax-cn'
  | 'kimi-code'
  | 'openai'
  | 'siliconflow-cn'
  | 'siliconflow-global'
  | 'stepfun-cn'
  | 'stepfun-global'
  | 'stepthesis'
  | 'aihubmix'
  | 'new-api'
  | 'custom-balance'
  | SubscriptionQuotaProbeKind

export type ProviderQuotaProbe = {
  kind: ProviderQuotaProbeKind
  source: string
  dashboardUrl?: string
}

export type ProviderQuotaSourceSnapshot = {
  profiles: ProviderQuotaProbeProfile[]
  defaultProviderId?: string
  nativeAntigravityProfile?: ProviderQuotaProbeProfile
  /** null means the runtime explicitly uses ambient Claude login. */
  legacyClaudeDefault?: { id: string } | null
  /** Retained for legacy callers only; Provider profiles never inherit it. */
  proxyUrl?: string
}

export type ProviderLocalCostLoader = (
  profiles: readonly ProviderQuotaProbeProfile[]
) => Promise<Readonly<Record<string, ProviderLocalCostSummary | undefined>>>

export type ProbeContext = {
  fetcher: ProviderQuotaFetch
  proxyUrl: string
  apiKey: string
}

export type JsonRecord = Record<string, unknown>

export class ProviderQuotaRequestError extends Error {
  constructor(message: string, readonly status?: number, readonly transient =
    status === 408 || status === 429 || (status !== undefined && status >= 500)) {
    super(message)
    this.name = 'ProviderQuotaRequestError'
  }
}

function hasBoundQuotaCredential(profile: ProviderQuotaProbeProfile, kind: ProviderQuotaProbeKind): boolean {
  // Ambient/native resolvers can observe a different login without changing the profile.
  if (profile.kind === 'antigravity-cli' || !profile.apiKey.trim()) return false
  if (kind === 'claude-subscription') return validClaudeToken(profile.apiKey)
  return kind !== 'gemini-cli-subscription' && kind !== 'opencode-go-local'
}

export class ProviderQuotaService {
  private readonly fetcher: ProviderQuotaFetch
  private readonly nowIso: () => string
  private readonly now: () => number
  private readonly subscriptionRuntime: Partial<SubscriptionQuotaRuntime>
  private readonly cache = new Map<string, CachedQuota>()
  private readonly inflight = new Map<string, Promise<ProviderQuotaEntry>>()
  private readonly identities = new Map<string, string>()
  private activeProbes = 0
  private readonly waitingProbes: Array<() => void> = []
  private readonly antigravityInflight = new Map<string, Promise<Awaited<ReturnType<typeof readAntigravityCliQuota>>>>()
  private readonly subscriptionScopes = new Map<string, string>()

  constructor(private readonly options: {
    loadSource: (harnessAccountId?: string, legacyClaudeDefault?: boolean) => Promise<ProviderQuotaSourceSnapshot>
    legacyClaudeAccountId?: () => string | undefined
    fetcher?: ProviderQuotaFetch
    nowIso?: () => string
    now?: () => number
    subscriptionRuntime?: Partial<SubscriptionQuotaRuntime>
    antigravitySpawn?: SpawnCaptured
    loadLocalCosts?: ProviderLocalCostLoader
  }) {
    this.fetcher = options.fetcher ?? proxyAwareFetch
    this.nowIso = options.nowIso ?? (() => new Date().toISOString())
    this.now = options.now ?? Date.now
    this.subscriptionRuntime = options.subscriptionRuntime ?? {}
  }

  async list(listOptions: ProviderQuotaListOptions = {}): Promise<ProviderQuotaListResponse> {
    const refreshedAt = this.nowIso()
    const source = await this.options.loadSource()
    const wanted = listOptions.providerIds
      ? new Set(listOptions.providerIds.map((id) => id.trim().toLowerCase()))
      : undefined
    const target = listOptions.providerId
    const selected = target === undefined ? undefined : source.profiles.find((profile) => profile.id === target)
    const profiles = target !== undefined ? (selected ? [selected] : [])
      : wanted ? source.profiles.filter((profile) => wanted.has(profile.id.trim().toLowerCase())) : source.profiles
    if (listOptions.cachedOnly) {
      // Don't expose an ambient login to other surfaces before it can be rechecked.
      const entries = profiles.flatMap((profile) => this.cachedEntry(profile, providerQuotaIdentity(profile), true) ?? [])
      return ProviderQuotaListResponseSchema.parse({ entries, refreshedAt })
    }
    const localCostsPromise: Promise<Readonly<Record<
      string,
      ProviderLocalCostSummary | undefined
    >>> = target === undefined && listOptions.includeLocalCosts !== false && this.options.loadLocalCosts
      ? this.options.loadLocalCosts(profiles).catch(() => ({}))
      : Promise.resolve({})
    const [probedEntries, localCosts] = await Promise.all([
      Promise.all(profiles.map((profile) => this.cachedRefreshProfile(
        profile, listOptions.forceRefresh === true, target !== undefined
      ))),
      localCostsPromise
    ])
    const entries = probedEntries.map((entry) => {
      const localCost = Object.hasOwn(localCosts, entry.providerId)
        ? localCosts[entry.providerId]
        : undefined
      return localCost ? { ...entry, localCost } : entry
    })
    return ProviderQuotaListResponseSchema.parse({ entries, refreshedAt })
  }

  async subscription(query: ComposerSubscriptionQuotaQuery, native: NativeSubscriptionProfileResolver): Promise<ComposerSubscriptionQuotaResponse> {
    return queryComposerSubscriptionQuota(query, {
      ...this.selection(query, native),
      refresh: (profile) => this.cachedRefreshProfile(profile, query.forceRefresh === true),
      nowIso: this.nowIso,
      publicScopeKey: (identity) => {
        let scope = this.subscriptionScopes.get(identity)
        if (!scope) {
          scope = randomUUID()
          this.subscriptionScopes.set(identity, scope)
          while (this.subscriptionScopes.size > 64) this.subscriptionScopes.delete(this.subscriptionScopes.keys().next().value!)
        }
        return scope
      }
    })
  }

  private selection(query: ComposerSubscriptionQuotaQuery, native: NativeSubscriptionProfileResolver) {
    const loadHarnessAccount = (query.harnessId === 'claude-code' || query.harnessId === 'cursor') &&
      query.credentialMode !== 'kun-gateway'
    return {
      loadSource: async () => {
        const id = query.providerId?.trim()
        const resolveLegacy = query.harnessId === 'claude-code' &&
          (query.credentialMode === undefined || query.credentialMode === 'native-login') && (!id || id === 'default')
        const legacyId = resolveLegacy ? this.options.legacyClaudeAccountId?.() : undefined
        const source = legacyId
          ? await this.options.loadSource(legacyId, true)
          : await this.options.loadSource(loadHarnessAccount ? id : undefined)
        return resolveLegacy && this.options.legacyClaudeAccountId
          ? { ...source, legacyClaudeDefault: legacyId ? { id: legacyId } : null }
          : source
      }, native
    }
  }

  /** Resolve a credential-bound renewable plan. No quota request for a cache lookup or admission check. */
  async recoverySource(target: QuotaTarget, native: NativeSubscriptionProfileResolver) {
    const deps = this.selection(target, native)
    const kun = target.harnessId === 'kun'
    if (kun && target.credentialMode !== 'provider') return
    if (!kun && target.credentialMode !== (target.harnessId === 'cursor' ? 'provider' : 'native-login')) return
    if (!kun && target.providerId !== 'default' && !target.accountId) return
    const selected = kun ? undefined : await selectSubscriptionProfile(target, deps)
    const profile = kun ? (await deps.loadSource()).profiles.find(p => p.id === target.providerId)
      : selected?.supported ? selected.profile : undefined
    if (!profile || profile.configured === false || target.preset && target.preset !== (profile.presetId || profile.id) ||
      ((kun || target.accountId) && profile.accountId !== target.accountId)) return
    const probe = classifyProviderQuotaProbe(profile)
    if (!probe || !hasBoundQuotaCredential(profile, probe.kind)) return
    if (kun && (profile.presetMode === 'api' || !(profile.presetMode === 'token-plan' ||
      isSubscriptionQuotaProbe(probe.kind) || probe.kind === 'kimi-code'))) return
    const identity = providerQuotaIdentity(profile)
    return { identity, read: async (force: boolean) => {
      const cached = !force && this.cachedEntry(profile, identity, true)
      const entry = cached || await this.cachedRefreshProfile(profile, true, true)
      const bound = this.cache.get(identity)?.boundObservation === true
      if (entry.status === 'available' && !bound) return undefined
      return { entry, cached: !!cached }
    } }
  }

  /**
   * Shares probes by credential identity across full, targeted and subscription reads.
   */
  private cachedRefreshProfile(
    profile: ProviderQuotaProbeProfile,
    forceRefresh: boolean,
    requireBoundObservation = false
  ): Promise<ProviderQuotaEntry> {
    const key = providerQuotaIdentity(profile)
    const previousKey = this.identities.get(profile.id)
    if (previousKey && previousKey !== key) {
      this.cache.delete(previousKey)
      this.inflight.delete(previousKey)
    }
    this.identities.set(profile.id, key)
    const pending = this.inflight.get(key)
    if (pending) return pending
    const hit = !forceRefresh && this.cachedEntry(profile, key, requireBoundObservation)
    if (hit) return Promise.resolve(hit)
    const cached = this.cache.get(key)
    const request: Promise<ProviderQuotaEntry> = this.withProbeSlot(() => this.refreshProfile(profile, profile.proxyUrl ?? ''))
      .then(({ transientError, boundObservation, ...entry }): ProviderQuotaEntry => {
        if (this.inflight.get(key) !== request) return {
          providerId: profile.id, providerName: profile.name, status: 'error', metrics: [],
          message: 'The provider quota identity changed during refresh.'
        }
        const fetchedAt = this.now()
        const previous = cached?.lastAvailable
        const lastAvailable = transientError && previous && fetchedAt - previous.fetchedAt < QUOTA_STALE_TTL_MS
          ? previous : undefined
        const observed = entry.status === 'available' && boundObservation && entry.metrics.length > 0
          ? { entry, fetchedAt } : undefined
        const snapshot = { entry, fetchedAt, boundObservation, lastAvailable: observed ?? lastAvailable }
        this.cache.set(key, snapshot)
        while (this.cache.size > 1_024) {
          const oldest = this.cache.keys().next().value!
          const id = this.cache.get(oldest)!.entry.providerId
          this.cache.delete(oldest)
          if (this.identities.get(id) === oldest && !this.inflight.has(oldest)) this.identities.delete(id)
        }
        return this.visibleQuota(snapshot, fetchedAt)
      })
      .finally(() => {
        if (this.inflight.get(key) === request) this.inflight.delete(key)
        if (this.identities.get(profile.id) === key && !this.inflight.has(key) && !this.cache.has(key)) this.identities.delete(profile.id)
      })
    this.inflight.set(key, request)
    return request
  }

  private cachedEntry(profile: ProviderQuotaProbeProfile, key: string, requireBoundObservation: boolean): ProviderQuotaEntry | undefined {
    const cached = this.cache.get(key)
    if (!cached || this.inflight.has(key)) return undefined
    const now = this.now()
    const ttl = cached.entry.status === 'error' || (profile.kind === 'antigravity-cli' && cached.entry.status !== 'available')
      ? QUOTA_FAILURE_CACHE_TTL_MS : QUOTA_CACHE_TTL_MS
    if (now - cached.fetchedAt >= ttl) return undefined
    if (cached.entry.status === 'available') {
      // Targeted reads must recheck ambient logins that are not in the key.
      if (requireBoundObservation && !cached.boundObservation) return undefined
      if (cached.entry.metrics.some(({ resetsAt }) => {
        const reset = Date.parse(resetsAt ?? '')
        return reset > cached.fetchedAt && reset <= now
      })) return undefined
    }
    return this.visibleQuota(cached, now)
  }

  private visibleQuota(snapshot: CachedQuota, now: number): ProviderQuotaEntry {
    const { entry, lastAvailable } = snapshot
    if (entry.status === 'available') return entry
    const previous = lastAvailable?.entry
    if (!lastAvailable || !previous?.updatedAt || now - lastAvailable.fetchedAt >= QUOTA_STALE_TTL_MS) return entry
    const metrics = liveQuotaMetrics(previous, now)
    return metrics.length ? { ...entry, stale: true, metrics, updatedAt: previous.updatedAt } : entry
  }

  private async withProbeSlot<T>(probe: () => Promise<T>): Promise<T> {
    if (this.activeProbes >= QUOTA_CONCURRENCY) {
      await new Promise<void>((resolve) => this.waitingProbes.push(resolve))
    } else this.activeProbes++
    try {
      return await probe()
    } finally {
      const next = this.waitingProbes.shift()
      if (next) next()
      else this.activeProbes--
    }
  }

  private async refreshProfile(
    provider: ProviderQuotaProbeProfile,
    proxyUrl: string
  ): Promise<ProviderQuotaEntry & { transientError?: boolean; boundObservation?: boolean }> {
    const baseEntry = {
      providerId: provider.id,
      providerName: provider.name,
      ...(provider.accountId && provider.kind !== 'antigravity-cli' ? { accountId: provider.accountId } : {}),
      ...(provider.presetId ? { presetId: provider.presetId } : {})
    }
    if (isOpenCodeGoQuota(baseEntry)) return unsupportedGoQuota(baseEntry)
    if (provider.kind === 'antigravity-cli') {
      const entry = { ...baseEntry, presetId: baseEntry.presetId ?? 'gemini-subscription',
        ...ANTIGRAVITY_QUOTA_GUIDANCE, metrics: [] }
      if (!provider.antigravityCli || provider.configured === false || !isAntigravitySubscriptionProfile(provider)) return entry
      const result = await this.readAntigravityCliQuotaShared(provider.antigravityCli)
      return { ...entry, ...result, message: result.message, source: 'Antigravity CLI usage', updatedAt: this.nowIso() }
    }
    if (provider.configured === false) return { ...baseEntry, status: 'missing_credentials', metrics: [],
      message: 'The provider connection has no usable protected credential.' }
    const probe = classifyProviderQuotaProbe(provider)
    if (!probe) {
      return {
        ...baseEntry,
        status: 'unsupported',
        metrics: [],
        message: 'This provider does not expose a supported quota API in this version.'
      }
    }
    if (provider.authProfile && !provider.authProfile.scope.purposes.includes('quota')) return {
      ...baseEntry, status: 'unsupported', metrics: [], message: 'This connection does not authorize quota requests.'
    }
    const apiKey = provider.apiKey.trim()
    if (!isSubscriptionQuotaProbe(probe.kind) && !apiKey) {
      return {
        ...baseEntry,
        status: 'missing_credentials',
        source: probe.source,
        dashboardUrl: probe.dashboardUrl,
        metrics: [],
        message: 'Connect a provider credential before refreshing quota.'
      }
    }
    let boundObservation = hasBoundQuotaCredential(provider, probe.kind)
    let attempted = false
    const fetcher = scopedQuotaFetch((url, init, proxy) => {
      attempted = true
      // Codex/Grok can resolve or replace the token inside the probe. The
      // profile key only identifies a raw bearer used by this very request.
      if (probe.kind === 'codex-subscription' || probe.kind === 'grok-subscription') {
        const headers = new Headers(init?.headers)
        const boundBearer = probe.kind === 'grok-subscription'
          ? (parseStoredGrokOAuthCredentials(apiKey)?.accessToken ?? apiKey)
          : apiKey
        boundObservation &&= headers.get('authorization') === `Bearer ${boundBearer}` &&
          (probe.kind !== 'codex-subscription' || headers.get('chatgpt-account-id') === new Headers(provider.headers).get('chatgpt-account-id'))
      }
      return this.fetcher(url, init, proxy)
    }, provider, probe.kind)
    try {
      const result = await runProbe(
        probe.kind,
        provider,
        { fetcher, proxyUrl, apiKey },
        this.subscriptionRuntime
      )
      return {
        ...baseEntry,
        status: 'available',
        source: result.source ?? probe.source,
        dashboardUrl: probe.dashboardUrl,
        metrics: result.metrics,
        ...(result.summary ? { summary: result.summary } : {}),
        updatedAt: this.nowIso(),
        boundObservation
      }
    } catch (error) {
      if (error instanceof ProviderQuotaMissingCredentialError) {
        return {
          ...baseEntry,
          status: 'missing_credentials',
          source: probe.source,
          dashboardUrl: probe.dashboardUrl,
          metrics: [],
          message: error.message
        }
      }
      return {
        ...baseEntry,
        status: 'error',
        source: probe.source,
        dashboardUrl: probe.dashboardUrl,
        metrics: [],
        message: quotaErrorMessage(error),
        updatedAt: this.nowIso(),
        transientError: attempted && boundObservation && error instanceof ProviderQuotaRequestError && error.transient
      }
    }
  }

  /** Share one live `agy` spawn when Usage panel and Composer probe the same login concurrently. */
  private readAntigravityCliQuotaShared(launch: AntigravityQuotaLaunch) {
    const key = createHash('sha256').update(JSON.stringify({
      command: launch.command,
      executableIdentity: launch.executableIdentity,
      env: Object.entries(launch.env).sort(([a], [b]) => a.localeCompare(b))
    })).digest('hex')
    const pending = this.antigravityInflight.get(key)
    if (pending) return pending
    const request = readAntigravityCliQuota(launch, this.options.antigravitySpawn)
      .finally(() => {
        if (this.antigravityInflight.get(key) === request) this.antigravityInflight.delete(key)
      })
    this.antigravityInflight.set(key, request)
    return request
  }
}

export function classifyProviderQuotaProbe(
  provider: ProviderQuotaProbeProfile
): ProviderQuotaProbe | null {
  if (provider.kind === 'antigravity-cli') return null
  if (isOpenCodeGoQuota({ providerId: provider.id, presetId: provider.presetId })) return null
  const stableId = provider.presetId || provider.id
  const hostname = exactHostname(provider.baseUrl)
  if (stableId === 'stepthesis') {
    return provider.kind === 'http' && provider.baseUrl?.replace(/\/$/, '') === 'https://co.air-outer.com/v1'
      ? { kind: 'stepthesis', source: 'StepThesis usage API' }
      : null
  }
  if (stableId === 'claude-subscription' && provider.kind === 'agent-sdk') {
    return {
      kind: 'claude-subscription',
      source: 'Claude OAuth usage API',
      dashboardUrl: 'https://claude.ai/settings/usage'
    }
  }
  if (stableId === 'codex' && provider.kind === 'http' && hostname === 'chatgpt.com') {
    return {
      kind: 'codex-subscription',
      source: 'ChatGPT Codex usage API',
      dashboardUrl: 'https://chatgpt.com/codex/settings/usage'
    }
  }
  if (stableId === 'grok-subscription' && provider.kind === 'http' && hostname === 'cli-chat-proxy.grok.com') {
    return {
      kind: 'grok-subscription',
      source: 'Grok Build billing API',
      dashboardUrl: 'https://grok.com/?_s=usage'
    }
  }
  if (stableId === 'cursor-subscription' && provider.kind === 'cursor-sdk') {
    return {
      kind: 'cursor-subscription',
      source: 'Cursor usage summary API',
      dashboardUrl: 'https://cursor.com/dashboard?tab=usage'
    }
  }
  if (
    stableId === 'devin-subscription' &&
    provider.kind === 'http' &&
    (hostname === 'server.codeium.com' || hostname === 'server-beta.codeium.com')
  ) {
    return {
      kind: 'devin-subscription',
      source: 'Devin subscription quota API',
      dashboardUrl: 'https://app.devin.ai/settings/usage'
    }
  }
  if (provider.kind === 'gemini-cli-api') {
    return {
      kind: 'gemini-cli-subscription',
      source: 'Google Gemini CLI quota API',
      dashboardUrl: 'https://aistudio.google.com/usage'
    }
  }
  if (
    stableId === 'kimi-code' &&
    provider.kind === 'http' &&
    hostname === 'api.kimi.com'
  ) {
    return {
      kind: 'kimi-code',
      source: 'Kimi Code usage API',
      dashboardUrl: 'https://www.kimi.com/code/console'
    }
  }
  if (hostname === 'api.deepseek.com') {
    return {
      kind: 'deepseek',
      source: 'DeepSeek balance API',
      dashboardUrl: 'https://platform.deepseek.com/usage'
    }
  }
  if (hostname === 'api.moonshot.cn' || hostname === 'api.moonshot.ai') {
    return {
      kind: hostname === 'api.moonshot.ai' ? 'moonshot-global' : 'moonshot-cn',
      source: 'Moonshot balance API',
      dashboardUrl: hostname === 'api.moonshot.ai'
        ? 'https://platform.moonshot.ai/'
        : 'https://platform.moonshot.cn/'
    }
  }
  if (hostname === 'api.z.ai' || hostname === 'open.bigmodel.cn') {
    return {
      kind: hostname === 'open.bigmodel.cn' ? 'bigmodel' : 'zai',
      source: 'Z.ai Coding Plan quota API',
      dashboardUrl: hostname === 'open.bigmodel.cn'
        ? 'https://bigmodel.cn/usercenter/proj-mgmt/apikeys'
        : 'https://z.ai/manage-apikey/apikey-list'
    }
  }
  if (hostname === 'api.minimax.io' || hostname === 'api.minimaxi.com') {
    return {
      kind: hostname === 'api.minimaxi.com' ? 'minimax-cn' : 'minimax-global',
      source: 'MiniMax Coding Plan quota API',
      dashboardUrl: hostname === 'api.minimaxi.com'
        ? 'https://platform.minimaxi.com/'
        : 'https://platform.minimax.io/'
    }
  }
  if (hostname === 'openrouter.ai') {
    return {
      kind: 'openrouter',
      source: 'OpenRouter credits API',
      dashboardUrl: 'https://openrouter.ai/settings/credits'
    }
  }
  if (hostname === 'api.siliconflow.cn' || hostname === 'api.siliconflow.com') {
    return {
      kind: hostname === 'api.siliconflow.cn' ? 'siliconflow-cn' : 'siliconflow-global',
      source: 'SiliconFlow account API',
      dashboardUrl: hostname === 'api.siliconflow.cn' ? 'https://cloud.siliconflow.cn/expensebill' : 'https://cloud.siliconflow.com/expensebill'
    }
  }
  if (hostname === 'api.stepfun.com' || hostname === 'api.stepfun.ai') {
    return {
      kind: hostname === 'api.stepfun.com' ? 'stepfun-cn' : 'stepfun-global',
      source: 'StepFun account API',
      dashboardUrl: hostname === 'api.stepfun.com' ? 'https://platform.stepfun.com/account-overview' : 'https://platform.stepfun.ai/account-overview'
    }
  }
  if (hostname === 'aihubmix.com') {
    return { kind: 'aihubmix', source: 'AiHubMix key balance API', dashboardUrl: 'https://console.aihubmix.com/token' }
  }
  // new-api relays answer a key's own balance at /api/usage/token on their own host.
  if (stableId === 'cherryin' && hostname === 'open.cherryin.ai') {
    return { kind: 'new-api', source: 'Relay key usage API', dashboardUrl: 'https://open.cherryin.ai/console/token' }
  }
  if (hostname === 'api.openai.com') {
    return {
      kind: 'openai',
      source: 'OpenAI credit grants API',
      dashboardUrl: 'https://platform.openai.com/settings/organization/billing/overview'
    }
  }
  // A balance endpoint the user named, on the host that already receives the key or one they confirmed.
  const custom = customBalanceUrl(provider)
  if (custom) return { kind: 'custom-balance', source: 'Custom balance endpoint', dashboardUrl: custom.origin }
  return null
}

/**
 * The user's balance URL when it is HTTPS on the provider's own host, or on
 * the one other host they confirmed by name; otherwise undefined. The key is
 * sent there, so a changed URL host voids an earlier confirmation.
 */
export function customBalanceUrl(provider: Pick<ProviderQuotaProbeProfile, 'balanceUrl' | 'baseUrl' | 'balanceHost'>): URL | undefined {
  if (!provider.balanceUrl || !provider.baseUrl) return undefined
  try {
    const url = new URL(provider.balanceUrl)
    if (url.protocol !== 'https:' || url.username || url.password) return undefined
    return url.host === new URL(provider.baseUrl).host || (provider.balanceHost !== undefined && url.host === provider.balanceHost.toLowerCase()) ? url : undefined
  } catch { return undefined }
}
