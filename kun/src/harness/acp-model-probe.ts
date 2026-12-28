import { harnessExecutableIdentity } from './harness-executable-identity.js'
/**
 * ACP model probing for `GET /v1/harnesses/:id/models`.
 * Opens a throwaway connection, calls `session/new`, and reads the `model`
 * config option's value list or legacy availableModels list. No prompt is sent, so the probe incurs
 * no model usage. Results are cached for ten minutes; concurrent probes for
 * the same harness share one in-flight request. A transient agent failure
 * (for example a backend timeout inside `session/new`) is retried once, and
 * the categorical reason of a final failure is returned instead of an
 * indistinguishable empty list.
 */
import { tmpdir } from 'node:os'
import { setTimeout as sleep } from 'node:timers/promises'
import { AcpConnection } from '../runtime/acp/acp-connection.js'
import { AcpClientHost } from '../runtime/acp/acp-client-host.js'
import { applyAcpSessionModel, parseAcpLegacyModels, type AcpLegacyModels } from '../runtime/acp/acp-legacy-models.js'
import { isAcpAuthenticationRequired } from '../runtime/acp/acp-authentication.js'
import type { HarnessModelCatalog, HarnessModelCatalogError, HarnessModelInfo } from '../contracts/harness-models.js'
import { acpModelCatalog, attachNativeAgents } from './acp-model-catalog.js'
import { providerModule } from './providers/registry.js'
import { acpSessionSettings } from '../runtime/acp/acp-session-settings.js'
import { mergeEarlyAcpSessionUpdates } from '../runtime/acp/acp-session-manager.js'
import { startAcpProcess, type AcpSpawnFn } from '../runtime/acp/acp-process.js'
import {
  ACP_AGENT_METHODS,
  AcpError,
  AcpNewSessionResultSchema,
  type AcpConfigOption
} from '../runtime/acp/acp-schema.js'
import type { HarnessDefinition, HarnessId } from '../contracts/harness.js'
import { nativeAgentLaunchEnv } from './native-agent-network.js'
import {
  resolveHarnessSecretEnv,
  type HarnessSecretRefResolver
} from './harness-secret-env.js'

export const ACP_MODEL_PROBE_CACHE_MS = 10 * 60 * 1_000
export const ACP_MODEL_PROBE_FAILURE_CACHE_MS = 30_000
/** Repeated failures back off exponentially up to this ceiling; any success resets it. */
export const ACP_MODEL_PROBE_FAILURE_CACHE_MAX_MS = 10 * 60 * 1_000
const ACP_PROBE_SESSION_TIMEOUT_MS = 30_000
const ACP_PROBE_RETRY_DELAY_MS = 1_000
/** A warm probe process is reused for this long after its last lookup. */
export const ACP_PROBE_IDLE_MS = 60_000

export type AcpModelProbeDeps = {
  /** Settings `harnesses.binaryPaths` override for `launch.command`. */
  binaryPath?: (harnessId: HarnessId) => string | undefined
  /** Resolves `launch.secretEnv` refs so the probe sees the real env. */
  resolveSecretEnv?: HarnessSecretRefResolver
  spawn?: AcpSpawnFn
  nowMs?: () => number
  cacheMs?: number
  /** Delay before the single transient retry; tests pass 0. */
  retryDelayMs?: number
  /** Diagnostic sink for failed probes; defaults to stderr (the Kun log). */
  log?: (line: string) => void
  /** Idle lifetime of the reused probe process; tests pass small values. */
  idleMs?: number
  /** Receives each successful base catalog (no `selectedModel`), e.g. to keep it across restarts. */
  onCatalog?: (definition: HarnessDefinition, catalog: HarnessModelCatalog) => void
  /** Receives per-model detail lookups so learned reasoning levels survive restarts. */
  onModelDetails?: (definition: HarnessDefinition, selectedModel: string, catalog: HarnessModelCatalog) => void
}

export type AcpModelProbeOptions = {
  /**
   * Keep the probe process for follow-up detail lookups (default). Background
   * discovery passes false so it never holds one Agent while starting the next.
   */
  keepWarm?: boolean
}

type PooledProbe = { conn: AcpConnection; users: number; timer?: ReturnType<typeof setTimeout> }

class AcpModelProbeFailure extends Error {
  constructor(readonly reason: HarnessModelCatalogError) { super(reason.message ?? reason.code) }
}

/** Classify without echoing stderr or env: only the agent's own error text survives. */
export function acpModelProbeError(error: unknown): HarnessModelCatalogError {
  if (error instanceof AcpModelProbeFailure) return error.reason
  const message = error instanceof Error ? error.message.replace(/\s+/g, ' ').trim().slice(0, 240) : undefined
  if (isAcpAuthenticationRequired(error)) return { code: 'auth_required', ...(message ? { message } : {}) }
  if (error instanceof AcpError) {
    if (error.code === 'request_timeout') return { code: 'timeout', ...(message ? { message } : {}) }
    // A process that exits during startup (bad plugin, missing runtime) fails
    // the same way again; report it instead of spawning a second copy.
    if (error.code === 'harness_crashed') return { code: 'spawn_failed', ...(message ? { message } : {}) }
    if (error.code === 'agent_error') return { code: 'agent_error', ...(message ? { message } : {}) }
    if (error.code === 'harness_protocol_error') return { code: 'protocol_error', ...(message ? { message } : {}) }
    return { code: 'unavailable', ...(message ? { message } : {}) }
  }
  return { code: 'spawn_failed', ...(message ? { message } : {}) }
}

/** Login, protocol and startup-crash failures are stable; agent and timeout failures are worth one retry. */
function retryable(reason: HarnessModelCatalogError): boolean {
  return reason.code === 'agent_error' || reason.code === 'timeout' || reason.code === 'unavailable'
}

export class AcpModelProbe {
  private readonly shutdown = new AbortController()
  private readonly generations = new Map<string, number>()
  /**
   * Invalidate one harness (or every harness when omitted). In-flight probes
   * are left to finish under their old key so a refresh never spawns two
   * processes for the same request.
   */
  invalidate(id?: string): void {
    const matches = (key: string) => id === undefined || harnessOfKey(key) === id
    if (id === undefined) {
      // A first lookup may still be connecting, with no cache row yet.
      const keys = [...this.cache.keys(), ...this.pending.keys(), ...this.connections.keys(), ...this.connecting.keys()]
      for (const name of new Set(keys.map(harnessOfKey))) this.bump(name)
    } else this.bump(id)
    for (const key of this.cache.keys()) if (matches(key)) this.cache.delete(key)
    for (const [key, entry] of this.connections) if (matches(key) && !entry.users) void this.drop(key, entry)
  }

  /** Store a catalog another session already read (the readiness handshake). */
  seed(definition: HarnessDefinition, catalog: HarnessModelCatalog): void {
    if (catalog.models.length === 0) return
    const baseKey = this.cacheKey(definition)
    const baseIdentity = this.identityKey(definition)
    const previous = this.cache.get(baseKey)?.catalog.modelInfo ?? this.lastGood.get(baseIdentity)?.modelInfo
    const merged = mergeCatalogModelEfforts(catalog, previous)
    this.store(baseKey, merged, this.deps.cacheMs ?? ACP_MODEL_PROBE_CACHE_MS)
    this.failures.delete(baseKey)
    this.lastGood.set(baseIdentity, merged)
    // Supersede only lookups already running for this launch and generation.
    // Do not invalidate the warm process or block later effort discovery.
    for (const lookup of this.pending.values()) {
      if (lookup.baseKey === baseKey) lookup.seed = merged
    }
    // A real session is the cheapest way to learn ACP's per-model options;
    // keep that catalog for pickers and across restarts like a live probe.
    this.deps.onCatalog?.(definition, merged)
  }

  /** Stop launches, handshakes, delayed retries and already pooled processes. */
  dispose(): void {
    this.shutdown.abort()
    for (const [key, entry] of [...this.connections]) this.drop(key, entry)
  }
  fetchedAt(definition: HarnessDefinition, selectedModel?: string): string | undefined {
    const value = this.cache.get(this.cacheKey(definition, selectedModel))?.fetchedAt
    return value ? new Date(value).toISOString() : undefined
  }
  private readonly cache = new Map<
    string,
    { expiresAt: number; fetchedAt?: number; catalog: HarnessModelCatalog }
  >()
  private readonly pending = new Map<string, {
    baseKey: string
    seed?: HarnessModelCatalog
    task: Promise<HarnessModelCatalog>
  }>()
  /** Consecutive failed probes per cache key, for the failure backoff. */
  private readonly failures = new Map<string, number>()
  /**
   * Last successful catalog per launch identity, independent of refresh
   * generations: a failed refresh keeps showing it (marked with `error`)
   * instead of collapsing a working model menu to empty.
   */
  private readonly lastGood = new Map<string, HarnessModelCatalog>()
  /**
   * One warm `acp` process per launch identity. A cold Agent start can take
   * seconds and also boots the user's own MCP servers, so the catalog lookup
   * and every per-model detail lookup share it until it idles out.
   */
  private readonly connections = new Map<string, PooledProbe>()
  private readonly connecting = new Map<string, Promise<PooledProbe>>()

  constructor(private readonly deps: AcpModelProbeDeps = {}) {}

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

  /** Best-effort probe; never throws — failures return `[]`. */
  async probe(definition: HarnessDefinition, options: AcpModelProbeOptions = {}): Promise<string[]> {
    return (await this.probeCatalog(definition, undefined, options)).models
  }

  /** Never throws; a failure returns no models plus its categorical `error`. */
  async probeCatalog(definition: HarnessDefinition, selectedModel?: string,
    options: AcpModelProbeOptions = {}): Promise<HarnessModelCatalog> {
    if (this.shutdown.signal.aborted) return { models: [], modelInfo: [], error: { code: 'unavailable' } }
    const key = this.cacheKey(definition, selectedModel)
    const cached = this.cache.get(key)
    if (cached && cached.expiresAt > this.nowMs() && (selectedModel || acpCatalogHasAllModelEfforts(definition, cached.catalog))) {
      return cached.catalog
    }
    const inFlight = this.pending.get(key)
    if (inFlight) return inFlight.seed ?? inFlight.task
    const started = this.nowMs()
    const baseKey = selectedModel ? this.cacheKey(definition) : key
    const superseded = (): HarnessModelCatalog | undefined => {
      if (this.shutdown.signal.aborted || this.cacheKey(definition, selectedModel) !== key) {
        return { models: [], modelInfo: [], error: { code: 'unavailable' } }
      }
      return this.pending.get(key)?.seed
    }
    const task = this.probeWithRetry(definition, selectedModel, options.keepWarm !== false, () => !superseded())
      .then((rawCatalog) => {
        const replacement = superseded()
        if (replacement) return replacement
        const baseIdentity = this.identityKey(definition)
        const previousBase = this.cache.get(baseKey)?.catalog.modelInfo ?? this.lastGood.get(baseIdentity)?.modelInfo
        const catalog = !selectedModel ? mergeCatalogModelEfforts(rawCatalog, previousBase) : rawCatalog
        this.store(key, catalog, this.deps.cacheMs ?? ACP_MODEL_PROBE_CACHE_MS)
        this.failures.delete(key)
        if (catalog.models.length > 0) {
          if (this.lastGood.size >= 32) this.lastGood.delete(this.lastGood.keys().next().value!)
          this.lastGood.set(this.identityKey(definition, selectedModel), catalog)
          if (!selectedModel) {
            this.deps.onCatalog?.(definition, catalog)
          } else {
            const detail = catalog.modelInfo.find((entry) => entry.id === selectedModel)
            const baseCached = this.cache.get(baseKey)
            if (detail?.reasoningEfforts !== undefined && baseCached) {
              const updatedBase = mergeCatalogModelEfforts(baseCached.catalog, [detail])
              this.cache.set(baseKey, { ...baseCached, catalog: updatedBase })
              this.lastGood.set(baseIdentity, updatedBase)
            }
            this.deps.onModelDetails?.(definition, selectedModel, catalog)
          }
        }
        return catalog
      })
      .catch((error: unknown) => {
        const replacement = superseded()
        if (replacement) return replacement
        // A failed probe is cached briefly so polling does not hammer a
        // broken binary; an explicit refresh invalidates it immediately.
        const reason = acpModelProbeError(error)
        const previous = this.lastGood.get(this.identityKey(definition, selectedModel))
        const catalog: HarnessModelCatalog = previous
          ? { ...previous, error: reason }
          : { models: [], modelInfo: [], error: reason }
        this.store(key, catalog, this.failureBackoffMs(key))
        this.log(`[harness] ${definition.id} model catalog probe failed after ${this.nowMs() - started}ms: ` +
          `${reason.code}${reason.message ? ` (${reason.message})` : ''}`)
        return catalog
      })
      .finally(() => {
        if (this.pending.get(key)?.task === task) this.pending.delete(key)
      })
    this.pending.set(key, { baseKey, task })
    return task
  }

  private async probeWithRetry(definition: HarnessDefinition, selectedModel: string | undefined,
    keepWarm: boolean, current: () => boolean): Promise<HarnessModelCatalog> {
    try {
      return await this.probeUncached(definition, selectedModel, keepWarm)
    } catch (error) {
      const reason = acpModelProbeError(error)
      if (!current() || !retryable(reason)) throw error
      const delay = this.deps.retryDelayMs ?? ACP_PROBE_RETRY_DELAY_MS
      if (delay > 0) await sleep(delay, undefined, { signal: this.shutdown.signal })
      if (!current()) throw error
      return this.probeUncached(definition, selectedModel, keepWarm)
    }
  }

  private async probeUncached(definition: HarnessDefinition, selectedModel: string | undefined,
    keepWarm: boolean): Promise<HarnessModelCatalog> {
    const lease = await this.acquire(definition)
    const conn = lease.conn
    try {
      const endPending = conn.beginPendingSession()
      let raw: unknown
      let earlyUpdates: ReturnType<AcpConnection['takePendingSessionUpdates']> = []
      let parsed: ReturnType<typeof AcpNewSessionResultSchema.safeParse>
      try {
        raw = await conn.rpc.request(
          ACP_AGENT_METHODS.sessionNew,
          { cwd: tmpdir(), mcpServers: [] },
          { timeoutMs: ACP_PROBE_SESSION_TIMEOUT_MS }
        )
        parsed = AcpNewSessionResultSchema.safeParse(raw)
        if (parsed.success) earlyUpdates = conn.takePendingSessionUpdates(parsed.data.sessionId)
      } finally {
        endPending()
      }
      if (!parsed.success) {
        throw new AcpModelProbeFailure({ code: 'protocol_error', message: 'session/new returned an unrecognized result' })
      }
      const hydrated = mergeEarlyAcpSessionUpdates(parsed.data, earlyUpdates)
      const session = { ...hydrated, models: parseAcpLegacyModels(hydrated.models) }
      const initial = acpModelCatalog({ harnessId: definition.id, ...hydrated })
      const defaultModel = initial.modelInfo.find((entry) => entry.isDefault)?.id
      const off = conn.subscribeSession(session.sessionId, { onUpdate: (update) => {
        if (update.sessionUpdate === 'config_option_update') {
          session.configOptions = (update as { configOptions: AcpConfigOption[] }).configOptions
        }
      } })
      try {
        if (selectedModel) await applyAcpSessionModel(conn, session, selectedModel)
        const catalog = !selectedModel && providerModule(definition.id)?.acp?.probeAllModelEfforts
          ? await probeAllSessionModelEfforts(conn, session, definition.id, parsed.data.models, initial, defaultModel)
          : acpModelCatalog({ harnessId: definition.id, configOptions: session.configOptions,
              models: session.models ? { ...(parsed.data.models as object), currentModelId: session.models.currentModelId } : parsed.data.models,
              defaultModel })
        attachNativeAgents(definition, catalog, hydrated)
        const settings = acpSessionSettings(session.configOptions, definition.acpPermission?.configOptionId)
        // A background lookup returns only once its process is gone, so the
        // next Agent in its queue never overlaps this one.
        await lease.release(true, keepWarm)
        return settings.length ? { ...catalog, settings } : catalog
      } finally { off() }
    } catch (error) {
      // A failed lookup never leaves a possibly wedged process in the pool.
      const closing = lease.release(false)
      if (!keepWarm) await closing
      throw error
    }
  }

  private async acquire(definition: HarnessDefinition): Promise<{ conn: AcpConnection; release(healthy: boolean, keepWarm?: boolean): Promise<void> }> {
    this.shutdown.signal.throwIfAborted()
    // Model details share the base process, but never across an explicit refresh.
    const key = this.cacheKey(definition)
    let entry = this.connections.get(key)
    if (entry?.conn.closed) { this.drop(key, entry); entry = undefined }
    if (!entry) {
      let pending = this.connecting.get(key)
      if (!pending) {
        pending = this.connect(definition).then(async (conn) => {
          if (this.shutdown.signal.aborted || this.cacheKey(definition) !== key) {
            await conn.close().catch(() => undefined)
            throw new AcpModelProbeFailure({ code: 'unavailable' })
          }
          const created: PooledProbe = { conn, users: 0 }
          this.connections.set(key, created)
          conn.onExit(() => this.drop(key, created))
          return created
        }).finally(() => this.connecting.delete(key))
        this.connecting.set(key, pending)
      }
      entry = await pending
    }
    const leased = entry
    leased.users += 1
    if (leased.timer) { clearTimeout(leased.timer); leased.timer = undefined }
    let released = false
    return { conn: leased.conn, release: async (healthy, keepWarm = true) => {
      if (released) return
      released = true
      leased.users -= 1
      // Another lookup still using the process keeps it; the last one decides.
      if (!healthy || (leased.users === 0 && (!keepWarm || this.cacheKey(definition) !== key))) return this.drop(key, leased)
      if (leased.users === 0 && this.connections.get(key) === leased) {
        leased.timer = setTimeout(() => this.drop(key, leased), this.deps.idleMs ?? ACP_PROBE_IDLE_MS)
        leased.timer.unref?.()
      }
    } }
  }

  private async connect(definition: HarnessDefinition): Promise<AcpConnection> {
    const command =
      this.deps.binaryPath?.(definition.id) ?? definition.launch?.command ?? ''
    if (!command) throw new AcpModelProbeFailure({ code: 'spawn_failed', message: 'No launch command is configured' })
    const secretEnv = await resolveHarnessSecretEnv(
      definition,
      this.deps.resolveSecretEnv
    )
    const { signal } = this.shutdown
    const process = await startAcpProcess({
      signal,
      harnessId: definition.id,
      command,
      args: definition.launch?.args ?? [],
      // Same proxy fill as turns and readiness: a Dock-launched app has no
      // shell proxy variables, but the agent still needs its backend.
      env: nativeAgentLaunchEnv(definition, secretEnv),
      secretEnv,
      // Probes use the CLI's existing login. Only session/new can establish
      // that authentication is required; advertised authMethods cannot.
      cwd: tmpdir(),
      spawn: this.deps.spawn
    })
    const conn = AcpConnection.start({ process, identity: 'probe' })
    // Fail-closed mediation host: any fs/terminal/permission request the agent
    // issues during session/new gets a sessionUnavailable error.
    new AcpClientHost().attach(conn)
    const cancel = () => { void conn.close().catch(() => undefined) }
    signal.addEventListener('abort', cancel, { once: true })
    try {
      signal.throwIfAborted()
      await conn.initialize({ fileWrites: definition.acpClientWrites !== false })
      return conn
    } catch (error) {
      await conn.close().catch(() => undefined)
      throw error
    } finally {
      signal.removeEventListener('abort', cancel)
    }
  }

  private drop(key: string, entry: PooledProbe): Promise<void> {
    if (this.connections.get(key) === entry) this.connections.delete(key)
    if (entry.timer) clearTimeout(entry.timer)
    return entry.conn.close().catch(() => undefined)
  }

  private store(key: string, catalog: HarnessModelCatalog, ttlMs: number): void {
    if (this.cache.size >= 32) this.cache.delete(this.cache.keys().next().value!)
    this.cache.set(key, { fetchedAt: this.nowMs(), expiresAt: this.nowMs() + ttlMs, catalog })
  }

  /** 30s, 60s, 120s ... capped, so a broken binary is not respawned by every list refresh. */
  private failureBackoffMs(key: string): number {
    const count = (this.failures.get(key) ?? 0) + 1
    if (this.failures.size >= 32 && !this.failures.has(key)) this.failures.delete(this.failures.keys().next().value!)
    this.failures.set(key, count)
    return Math.min(ACP_MODEL_PROBE_FAILURE_CACHE_MS * 2 ** Math.min(count - 1, 10), ACP_MODEL_PROBE_FAILURE_CACHE_MAX_MS)
  }

  private bump(id: string): void { this.generations.set(id, (this.generations.get(id) ?? 0) + 1) }

  private cacheKey(definition: HarnessDefinition, selectedModel?: string): string {
    return JSON.stringify({
      id: definition.id,
      generation: this.generations.get(definition.id) ?? 0,
      identity: this.identityKey(definition, selectedModel)
    })
  }

  private identityKey(definition: HarnessDefinition, selectedModel?: string): string {
    return JSON.stringify({
      id: definition.id,
      binary: harnessExecutableIdentity(this.deps.binaryPath?.(definition.id) ?? definition.launch?.command),
      ...(selectedModel ? { selectedModel } : {}),
      command: this.deps.binaryPath?.(definition.id) ?? definition.launch?.command,
      args: definition.launch?.args,
      env: definition.launch?.env
    })
  }

  private log(line: string): void {
    if (this.deps.log) this.deps.log(line)
    else globalThis.process.stderr.write(`${line}\n`)
  }

  private nowMs(): number {
    return this.deps.nowMs?.() ?? Date.now()
  }
}

const ACP_EAGER_EFFORT_PROBE_LIMIT = 24

function acpCatalogHasAllModelEfforts(definition: Pick<HarnessDefinition, 'id'>, catalog: HarnessModelCatalog | undefined): boolean {
  if (!catalog || catalog.error || !catalog.models.length) return true
  if (!providerModule(definition.id)?.acp?.probeAllModelEfforts) return true
  return catalog.models.every((id) => catalog.modelInfo.find((entry) => entry.id === id)?.reasoningEfforts !== undefined)
}

function mergeCatalogModelEfforts(
  catalog: HarnessModelCatalog,
  previous: readonly HarnessModelInfo[] | undefined
): HarnessModelCatalog {
  if (!previous?.length) return catalog
  let changed = false
  const modelInfo = catalog.modelInfo.map((entry) => {
    if (entry.reasoningEfforts !== undefined) return entry
    const old = previous.find((item) => item.id === entry.id)
    if (old?.reasoningEfforts === undefined) return entry
    changed = true
    return {
      ...entry,
      reasoningEfforts: old.reasoningEfforts,
      ...(old.defaultReasoningEffort !== undefined ? { defaultReasoningEffort: old.defaultReasoningEffort } : {})
    }
  })
  return changed ? { ...catalog, modelInfo } : catalog
}

async function probeAllSessionModelEfforts(
  conn: AcpConnection,
  session: { sessionId: string; models?: AcpLegacyModels; configOptions?: AcpConfigOption[] | null },
  harnessId: string,
  rawModels: unknown,
  initial: HarnessModelCatalog,
  defaultModel: string | undefined
): Promise<HarnessModelCatalog> {
  const unprobed = initial.modelInfo
    .filter((entry) => entry.reasoningEfforts === undefined)
    .slice(0, ACP_EAGER_EFFORT_PROBE_LIMIT)
  if (!unprobed.length) return initial
  const learned = new Map<string, Pick<HarnessModelInfo, 'reasoningEfforts' | 'defaultReasoningEffort'>>()
  let switched = false
  for (const entry of unprobed) {
    try {
      await applyAcpSessionModel(conn, session, entry.id)
      switched = true
      const step = acpModelCatalog({
        harnessId,
        configOptions: session.configOptions,
        models: session.models ? { ...(rawModels as object), currentModelId: session.models.currentModelId } : rawModels,
        defaultModel
      })
      const detail = step.modelInfo.find((item) => item.id === entry.id)
      if (detail?.reasoningEfforts !== undefined) {
        learned.set(entry.id, {
          reasoningEfforts: detail.reasoningEfforts,
          ...(detail.defaultReasoningEffort !== undefined ? { defaultReasoningEffort: detail.defaultReasoningEffort } : {})
        })
      }
    } catch (error) {
      if (conn.closed || !(error instanceof AcpError)) break
    }
  }
  // Engines such as `agy` persist the session's model into user settings; restore the initial pick.
  if (switched && defaultModel && !conn.closed) {
    await applyAcpSessionModel(conn, session, defaultModel).catch(() => undefined)
  }
  return {
    ...initial,
    modelInfo: initial.modelInfo.map((entry) => {
      const detail = learned.get(entry.id)
      if (!detail || entry.reasoningEfforts !== undefined) return entry
      return {
        ...entry,
        reasoningEfforts: detail.reasoningEfforts,
        ...(detail.defaultReasoningEffort !== undefined ? { defaultReasoningEffort: detail.defaultReasoningEffort } : {})
      }
    })
  }
}

function harnessOfKey(key: string): string {
  try { return String((JSON.parse(key) as { id?: unknown }).id ?? '') } catch { return '' }
}
