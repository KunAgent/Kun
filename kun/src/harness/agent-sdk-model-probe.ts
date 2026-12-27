import { harnessExecutableIdentity } from './harness-executable-identity.js'
/**
 * Claude Code model probing for `GET /v1/harnesses/:id/models`.
 * Opens a throwaway `query()` handle — with an empty prompt iterable so no
 * turn ever runs — and calls the SDK's `supportedModels()` control request.
 * Canonical `resolvedModel` ids are returned in Claude Code's own order with
 * its recommended default and display names; results are cached for ten
 * minutes and concurrent probes share one in-flight request.
 */
import { raceProbeAbort } from './probe-abort.js'
import { spawnOwnedSdkProcess } from '../runtime/agent-sdk/owned-sdk-process.js'
import { tmpdir } from 'node:os'
import type { SdkApi, SdkQueryResult } from '../runtime/agent-sdk/sdk-protocol.js'
import type { HarnessTestHandshake } from '../contracts/harness-test.js'
import type { HarnessDefinition, HarnessId } from '../contracts/harness.js'
import type { HarnessModelCatalog, HarnessModelInfo } from '../contracts/harness-models.js'
import { sdkProcessBaseEnv } from '../runtime/agent-sdk/sdk-process-environment.js'
import { buildScopedEnv, normalizeClaudeOAuthToken } from '../runtime/agent-sdk/sdk-options-builder.js'
import { nativeAgentNetworkEnv, nativeAgentNetworkStatus } from './native-agent-network.js'
import { redactApprovalSensitiveText } from '../domain/approval.js'

export const AGENT_SDK_MODEL_PROBE_CACHE_MS = 10 * 60 * 1_000
const AGENT_SDK_PROBE_TIMEOUT_MS = 10_000
// Check & enable may meet a cold start (first run after an update, plugin
// and MCP startup); the background model list keeps the short bound.
const AGENT_SDK_READINESS_TIMEOUT_MS = 30_000

/**
 * A readiness failure in user terms. The SDK's own messages name the
 * executable and the platform, never credentials; stderr is redacted.
 */
export function agentSdkFailureDetail(error: unknown, input: { timedOut: boolean; timeoutMs: number; executable?: string }): string {
  const where = input.executable ? `Claude Code at ${input.executable}` : 'Claude Code from the Agent SDK'
  if (input.timedOut) {
    return `${where} did not answer within ${Math.round(input.timeoutMs / 1000)}s. Run \`claude\` in a terminal once to finish its startup (update, trust or login prompts), then check again.`
  }
  const message = redactApprovalSensitiveText(error instanceof Error ? error.message : String(error)).replace(/\s+/g, ' ').trim()
  if (/native (?:cli )?binary .*not found/i.test(message)) {
    return 'Kun found no Claude Code executable to start. Install Claude Code (native installer or npm), or set its command path in this Agent, then check again.'
  }
  return `${where} failed during the check: ${message.slice(0, 240)}`
}

export type AgentSdkModelProbeDeps = {
  /** Settings `harnesses.binaryPaths` override for `pathToClaudeCodeExecutable`. */
  binaryPath?: (harnessId: HarnessId) => string | undefined
  /** Injectable SDK loader; production defers the package import. */
  loadSdk?: () => Promise<SdkApi>
  nowMs?: () => number
  cacheMs?: number
  timeoutMs?: number
  /** Receives each successful catalog, e.g. to keep it across restarts. */
  onCatalog?: (definition: HarnessDefinition, catalog: HarnessModelCatalog) => void
}

type ProbeModelRow = {
  value?: string; resolvedModel?: string; modelId?: string; id?: string; displayName?: string; description?: string
  supportsEffort?: boolean; supportedEffortLevels?: string[]
}

const SDK_KUN_EFFORTS = ['low', 'medium', 'high', 'xhigh', 'max']

function rowEfforts(row: ProbeModelRow): Pick<HarnessModelInfo, 'reasoningEfforts'> {
  if (row.supportsEffort === false) return { reasoningEfforts: [] }
  if (!Array.isArray(row.supportedEffortLevels)) return {}
  return { reasoningEfforts: SDK_KUN_EFFORTS.filter((effort) => row.supportedEffortLevels!.includes(effort)) }
}

/**
 * Claude Code lists a `default` row ("Default (recommended)") that resolves to
 * its recommended model, followed by named rows. Keep that order and default
 * so Kun does not fall back to the alphabetically first (and priciest) model.
 */
export function agentSdkModelCatalog(rows: readonly ProbeModelRow[]): HarnessModelCatalog {
  const info = new Map<string, HarnessModelInfo>()
  let defaultRow: ProbeModelRow | undefined
  let defaultId: string | undefined
  for (const row of rows) {
    const id = row.resolvedModel || row.modelId || row.id || row.value
    if (!id) continue
    if (row.value === 'default') {
      if (!defaultId) { defaultId = id; defaultRow = row }
      continue
    }
    if (!info.has(id)) {
      info.set(id, { id,
        ...(row.displayName ? { displayName: row.displayName } : {}),
        ...(row.description ? { description: row.description } : {}),
        ...rowEfforts(row) })
    }
  }
  if (defaultId) {
    const row = info.get(defaultId)
    if (row) {
      row.isDefault = true
      if (row.reasoningEfforts === undefined) Object.assign(row, rowEfforts(defaultRow ?? {}))
    } else info.set(defaultId, { id: defaultId, isDefault: true, ...rowEfforts(defaultRow ?? {}) })
    // Present the recommended model first, as Claude Code does.
    const first = info.get(defaultId)!
    info.delete(defaultId)
    return { models: [defaultId, ...info.keys()], modelInfo: [first, ...info.values()] }
  }
  return { models: [...info.keys()], modelInfo: [...info.values()] }
}

let sharedSdkPromise: Promise<SdkApi> | undefined
function loadAgentSdk(): Promise<SdkApi> {
  if (!sharedSdkPromise) {
    const specifier = '@anthropic-ai/claude-agent-sdk'
    sharedSdkPromise = import(specifier as string).then((mod) => mod as unknown as SdkApi)
  }
  return sharedSdkPromise
}

// Keep the control channel open until the last request completes, without starting a turn.
function emptyProbePrompt(done: Promise<void>): AsyncIterable<never> {
  return {
    [Symbol.asyncIterator]: () => ({
      async next() {
        await done
        return { done: true, value: undefined }
      },
      async return() {
        return { done: true, value: undefined }
      }
    })
  }
}

async function probeUltracode(query: SdkQueryResult, catalog: HarnessModelCatalog, signal: AbortSignal): Promise<void> {
  const candidates = catalog.modelInfo.filter((model) => model.reasoningEfforts?.includes('xhigh'))
  if (!candidates.length || !query.setModel || !query.applyFlagSettings || !query.getSettings) return
  // Flag settings affect only this disposable query. The applied value accounts for the
  // selected model, CLI version, subscription and managed workflow settings.
  try {
    await raceProbeAbort(query.applyFlagSettings({ effortLevel: 'xhigh', ultracode: true }), signal)
  } catch {
    // Older CLIs lack this optional control; their advertised model efforts still apply.
    return
  }
  for (const model of candidates) {
    if (signal.aborted) return
    try {
      await raceProbeAbort(query.setModel(model.id), signal)
      const settings = await raceProbeAbort(query.getSettings(), signal)
      if (settings.applied?.ultracode === true) model.reasoningEfforts?.push('ultracode')
    } catch {
      // A model can become unavailable between listing and selection.
    }
  }
}

export class AgentSdkModelProbe {
  private revision = 0
  invalidate(): void { this.revision += 1; this.cache.clear(); this.pending.clear() }
  fetchedAt(definition: HarnessDefinition): string | undefined {
    const value = this.cache.get(this.cacheKey(definition))?.fetchedAt
    return value ? new Date(value).toISOString() : undefined
  }
  private readonly cache = new Map<string, { expiresAt: number; fetchedAt?: number; catalog: HarnessModelCatalog }>()
  private readonly pending = new Map<string, Promise<HarnessModelCatalog>>()

  constructor(private readonly deps: AgentSdkModelProbeDeps = {}) {}

  /**
   * Spawn-free read of the cached probe result. Returns `undefined` when no
   * fresh successful list is cached (absent, expired, or a failed probe) so
   * callers fall back to `staticModels` without blocking on a process spawn.
   */
  peek(definition: HarnessDefinition): string[] | undefined {
    const cached = this.cache.get(this.cacheKey(definition))
    return cached && cached.expiresAt > this.nowMs() && cached.catalog.models.length > 0
      ? cached.catalog.models
      : undefined
  }

  /** Spawn-free cached model facts, under the same freshness rule as `peek`. */
  peekInfo(definition: HarnessDefinition): HarnessModelCatalog['modelInfo'] | undefined {
    return this.peek(definition) ? this.cache.get(this.cacheKey(definition))?.catalog.modelInfo : undefined
  }

  /**
   * Best-effort probe; never throws — a harness that cannot start or answer
   * the control request returns `[]` so the route falls back to
   * `staticModels`.
   */
  async probe(definition: HarnessDefinition): Promise<string[]> {
    return (await this.probeCatalog(definition)).models
  }

  /** A saved subscription must never read or populate the system login's catalog cache. */
  probeAccountCatalog(definition: HarnessDefinition, credential: string, signal: AbortSignal): Promise<HarnessModelCatalog> {
    const token = normalizeClaudeOAuthToken(credential)
    if (!token) throw new Error('Claude Code account credential unavailable')
    return this.probeUncached(definition, { CLAUDE_CODE_OAUTH_TOKEN: token }, signal)
  }

  /** Never throws; a failed probe returns an empty catalog. */
  async probeCatalog(definition: HarnessDefinition): Promise<HarnessModelCatalog> {
    const key = this.cacheKey(definition)
    const cached = this.cache.get(key)
    if (cached && cached.expiresAt > this.nowMs()) return cached.catalog
    const inFlight = this.pending.get(key)
    if (inFlight) return inFlight
    const task = this.probeUncached(definition)
      .then((catalog) => {
        if (key !== this.cacheKey(definition)) return { models: [], modelInfo: [] }
        this.cache.set(key, {
          fetchedAt: this.nowMs(), expiresAt: this.nowMs() + (this.deps.cacheMs ?? AGENT_SDK_MODEL_PROBE_CACHE_MS),
          catalog
        })
        if (catalog.models.length > 0) this.deps.onCatalog?.(definition, catalog)
        return catalog
      })
      .catch(() => {
        const catalog: HarnessModelCatalog = { models: [], modelInfo: [] }
        if (key === this.cacheKey(definition)) this.cache.set(key, { fetchedAt: this.nowMs(), expiresAt: this.nowMs() + 30_000, catalog })
        return catalog
      })
      .finally(() => {
        if (this.pending.get(key) === task) this.pending.delete(key)
      })
    this.pending.set(key, task)
    return task
  }

  /**
   * Prompt-free readiness: models and account metadata over the SDK control
   * channel. Only the caller's own cancellation throws; every other failure
   * returns `ok: false` with the reason, so Check & enable can show it.
   */
  async probeReadiness(definition: HarnessDefinition, env: Record<string, string>, signal: AbortSignal): Promise<Omit<HarnessTestHandshake, 'durationMs'>> {
    const timeoutMs = this.deps.timeoutMs ?? AGENT_SDK_READINESS_TIMEOUT_MS
    const timeout = AbortSignal.timeout(timeoutMs)
    const bounded = AbortSignal.any([signal, timeout])
    let authentication: HarnessTestHandshake['authentication'] = 'unverified'
    try {
      const { models } = await this.probeUncached(definition, env, bounded, (account) => {
        if (account?.apiProvider === 'firstParty' && Boolean(account.email || account.subscriptionType) && !account.apiKeySource) authentication = 'verified'
      })
      return { ok: models.length > 0, supported: true, protocol: 'agent-sdk', models, authentication,
        ...(models.length ? {} : { detail: 'Claude Code started but listed no models' }) }
    } catch (error) {
      if (signal.aborted) throw error
      return { ok: false, supported: true, protocol: 'agent-sdk',
        detail: agentSdkFailureDetail(error, { timedOut: timeout.aborted, timeoutMs, executable: this.deps.binaryPath?.(definition.id) }) }
    }
  }

  private async probeUncached(definition: HarnessDefinition, env: Record<string, string> = {}, signal?: AbortSignal, accountResult?: (account: { email?: string; subscriptionType?: string; apiProvider?: string; apiKeySource?: string } | undefined) => void): Promise<HarnessModelCatalog> {
    // A caller-supplied signal carries its own bound (readiness allows a cold start).
    signal ??= AbortSignal.timeout(this.deps.timeoutMs ?? AGENT_SDK_PROBE_TIMEOUT_MS)
    signal.throwIfAborted()
    const sdk = await raceProbeAbort((this.deps.loadSdk ?? loadAgentSdk)(), signal)
    signal?.throwIfAborted()
    let finishPrompt!: () => void
    const done = new Promise<void>((resolve) => { finishPrompt = resolve })
    const query = sdk.query({
      prompt: emptyProbePrompt(done),
      options: {
        persistSession: false,
        settingSources: [],
        spawnClaudeCodeProcess: spawnOwnedSdkProcess,
        cwd: tmpdir(),
        env: { ...buildScopedEnv({ ...sdkProcessBaseEnv(), ...nativeAgentNetworkEnv(definition) }), ...env },
        ...(this.deps.binaryPath?.(definition.id)
          ? { pathToClaudeCodeExecutable: this.deps.binaryPath(definition.id) }
          : {})
      }
    })
    try {
      const rows = await raceProbeAbort(query.supportedModels?.() ?? Promise.resolve([]), signal)
      if (accountResult) accountResult(await raceProbeAbort(query.accountInfo?.() ?? Promise.resolve(undefined), signal))
      const catalog = agentSdkModelCatalog((rows ?? []) as ProbeModelRow[])
      if (!accountResult) await probeUltracode(query, catalog, signal)
      return catalog
    } finally {
      finishPrompt()
      try {
        query.close?.()
      } catch {
        // best-effort shutdown of the probe process
      }
    }
  }

  private cacheKey(definition: HarnessDefinition): string {
    return `${this.revision}:${harnessExecutableIdentity(this.deps.binaryPath?.(definition.id))}:${definition.id}:${this.deps.binaryPath?.(definition.id) ?? ''}:${nativeAgentNetworkStatus(definition).networkFingerprint}`
  }

  private nowMs(): number {
    return this.deps.nowMs?.() ?? Date.now()
  }
}
