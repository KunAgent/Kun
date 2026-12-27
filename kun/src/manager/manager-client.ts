import { ServiceManagerUnavailableError } from './manager-resolution-error.js'
import type { EnsureServiceManagerInput, LegacyRuntimeHandoverStatus } from './manager-startup-options.js'
export type { EnsureServiceManagerInput, LegacyRuntimeHandoverStatus } from './manager-startup-options.js'
import { ServiceManagerHttpError, ServiceManagerTransportError } from './usage-errors.js'
import { ManagerRuntimeSlotBusyError } from './manager-runtime-heartbeat-request.js'
export { ManagerRuntimeSlotBusyError, heartbeatRuntimeWithManager } from './manager-runtime-heartbeat-request.js'
import { restoreManagerMemoryError } from './manager-memory-errors.js'
import { z } from 'zod'
import {
  RuntimeFlavorSchema,
  RuntimeRegistrationSchema,
  ThreadExecutionLeaseSchema,
  type RuntimeFlavor,
  type RuntimeRegistration,
  type ThreadExecutionLease
} from '../contracts/runtime-flavor.js'
import { GraphRunConflictError } from '../graph/graph-run-store.js'
import { isLoopbackHost } from '../server/loopback-host.js'
import {
  readRuntimeDiscovery,
  removeRuntimeDiscovery,
  type RuntimeDiscoveryRecord
} from '../server/runtime-discovery.js'
import {
  KUN_MANAGER_PROTOCOL_VERSION,
  defaultKunControlDir,
  defaultProductionSettingsPath,
  readManagerHandoffDiscoveryStrict,
  removeManagerDiscovery,
  withManagerStartLock,
  type ManagerDiscoveryRecord
} from './manager-discovery.js'
import { sameCanonicalPath } from './canonical-path.js'
import { withRuntimeDataDirAncillaryWriter } from '../server/runtime-data-dir-lease.js'
import { ManagerResourceLeaseSchema, RESOURCE_LEASE_TICK_MS, type ManagerResourceFence } from './resource-lease-state.js'
import type { ManagerRequestOptions } from './manager-client-support.js'
import { terminateSpawnedRuntime } from '../cli/shared-runtime-launch.js'
import {
  inspectServiceManager
} from './manager-resolution.js'
import {
  launchServiceManagerProcess
} from './manager-launch.js'
export {
  resolveServiceManager,
  resolveServiceManagerForMigration
} from './manager-resolution.js'
const START_TIMEOUT_MS = 30_000
const POLL_MS = 100
const LEGACY_HANDOVER_TIMEOUT_MS = 5 * 60_000
export type ServiceManagerConnection = {
  discovery: ManagerDiscoveryRecord
}
export { ManagerThreadExecutionLeaseClient } from './manager-thread-execution-lease-client.js'

export class ManagerRevisionConflictError extends Error {
  constructor(readonly currentRevision: number) {
    super(`shared document changed concurrently; current revision is ${currentRevision}`)
    this.name = 'ManagerRevisionConflictError'
  }
}

export class ManagerRevisionedDocumentClient {
  constructor(
    private readonly manager: ServiceManagerConnection,
    private readonly key: 'settings' | 'client-state'
  ) {}

  async read(): Promise<{ revision: number; value: string | null; etag?: string }> {
    const snapshot = await this.readIfChanged()
    if ('unchanged' in snapshot) throw new Error('unconditional document read returned no value')
    return snapshot
  }

  /**
   * Conditional read for pollers. With `ifNoneMatch` set to the etag from a
   * previous read, an unchanged document comes back as `{ unchanged: true }`
   * instead of its full text. Managers that predate etags ignore the query and
   * always return the value, which callers handle the same as a change.
   */
  async readIfChanged(ifNoneMatch?: string): Promise<
    | { revision: number; value: string | null; etag?: string }
    | { revision: number; etag: string; unchanged: true }
  > {
    const query = ifNoneMatch ? `?ifNoneMatch=${encodeURIComponent(ifNoneMatch)}` : ''
    const body = await requestManagerJson(this.manager, `/v1/documents/${this.key}${query}`, {})
    const snapshot = z.object({
      snapshot: z.union([
        z.object({
          revision: z.number().int().nonnegative(),
          etag: z.string().min(1),
          unchanged: z.literal(true)
        }),
        z.object({
          revision: z.number().int().nonnegative(),
          value: z.string().nullable(),
          etag: z.string().min(1).optional()
        })
      ])
    }).parse(body).snapshot
    if ('unchanged' in snapshot) return snapshot
    return {
      revision: snapshot.revision,
      value: snapshot.value,
      ...(snapshot.etag ? { etag: snapshot.etag } : {})
    }
  }

  async write(expectedRevision: number, value: string): Promise<{ revision: number; value: string }> {
    const response = await requestManagerResponse(this.manager, `/v1/documents/${this.key}`, {
      method: 'PUT',
      body: { expectedRevision, value }
    })
    if (response.status === 409) {
      const conflict = z.object({ currentRevision: z.number().int().nonnegative() })
        .safeParse(await response.json().catch(() => null))
      if (conflict.success) throw new ManagerRevisionConflictError(conflict.data.currentRevision)
    }
    return z.object({
      snapshot: z.object({
        revision: z.number().int().nonnegative(),
        value: z.string()
      })
    }).parse(await requireManagerJson(response)).snapshot
  }
}

export class ManagerResourceLeaseClient {
  private readonly resources = new Map<string, ResourceLeaseState>()

  constructor(
    private readonly manager: ServiceManagerConnection,
    private readonly flavor: RuntimeFlavor,
    private readonly instanceId: string
  ) {}

  getFence(resource: string): ManagerResourceFence | undefined {
    const state = this.resources.get(resource)
    return state?.held && state.fence && state.expiresAt > Date.now() && state.discovery === this.manager.discovery
      ? { ...state.fence } : undefined
  }

  async maintain(input: {
    resource: string
    onAcquired: () => void | Promise<void>
    onLost: () => void | Promise<void>
  }): Promise<boolean> {
    if (this.resources.has(input.resource)) throw new Error(`resource lease already maintained: ${input.resource}`)
    this.resources.set(input.resource, {
      held: false,
      expiresAt: 0,
      generation: 0,
      inFlight: false,
      ...input
    })
    await this.tick(input.resource)
    return Boolean(this.getFence(input.resource))
  }

  async shutdown(): Promise<void> {
    const resources = [...this.resources.entries()]
    this.resources.clear()
    await Promise.all(resources.map(async ([resource, state]) => {
      state.generation += 1
      if (state.timer) clearTimeout(state.timer)
      if (state.held && state.fence && state.discovery === this.manager.discovery) {
        await this.release(resource, state.fence).catch(() => undefined)
      }
    }))
  }

  private async tick(resource: string): Promise<void> {
    const state = this.resources.get(resource)
    if (!state || state.inFlight) return
    const generation = ++state.generation
    const fence = state.fence
    const discovery = this.manager.discovery
    state.inFlight = true
    try {
      const remaining = state.expiresAt - Date.now()
      if (fence && (remaining <= 0 || state.discovery !== discovery)) {
        await this.lose(state)
        return
      }
      const endpoint = fence ? 'renew' : 'acquire'
      const body = await requestManagerJson(
        { discovery },
        `/v1/leases/resources/${encodeURIComponent(resource)}/${endpoint}`,
        {
          method: 'POST',
          // A renewal is conditional on the exact same owner and token. Never
          // replay acquisition or follow a manager rebind on a retry.
          ...(fence ? { retrySafe: true, timeoutMs: Math.min(5_000, remaining) } : {}),
          body: fence ?? { ownerFlavor: this.flavor, ownerInstanceId: this.instanceId }
        }
      )
      if (!this.isCurrent(resource, state, generation)) return
      const parsed = fence
        ? z.object({ lease: ManagerResourceLeaseSchema }).parse(body)
        : z.object({ acquired: z.boolean(), lease: ManagerResourceLeaseSchema }).parse(body)
      if ('acquired' in parsed && !parsed.acquired) return
      const { lease } = parsed
      const expiresAt = Date.parse(lease.expiresAt)
      if (this.manager.discovery !== discovery || lease.resource !== resource ||
        lease.ownerFlavor !== this.flavor || lease.ownerInstanceId !== this.instanceId ||
        !(expiresAt > Date.now()) || (fence && (lease.fencingToken !== fence.fencingToken || state.expiresAt <= Date.now()))) {
        await this.lose(state)
        return
      }
      state.discovery = discovery
      state.fence = fenceOf(lease)
      state.expiresAt = expiresAt
      if (!state.held) {
        state.held = true
        await state.onAcquired()
        if (this.isCurrent(resource, state, generation) && !this.getFence(resource)) await this.lose(state)
      }
    } catch (error) {
      if (!this.isCurrent(resource, state, generation)) return
      // A transport outage is not evidence of revocation. It also grants no
      // extra time: only a validated renewal can move the local deadline.
      if (fence && this.getFence(resource) && (error instanceof ServiceManagerTransportError ||
        (error instanceof ServiceManagerHttpError && [502, 503, 504].includes(error.status)))) return
      await this.lose(state)
    } finally {
      state.inFlight = false
      if (this.isCurrent(resource, state, generation)) this.scheduleTick(resource, state)
    }
  }

  private async lose(state: ResourceLeaseState): Promise<void> {
    if (!state.held) return
    state.held = false
    state.fence = undefined
    state.expiresAt = 0
    await state.onLost()
  }

  private isCurrent(resource: string, state: ResourceLeaseState, generation: number): boolean {
    return this.resources.get(resource) === state && state.generation === generation
  }

  private scheduleTick(resource: string, state: ResourceLeaseState): void {
    if (state.timer) clearTimeout(state.timer)
    const delayMs = state.held ? Math.min(RESOURCE_LEASE_TICK_MS, Math.max(0, state.expiresAt - Date.now()))
      : RESOURCE_LEASE_TICK_MS
    state.timer = setTimeout(() => {
      void this.tick(resource).catch(() => console.error('Resource lease lifecycle callback failed'))
    }, delayMs)
    state.timer.unref?.()
  }

  private async release(resource: string, fence: ManagerResourceFence): Promise<void> {
    await requestManagerJson(
      this.manager,
      `/v1/leases/resources/${encodeURIComponent(resource)}/release`,
      {
        method: 'POST',
        body: fence
      }
    )
  }
}

type ResourceLeaseState = {
  held: boolean
  expiresAt: number
  discovery?: ManagerDiscoveryRecord
  fence?: ManagerResourceFence
  timer?: ReturnType<typeof setTimeout>
  generation: number
  inFlight: boolean
  onAcquired: () => void | Promise<void>
  onLost: () => void | Promise<void>
}

function fenceOf(lease: z.infer<typeof ManagerResourceLeaseSchema>): ManagerResourceFence {
  return {
    resource: lease.resource,
    ownerFlavor: lease.ownerFlavor,
    ownerInstanceId: lease.ownerInstanceId,
    fencingToken: lease.fencingToken
  }
}

export async function ensureServiceManager(
  input: EnsureServiceManagerInput
): Promise<ServiceManagerConnection> {
  const controlDir = input.controlDir ?? defaultKunControlDir()
  const settingsPath = input.settingsPath ?? defaultProductionSettingsPath()
  const fetchImpl = input.fetch ?? fetch
  const inspected = await inspectServiceManager(controlDir, fetchImpl, {
    attempts: 3,
    deadline: Date.now() + (input.timeoutMs ?? START_TIMEOUT_MS)
  })
  if (inspected.state === 'ready') {
    if (!managerOwnsPaths(inspected.discovery, input.dataDir, settingsPath)) {
      throw new Error(
        'Kun Service Manager owns a different canonical data or settings path'
      )
    }
    return { discovery: inspected.discovery }
  }
  if (inspected.state === 'unavailable') throw inspected.error
  assertManagerBootstrapAllowed(input)
  return withManagerStartLock(
    controlDir,
    () => ensureServiceManagerWithStartLockHeld(input)
  )
}

/** Caller must already hold withManagerStartLock for this control directory. */
export async function ensureServiceManagerWithStartLockHeld(
  input: EnsureServiceManagerInput
): Promise<ServiceManagerConnection> {
  const controlDir = input.controlDir ?? defaultKunControlDir()
  const settingsPath = input.settingsPath ?? defaultProductionSettingsPath()
  const fetchImpl = input.fetch ?? fetch
  const deadline = Date.now() + (input.timeoutMs ?? START_TIMEOUT_MS)
  const inspected = await inspectServiceManager(controlDir, fetchImpl, { attempts: 3, deadline })
  if (inspected.state === 'unavailable') throw inspected.error
  const elected = inspected.state === 'ready' ? { discovery: inspected.discovery } : null
  if (elected) {
    if (!managerOwnsPaths(elected.discovery, input.dataDir, settingsPath)) {
      throw new Error('Kun Service Manager owns a different canonical data or settings path')
    }
    return elected
  }
  assertManagerBootstrapAllowed(input)
  const stale = await readManagerHandoffDiscoveryStrict(controlDir)
  if (stale && !processIsAlive(stale.pid)) {
    await removeManagerDiscovery(controlDir, stale.instanceId)
  } else if (stale) {
    throw new ServiceManagerUnavailableError('identity_mismatch', stale.pid, stale.instanceId)
  }
  // The Manager owns the canonical data plane for both flavor slots. Even
  // an explicitly allowed source-DV bootstrap must drain a pre-manager
  // production writer before opening shared stores; otherwise the DV
  // Runtime and legacy production Runtime can concurrently mutate JSONL.
  const handoverStartedAt = Date.now()
  await handoverLegacyProductionRuntime({
    dataDir: input.dataDir,
    fetch: fetchImpl,
    timeoutMs: Math.max(input.timeoutMs ?? START_TIMEOUT_MS, LEGACY_HANDOVER_TIMEOUT_MS),
    ...(input.onLegacyHandoverStatus ? { onStatus: input.onLegacyHandoverStatus } : {})
  })
  // Legacy active-work draining has its own budget; only discovery and bootstrap share this one.
  const readyDeadline = deadline + (Date.now() - handoverStartedAt)
  const { child, logPath } = await launchServiceManagerProcess({
    controlDir,
    dataDir: input.dataDir,
    settingsPath,
    ...(input.buildId ? { buildId: input.buildId } : {}),
    ...(input.launch ? { launch: input.launch } : {}),
    ...(input.nodeBackendLaunch ? { nodeBackendLaunch: input.nodeBackendLaunch } : {})
  })
  let spawnError: Error | undefined
  child.on('error', (error) => { spawnError = error })
  try {
    while (Date.now() < readyDeadline) {
      const inspected = await inspectServiceManager(controlDir, fetchImpl, { deadline: readyDeadline })
      if (inspected.state === 'ready') return { discovery: inspected.discovery }
      if (spawnError || child.exitCode !== null || child.signalCode !== null) break
      await delay(POLL_MS)
    }
    throw spawnError ?? new Error(`Kun Service Manager did not become ready; inspect ${logPath}`)
  } catch (error) {
    await terminateSpawnedRuntime(child)
    throw error
  }
}

function assertManagerBootstrapAllowed(input: EnsureServiceManagerInput): void {
  if (input.flavor === 'development' && !input.allowDevelopmentBootstrap) {
    throw new Error(
      'kun-dv requires the compatible Kun Service Manager installed by the production application; start or update Kun first'
    )
  }
}

function managerOwnsPaths(
  discovery: ManagerDiscoveryRecord,
  dataDir: string,
  settingsPath: string
): boolean {
  return sameCanonicalPath(discovery.dataDir, dataDir) &&
    sameCanonicalPath(discovery.settingsPath, settingsPath)
}

/**
 * A pre-manager runtime owns the canonical JSONL files directly. The manager
 * must never open those stores concurrently. Manager-aware runtimes advertise
 * their protocol in the authenticated info response and can remain alive
 * while a crashed manager is restarted; older direct writers are drained and
 * stopped before manager storage is composed.
 */
async function handoverLegacyProductionRuntime(input: {
  dataDir: string
  fetch: typeof fetch
  timeoutMs: number
  onStatus?: (status: LegacyRuntimeHandoverStatus) => void
}): Promise<void> {
  const discovery = await readRuntimeDiscovery(input.dataDir, 'production').catch(() => null)
  if (!discovery) {
    input.onStatus?.({ kind: 'idle' })
    return
  }
  if (!processIsAlive(discovery.pid)) {
    await removeLegacyProductionRuntimeDiscovery(input.dataDir, discovery.instanceId)
    input.onStatus?.({ kind: 'released' })
    return
  }
  const deadline = Date.now() + input.timeoutMs
  for (;;) {
    const probe = await probeLegacyHandoverRuntime(discovery, input.fetch)
    if (!probe) {
      if (!processIsAlive(discovery.pid)) {
        await removeLegacyProductionRuntimeDiscovery(input.dataDir, discovery.instanceId)
        return
      }
      throw new Error(
        `Existing Kun runtime process ${discovery.pid} is alive but cannot be verified; ` +
        'the Service Manager will not open shared data until that process exits'
      )
    }
    if (probe.managerProtocolVersion === KUN_MANAGER_PROTOCOL_VERSION) {
      input.onStatus?.({ kind: 'released' })
      return
    }
    if (probe.activeTurnCount !== undefined && probe.activeTurnCount > 0) {
      input.onStatus?.({ kind: 'waiting', activeTurnCount: probe.activeTurnCount })
      if (Date.now() >= deadline) {
        throw new Error(
          'Timed out waiting for the legacy production Runtime to finish its active turn; ' +
          'DV remains disabled until the production Runtime can be handed over safely'
        )
      }
      await delay(500)
      continue
    }
    input.onStatus?.({ kind: 'shutdown-requested' })
    const response = await input.fetch(`${discovery.baseUrl.replace(/\/$/u, '')}/v1/runtime/shutdown`, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${discovery.runtimeToken}`,
        'content-type': 'application/json'
      },
      body: JSON.stringify({ instanceId: discovery.instanceId }),
      signal: AbortSignal.timeout(5_000)
    })
    if (!response.ok) {
      throw new Error(`Legacy Kun runtime handover failed with HTTP ${response.status}`)
    }
    while (Date.now() < deadline) {
      if (!processIsAlive(discovery.pid)) {
        await removeLegacyProductionRuntimeDiscovery(input.dataDir, discovery.instanceId)
        return
      }
      await delay(POLL_MS)
    }
    throw new Error('Timed out waiting for the legacy production Runtime to release shared data')
  }
}

async function removeLegacyProductionRuntimeDiscovery(
  dataDir: string,
  instanceId: string
): Promise<boolean> {
  return withRuntimeDataDirAncillaryWriter(
    dataDir,
    () => removeRuntimeDiscovery(dataDir, instanceId, 'production').catch(() => false)
  )
}

async function probeLegacyHandoverRuntime(
  discovery: RuntimeDiscoveryRecord,
  fetchImpl: typeof fetch
): Promise<{ activeTurnCount?: number; managerProtocolVersion?: number } | null> {
  if (!safeRuntimeDiscovery(discovery)) return null
  try {
    const response = await fetchImpl(`${discovery.baseUrl.replace(/\/$/u, '')}/v1/runtime/info`, {
      headers: discovery.runtimeToken
        ? { authorization: `Bearer ${discovery.runtimeToken}` }
        : {},
      signal: AbortSignal.timeout(2_000)
    })
    if (!response.ok) return null
    const body = z.object({
      instanceId: z.string(),
      pid: z.number().int().positive().optional(),
      startedAt: z.string()
    }).passthrough().safeParse(await response.json())
    if (!body.success ||
      body.data.instanceId !== discovery.instanceId ||
      body.data.startedAt !== discovery.startedAt ||
      (body.data.pid !== undefined && body.data.pid !== discovery.pid)) return null
    const activeTurnCount = parseNonnegativeHeader(response.headers.get('x-kun-active-turn-count'))
    const managerProtocolVersion = parseNonnegativeHeader(
      response.headers.get('x-kun-manager-protocol-version')
    )
    return {
      ...(activeTurnCount !== undefined ? { activeTurnCount } : {}),
      ...(managerProtocolVersion !== undefined ? { managerProtocolVersion } : {})
    }
  } catch {
    return null
  }
}

function safeRuntimeDiscovery(record: RuntimeDiscoveryRecord): boolean {
  try {
    const url = new URL(record.baseUrl)
    return url.protocol === 'http:' &&
      isLoopbackHost(url.hostname) &&
      isLoopbackHost(record.host) &&
      Number(url.port || '80') === record.port &&
      url.username === '' &&
      url.password === ''
  } catch {
    return false
  }
}

function parseNonnegativeHeader(value: string | null): number | undefined {
  if (!value || !/^\d+$/u.test(value)) return undefined
  const parsed = Number(value)
  return Number.isSafeInteger(parsed) ? parsed : undefined
}

export async function registerRuntimeWithManager(input: {
  manager: ServiceManagerConnection
  registration: RuntimeRegistration
  fetch?: typeof fetch
  signal?: AbortSignal
}): Promise<RuntimeRegistration> {
  const response = await requestManagerResponse(input.manager, `/v1/runtimes/${input.registration.flavor}/register`, {
    method: 'PUT',
    body: { ...input.registration, ...(input.manager.discovery.appOwner ? { appOwner: input.manager.discovery.appOwner } : {}) },
    fetch: input.fetch,
    signal: input.signal
  })
  if (response.status === 409) {
    const conflict = z.object({
      code: z.literal('runtime_slot_busy'),
      owner: RuntimeRegistrationSchema
    }).safeParse(await response.json().catch(() => null))
    if (conflict.success) throw new ManagerRuntimeSlotBusyError(conflict.data.owner)
  }
  const parsed = z.object({ registration: RuntimeRegistrationSchema }).parse(
    await requireManagerJson(response)
  )
  return parsed.registration
}

export async function unregisterRuntimeWithManager(input: {
  manager: ServiceManagerConnection
  flavor: RuntimeFlavor
  instanceId: string
  fetch?: typeof fetch
}): Promise<boolean> {
  const response = await requestManagerResponse(
    input.manager,
    `/v1/runtimes/${input.flavor}/${encodeURIComponent(input.instanceId)}`,
    {
      method: 'DELETE',
      fetch: input.fetch
    }
  )
  return z.object({ removed: z.boolean() }).parse(
    await requireManagerJson(response)
  ).removed
}

export async function readManagerRuntime(
  manager: ServiceManagerConnection,
  flavor: RuntimeFlavor,
  fetchImpl: typeof fetch = fetch,
  signal?: AbortSignal
): Promise<RuntimeRegistration | null> {
  const parsedFlavor = RuntimeFlavorSchema.parse(flavor)
  const response = await requestManagerJson(manager, `/v1/runtimes/${parsedFlavor}`, {
    fetch: fetchImpl,
    ...(signal ? { signal } : {})
  })
  return z.object({ registration: RuntimeRegistrationSchema.nullable() }).parse(response).registration
}

export async function forwardRequestToExecutionOwner(input: {
  manager: ServiceManagerConnection
  currentInstanceId: string
  request: Request
  threadId?: string
  control?: { kind: 'approval' | 'user-input'; id: string }
}): Promise<Response | null> {
  let lease: ThreadExecutionLease | null = null
  let registration: RuntimeRegistration | null = null
  if (input.threadId) {
    const owner = await requestManagerJson(
      input.manager,
      `/v1/leases/threads/${encodeURIComponent(input.threadId)}`,
      { signal: input.request.signal }
    )
    lease = z.object({ lease: ThreadExecutionLeaseSchema.nullable() }).parse(owner).lease
    if (lease) {
      registration = await readManagerRuntime(
        input.manager,
        lease.ownerFlavor,
        fetch,
        input.request.signal
      )
    }
  } else if (input.control) {
    const owner = await requestManagerJson(
      input.manager,
      `/v1/controls/${input.control.kind}/${encodeURIComponent(input.control.id)}/owner`,
      {}
    )
    const parsed = z.object({
      threadId: z.string().nullable(),
      lease: ThreadExecutionLeaseSchema.nullable(),
      registration: RuntimeRegistrationSchema.nullable()
    }).parse(owner)
    lease = parsed.lease
    registration = parsed.registration
  }
  if (!lease || lease.ownerInstanceId === input.currentInstanceId) return null
  if (!registration || registration.instanceId !== lease.ownerInstanceId) {
    throw new Error('thread execution owner is unavailable')
  }
  const sourceUrl = new URL(input.request.url)
  const targetUrl = new URL(`${sourceUrl.pathname}${sourceUrl.search}`, registration.baseUrl)
  const headers = new Headers(input.request.headers)
  headers.set('authorization', `Bearer ${registration.runtimeToken}`)
  headers.delete('host')
  headers.delete('content-length')
  const method = input.request.method.toUpperCase()
  const body = method === 'GET' || method === 'HEAD'
    ? undefined
    : await input.request.arrayBuffer()
  return fetch(targetUrl, {
    method,
    headers,
    ...(body === undefined ? {} : { body }),
    redirect: 'manual',
    signal: input.request.signal
  })
}

import {
  delay,
  processIsAlive,
  requestManagerResponse,
  requireManagerJson,
  requestManagerJson as requestManagerJsonWithRetry
} from './manager-client-support.js'
export {
  defaultManagerControlDirForTests,
  requestManagerResponse
} from './manager-client-support.js'

export async function requestManagerJson(
  manager: ServiceManagerConnection,
  path: string,
  options: ManagerRequestOptions
): Promise<unknown> {
  try {
    return await requestManagerJsonWithRetry(manager, path, options)
  } catch (error) {
    const memoryError = restoreManagerMemoryError(error)
    if (memoryError) throw memoryError
    if (error instanceof ServiceManagerHttpError && error.status === 409) {
      let body: unknown
      try { body = JSON.parse(error.detail) } catch { body = null }
      const parsed = z.object({ code: z.literal('graph_run_conflict'), message: z.string() }).safeParse(body)
      if (parsed.success) throw new GraphRunConflictError(parsed.data.message)
    }
    throw error
  }
}
