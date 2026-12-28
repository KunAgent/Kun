import { homedir } from 'node:os'
import { join } from 'node:path'
import process from 'node:process'
import { parseServeOptionsSafe } from './serve.js'
import { startKunServe, type KunServeHandle } from '../server/runtime-factory.js'
import { readRuntimeBuildIdForEntry } from '../server/runtime-build-identity.js'
import { RuntimeBuildIdSchema } from '../contracts/runtime-info.js'
import { RuntimeFlavorSchema } from '../contracts/runtime-flavor.js'
import {
  KUN_APP_SESSION_OWNER_ENV,
  KUN_APP_SESSION_RESERVATION_ENV
} from '../contracts/app-session-owner.js'
import {
  KUN_RUNTIME_CLIENT_OWNER_KIND_ENV,
  RuntimeClientOwnerKindSchema
} from '../contracts/runtime-owner.js'
import { defaultKunControlDir } from '../manager/manager-discovery.js'
import {
  registerRuntimeWithManager,
  unregisterRuntimeWithManager,
  type ServiceManagerConnection
} from '../manager/manager-client.js'
import { bindRuntimeManagerDataPlane } from '../manager/owned-manager-binding.js'
import { runtimeDiscoveryDirectory } from './shared-runtime.js'
import { runtimeBuildIdForFlavor } from './runtime-flavor.js'
import {
  startRuntimeManagerHeartbeat,
  type ManagerOwnershipLostReason,
  type RuntimeManagerHeartbeat
} from './runtime-manager-heartbeat.js'
import { resolveInProcessManager } from '../manager/in-process-manager-transport.js'
import type { ServeShutdownReason } from './serve-shutdown.js'

const HOSTED_SHUTDOWN_TIMEOUT_MS = 10_000
const SELF_VERIFY_TIMEOUT_MS = 5_000
const SELF_VERIFY_POLL_MS = 100

export type HostedRuntimeStartupInfo = {
  service: 'kun'
  mode: 'serve'
  host: string
  port: number
  configPath?: string
  dataDir: string
  model?: string
  approvalPolicy?: string
  sandboxMode?: string
  approvalReviewer?: string
  insecure?: boolean
  instanceId: string
  buildId?: string
  startedAt: string
  pid?: number
  message: string
}

export type HostedRuntimeHandle = {
  startupInfo: HostedRuntimeStartupInfo
  stop(timeoutMs?: number): Promise<void>
}

const PROTECTED_MANAGER_ENV_KEYS = new Set([
  'KUN_PROCESS_STACK_OWNER_PID',
  'KUN_PROCESS_STACK_OWNER_BIRTH',
  'KUN_OWNED_PROCESS_GUARD_BIN',
  KUN_APP_SESSION_OWNER_ENV,
  KUN_APP_SESSION_RESERVATION_ENV,
  'KUN_MANAGER_LOG_PATH',
  'KUN_MANAGER_CONTROL_DIR',
  'KUN_MANAGER_SETTINGS_PATH',
  'KUN_HOSTED_RUNTIME_IMPORT'
])

const MANAGER_BINDING_ENV_KEYS = [
  'KUN_MANAGER_BASE_URL',
  'KUN_MANAGER_TOKEN',
  'KUN_MANAGER_INSTANCE_ID',
  'KUN_MANAGER_DATA_DIR'
] as const

const CLEARABLE_RUNTIME_ENV_KEYS = [
  'KUN_RUNTIME_TOKEN',
  'KUN_RUNTIME_LAUNCH_MODE',
  'KUN_RUNTIME_FLAVOR',
  'KUN_RUNTIME_INSTANCE_ID',
  'KUN_RUNTIME_DISCOVERY_DIR',
  'KUN_RUNTIME_BUILD_ID',
  'KUN_RUNTIME_LOG_PATH',
  'KUN_MCP_CONFIG_PATH',
  'KUN_BUNDLED_EXTENSIONS_DIR',
  'KUN_DAILY_NOTES_DIR',
  'KUN_RUNTIME_PROVIDER_KIND',
  'KUN_CLAUDE_BINARY',
  'KUN_OFFICECLI_BINARY',
  'KUN_PPT_TOOLCHAIN_DIR',
  'KUN_SCULTA_DIR',
  'KUN_BROWSER_USE_BRIDGE_URL',
  'KUN_BROWSER_USE_BRIDGE_TOKEN',
  'KUN_BROWSER_USE_APPROVAL_SIGNING_KEY',
  'KUN_COMPUTER_USE_BRIDGE_URL',
  'KUN_COMPUTER_USE_BRIDGE_TOKEN',
  'KUN_COLAB_BRIDGE_URL',
  'KUN_COLAB_BRIDGE_TOKEN',
  'DEEPSEEK_API_KEY',
  'KUN_SEMANTIC_SCHOLAR_API_KEY',
  'KUN_CORE_API_KEY',
  'KUN_OPENALEX_MAILTO',
  'KUN_UNPAYWALL_EMAIL',
  KUN_RUNTIME_CLIENT_OWNER_KIND_ENV
] as const

export function applyHostedEnv(
  overrides: Record<string, string | undefined>,
  targetEnv: Record<string, string | undefined> = process.env,
  platform: NodeJS.Platform = process.platform
): () => void {
  const canonical = (key: string): string => (platform === 'win32' ? key.toUpperCase() : key)
  const existingByCanon = new Map<string, { actualKey: string; value: string | undefined }>()
  for (const [key, value] of Object.entries(targetEnv)) {
    existingByCanon.set(canonical(key), { actualKey: key, value })
  }
  const overridesByCanon = new Map<string, { rawKey: string; value: string | undefined }>()
  for (const [key, value] of Object.entries(overrides)) {
    overridesByCanon.set(canonical(key), { rawKey: key, value })
  }

  const previous = new Map<string, { actualKey: string; value: string | undefined }>()
  const remember = (canon: string, fallbackKey: string): string => {
    const saved = previous.get(canon)
    if (saved) return saved.actualKey
    const existing = existingByCanon.get(canon)
    const actualKey = existing?.actualKey ?? fallbackKey
    previous.set(canon, { actualKey, value: existing?.value })
    return actualKey
  }

  for (const key of MANAGER_BINDING_ENV_KEYS) {
    remember(canonical(key), key)
  }

  // Clear Runtime-scoped keys omitted from overrides (e.g. a disabled bridge on restart).
  for (const key of CLEARABLE_RUNTIME_ENV_KEYS) {
    const canon = canonical(key)
    const override = overridesByCanon.get(canon)
    if (override && override.value !== undefined) continue
    const existing = existingByCanon.get(canon)
    if (existing && existing.value !== undefined) {
      const actualKey = remember(canon, key)
      delete targetEnv[actualKey]
    }
  }

  for (const [canon, { rawKey, value }] of overridesByCanon) {
    if (PROTECTED_MANAGER_ENV_KEYS.has(rawKey.toUpperCase())) continue
    const existing = existingByCanon.get(canon)
    if (value === undefined) {
      if (existing && existing.value !== undefined) {
        const actualKey = remember(canon, rawKey)
        delete targetEnv[actualKey]
      }
      continue
    }
    if (!existing || existing.value !== value) {
      const actualKey = remember(canon, rawKey)
      targetEnv[actualKey] = value
    }
  }

  return () => {
    for (const { actualKey, value } of previous.values()) {
      if (value === undefined) delete targetEnv[actualKey]
      else targetEnv[actualKey] = value
    }
    delete targetEnv.KUN_MANAGER_BASE_URL
  }
}

async function selfVerifyHealth(host: string, port: number): Promise<void> {
  const url = `http://${host}:${port}/health`
  const deadline = Date.now() + SELF_VERIFY_TIMEOUT_MS
  while (Date.now() < deadline) {
    try {
      const response = await fetch(url, { signal: AbortSignal.timeout(1_000) })
      if (response.ok) {
        const body = (await response.json()) as { status?: string }
        if (body?.status === 'ok') return
      }
    } catch {
      // Retry until ready or deadline.
    }
    await new Promise<void>((resolve) => setTimeout(resolve, SELF_VERIFY_POLL_MS))
  }
}

/**
 * Starts the Kun HTTP/SSE Runtime inside an existing Service Manager process,
 * sharing one Node/V8 runtime while keeping independent Runtime start/stop
 * lifecycle and full Manager slot/heartbeat semantics.
 */
export async function startHostedRuntime(input: {
  args: readonly string[]
  env: Record<string, string | undefined>
  manager: ServiceManagerConnection
  instanceId?: string
  onStopped?: (reason: { code: number; detail?: string }) => void
}): Promise<HostedRuntimeHandle> {
  const restoreEnv = applyHostedEnv(input.env)
  let server: KunServeHandle | undefined
  let managerHeartbeat: RuntimeManagerHeartbeat | undefined
  let stopped = false

  try {
    const parsed = parseServeOptionsSafe(input.args, process.env)
    if (!parsed.ok) {
      throw new Error(`kun hosted serve: ${parsed.message}`)
    }
    const runtimeFlavor = RuntimeFlavorSchema.parse(
      process.env.KUN_RUNTIME_FLAVOR?.trim() || 'production'
    )
    const ownerKindValue = process.env[KUN_RUNTIME_CLIENT_OWNER_KIND_ENV]?.trim()
    const ownerKind = ownerKindValue
      ? RuntimeClientOwnerKindSchema.parse(ownerKindValue)
      : undefined
    const controlDir = process.env.KUN_MANAGER_CONTROL_DIR?.trim() || defaultKunControlDir()
    const discoveryDir = process.env.KUN_RUNTIME_DISCOVERY_DIR?.trim() ||
      runtimeDiscoveryDirectory(parsed.options.dataDir, runtimeFlavor, controlDir)
    const manifestBuildId = await readRuntimeBuildIdForEntry(import.meta.url)
    const environmentBuildId = RuntimeBuildIdSchema.safeParse(process.env.KUN_RUNTIME_BUILD_ID?.trim())
    const buildId = runtimeBuildIdForFlavor(
      manifestBuildId ?? (environmentBuildId.success ? environmentBuildId.data : undefined),
      runtimeFlavor
    )

    const manager: ServiceManagerConnection = { discovery: input.manager.discovery }
    bindRuntimeManagerDataPlane(parsed.options, manager)

    server = await startKunServe({
      ...parsed.options,
      instanceId: input.instanceId,
      launchMode: 'gui',
      runtimeFlavor,
      ...(ownerKind ? { clientOwnerKind: ownerKind } : {}),
      discoveryDir,
      advertiseGatewayDiscovery: runtimeFlavor === 'production',
      serviceManager: manager,
      ...(buildId ? { buildId } : {}),
      sharedMcpConfigPath: process.env.KUN_MCP_CONFIG_PATH || join(homedir(), '.kun', 'mcp.json'),
      ...(process.env.KUN_RUNTIME_LOG_PATH ? { logPath: process.env.KUN_RUNTIME_LOG_PATH } : {})
    })

    const info = server.runtime.info()
    const registration = {
      flavor: runtimeFlavor,
      instanceId: server.instanceId,
      pid: process.pid,
      startedAt: info.startedAt,
      host: server.host,
      port: server.port,
      baseUrl: `http://${server.host}:${server.port}`,
      runtimeToken: parsed.options.runtimeToken,
      ...(ownerKind ? { clientOwnerKind: ownerKind } : {}),
      ...(buildId ? { buildId } : {}),
      ...(process.env.KUN_RUNTIME_LOG_PATH ? { logPath: process.env.KUN_RUNTIME_LOG_PATH } : {})
    }

    let requestOwnershipShutdown!: (reason: ManagerOwnershipLostReason) => void
    const ownershipShutdownRequested = new Promise<ManagerOwnershipLostReason>((resolve) => {
      requestOwnershipShutdown = resolve
    })

    await registerRuntimeWithManager({ manager, registration })
    const inProcess = resolveInProcessManager(manager.discovery)
    // Co-hosted Runtime and Service Manager share one Node event loop, so an
    // isolated heartbeat worker thread cannot survive a stalled loop here.
    managerHeartbeat = startRuntimeManagerHeartbeat({
      manager,
      registration,
      ...(inProcess ? {
        heartbeat: ({ flavor, instanceId }) => inProcess.heartbeat(flavor, instanceId)
      } : {}),
      onAuthorityChange: (state) => server?.runtime.setManagerHeartbeatAuthority?.(state),
      onOwnershipLost: requestOwnershipShutdown
    })
    await selfVerifyHealth(server.host, server.port)

    const startupInfo: HostedRuntimeStartupInfo = {
      service: 'kun',
      mode: 'serve',
      host: server.host,
      port: server.port,
      configPath: info.configPath,
      dataDir: info.dataDir,
      model: info.model,
      approvalPolicy: info.approvalPolicy,
      sandboxMode: info.sandboxMode,
      approvalReviewer: info.approvalReviewer,
      insecure: info.insecure,
      instanceId: info.instanceId ?? server.instanceId,
      ...(info.buildId ? { buildId: info.buildId } : {}),
      startedAt: info.startedAt,
      pid: info.pid,
      message: `kun runtime listening on http://${server.host}:${server.port}`
    }

    const activeServer = server
    let cleanup: Promise<void> | undefined
    let serverClosed = false
    const close = (): Promise<void> => cleanup ??= (async () => {
      if (!serverClosed) {
        try {
          await managerHeartbeat?.stop()
        } finally {
          await activeServer.close()
          serverClosed = true
        }
      }
      await unregisterRuntimeWithManager({ manager, flavor: runtimeFlavor, instanceId: activeServer.instanceId })
      restoreEnv()
    })().catch((error: unknown) => {
      cleanup = undefined
      throw error
    })

    const finalize = (reason: ServeShutdownReason, exitCode: number): void => {
      if (stopped) return
      stopped = true
      void close().then(() => {
        input.onStopped?.({ code: exitCode, detail: reason.code })
      }, () => {
        process.stderr.write('kun hosted runtime shutdown did not complete\n')
      })
    }

    void activeServer.shutdownRequested.then(() => finalize({ code: 'runtime_shutdown_requested' }, 0))
    void ownershipShutdownRequested.then((reason) => finalize(reason, 0))

    return {
      startupInfo,
      stop: async (timeoutMs = HOSTED_SHUTDOWN_TIMEOUT_MS) => {
        stopped = true
        let timer: ReturnType<typeof setTimeout> | undefined
        try {
          await Promise.race([
            close(),
            new Promise<never>((_, reject) => {
              timer = setTimeout(() => reject(new Error('Hosted Runtime cleanup is still pending')), Math.max(100, timeoutMs))
              timer.unref?.()
            })
          ])
        } finally {
          if (timer) clearTimeout(timer)
        }
      }
    }
  } catch (error) {
    await Promise.resolve(managerHeartbeat?.stop()).catch(() => undefined)
    await server?.close().catch(() => undefined)
    restoreEnv()
    throw error
  }
}
