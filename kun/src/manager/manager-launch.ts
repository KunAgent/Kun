import { randomBytes, randomUUID } from 'node:crypto'
import { closeSync, openSync } from 'node:fs'
import { mkdir } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { spawn, type ChildProcess } from 'node:child_process'
import { KUN_APP_SESSION_OWNER_ENV, KUN_APP_SESSION_RESERVATION_ENV, type AppSessionOwner } from '../contracts/app-session-owner.js'
import { spawnOwnedProcess } from '../process/owned-process.js'
import { KUN_NODE_CHILD_V8_FLAGS } from '../process/node-child-v8-flags.js'
import { hostNodeLaunch } from '../process/host-node.js'
import { runtimeFileUrl } from '../runtime/runtime-file-paths.js'
import { KUN_VERSION } from '../version.js'
import { KUN_MANAGER_CAPABILITIES } from './manager-capabilities.js'
import { buildNativeServiceManagerLaunch, resolveNativeServiceManagerBinary } from './native-service-manager.js'

export type ManagerLaunchOverride = {
  command: string
  args: string[]
  env?: NodeJS.ProcessEnv
  runAsNode?: boolean
  nativeGateway?: true
}

const nativeManagerChildren = new WeakSet<ChildProcess>()

export function isNativeServiceManagerChild(child: ChildProcess): boolean {
  return nativeManagerChildren.has(child)
}

export async function launchServiceManagerProcess(input: {
  controlDir: string
  dataDir: string
  settingsPath: string
  buildId?: string
  launch?: ManagerLaunchOverride
  nodeBackendLaunch?: ManagerLaunchOverride
  appOwner?: AppSessionOwner
  reservationPath?: string
  beforeLaunch?: () => Promise<unknown>
}): Promise<{ child: ChildProcess; logPath: string }> {
  await mkdir(input.controlDir, { recursive: true, mode: 0o700 })
  const logPath = join(input.controlDir, 'manager.log')
  const logFd = openSync(logPath, 'a', 0o600)
  const managerToken = randomBytes(32).toString('base64url')
  const instanceId = randomUUID()
  const host = hostNodeLaunch()
  const nodeLaunch: ManagerLaunchOverride = input.nodeBackendLaunch ?? {
    ...host,
    args: [...KUN_NODE_CHILD_V8_FLAGS, fileURLToPath(runtimeFileUrl(import.meta.url, 'manager/manager-entry.js'))]
  }
  const nativeBinary = input.launch ? undefined : resolveNativeServiceManagerBinary()
  const effectiveLaunch = input.launch ?? (nativeBinary
    ? buildNativeServiceManagerLaunch({
        binaryPath: nativeBinary,
        backendCommand: nodeLaunch.command,
        backendArgs: nodeLaunch.args,
        backendRunAsNode: nodeLaunch.runAsNode ?? host.runAsNode,
        serviceVersion: KUN_VERSION,
        capabilities: KUN_MANAGER_CAPABILITIES,
        env: { ...process.env, ...nodeLaunch.env }
      })
    : nodeLaunch)
  const { command, args } = effectiveLaunch
  const runAsNode = effectiveLaunch.runAsNode ?? host.runAsNode
  let child: ChildProcess
  try {
    await input.beforeLaunch?.()
    const options = {
      detached: !input.appOwner,
      windowsHide: true,
      stdio: input.appOwner ? ['ignore', logFd, logFd, 'ipc'] as const : ['ignore', logFd, logFd] as const,
      env: {
        ...process.env,
        ...(nativeBinary ? input.nodeBackendLaunch?.env : {}),
        ...effectiveLaunch.env,
        ...(runAsNode ? { ELECTRON_RUN_AS_NODE: '1' } : {}),
        // A replacement Manager is the physical owner and must never proxy
        // its AtomicJsonFile operations to its predecessor (or itself).
        KUN_MANAGER_BASE_URL: '',
        KUN_MANAGER_CONTROL_DIR: input.controlDir,
        KUN_MANAGER_TOKEN: managerToken,
        KUN_MANAGER_INSTANCE_ID: instanceId,
        ...(input.buildId ? { KUN_RUNTIME_BUILD_ID: input.buildId } : {}),
        KUN_MANAGER_DATA_DIR: input.dataDir,
        KUN_MANAGER_SETTINGS_PATH: input.settingsPath,
        KUN_MANAGER_LOG_PATH: logPath,
        ...(input.appOwner ? { [KUN_APP_SESSION_OWNER_ENV]: JSON.stringify(input.appOwner) } : {}),
        ...(input.reservationPath ? { [KUN_APP_SESSION_RESERVATION_ENV]: input.reservationPath } : {})
      }
    }
    // An Electron-as-Node parent may already have the flag set; only the
    // gateway's Electron backend should receive it.
    if (effectiveLaunch.nativeGateway) delete options.env.ELECTRON_RUN_AS_NODE
    child = input.appOwner
      ? await spawnOwnedProcess(command, args, { ...options, stdio: [...options.stdio], ownerLossGraceMs: 30_000, beforeLaunch: input.beforeLaunch })
      : spawn(command, args, { ...options, stdio: [...options.stdio] })
    if (effectiveLaunch.nativeGateway) nativeManagerChildren.add(child)
    if (!input.appOwner) child.unref()
  } finally {
    closeSync(logFd)
  }
  return { child, logPath }
}
