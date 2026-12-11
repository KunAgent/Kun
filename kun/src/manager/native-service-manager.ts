import { accessSync, constants, statSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import type { ManagerLaunchOverride } from './manager-launch.js'

const NATIVE_MANAGER_BINARY_NAME = 'kun-service-manager'

function isExecutableFile(filePath: string): boolean {
  try {
    if (!statSync(filePath).isFile()) return false
    accessSync(filePath, constants.X_OK)
    return true
  } catch {
    return false
  }
}

/**
 * Resolves the opt-in Rust Service Manager gateway binary on macOS and Linux.
 * When enabled (`KUN_NATIVE_SERVICE_MANAGER=1`), the native supervisor owns the
 * loopback port, discovery record, and optional parent IPC channel, starting the
 * Node Manager backend on demand and exiting it once idle.
 */
export function resolveNativeServiceManagerBinary(
  env: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform
): string | undefined {
  if (platform !== 'darwin' && platform !== 'linux') return undefined
  if (env.KUN_NATIVE_SERVICE_MANAGER !== '1') return undefined

  const explicit = env.KUN_NATIVE_SERVICE_MANAGER_BIN?.trim()
  if (explicit) return isExecutableFile(explicit) ? explicit : undefined

  const candidates: string[] = []
  const resourcesPath = (process as NodeJS.Process & { resourcesPath?: string }).resourcesPath
  if (typeof resourcesPath === 'string' && resourcesPath) {
    candidates.push(join(resourcesPath, 'native', NATIVE_MANAGER_BINARY_NAME))
  }

  let cursor = dirname(fileURLToPath(import.meta.url))
  for (let depth = 0; depth < 6; depth += 1) {
    candidates.push(resolve(cursor, 'resources', 'native', NATIVE_MANAGER_BINARY_NAME))
    const parent = dirname(cursor)
    if (parent === cursor) break
    cursor = parent
  }

  for (const candidate of candidates) {
    if (isExecutableFile(candidate)) return candidate
  }
  return undefined
}

export function buildNativeServiceManagerLaunch(input: {
  binaryPath: string
  backendCommand: string
  backendArgs: readonly string[]
  backendRunAsNode: boolean
  serviceVersion: string
  capabilities: readonly string[]
  env?: NodeJS.ProcessEnv
}): ManagerLaunchOverride {
  const idleMs = input.env?.KUN_MANAGER_BACKEND_IDLE_MS?.trim()
  return {
    command: input.binaryPath,
    args: [],
    runAsNode: false,
    nativeGateway: true,
    env: {
      KUN_MANAGER_BACKEND_COMMAND: input.backendCommand,
      KUN_MANAGER_BACKEND_ARGS_JSON: JSON.stringify(input.backendArgs),
      KUN_MANAGER_BACKEND_RUN_AS_NODE: input.backendRunAsNode ? '1' : '0',
      KUN_MANAGER_SERVICE_VERSION: input.serviceVersion,
      KUN_MANAGER_CAPABILITIES_JSON: JSON.stringify(input.capabilities),
      ...(idleMs ? { KUN_MANAGER_BACKEND_IDLE_MS: idleMs } : {})
    }
  }
}
