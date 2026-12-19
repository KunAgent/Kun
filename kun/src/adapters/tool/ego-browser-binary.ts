import { existsSync, readdirSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { posix, win32 } from 'node:path'

export const KUN_EGO_BROWSER_BINARY_ENV = 'KUN_EGO_BROWSER_BINARY'

export type EgoBrowserBinarySource =
  | 'env'
  | 'path'
  | 'user-bin'
  | 'ego-data'
  | 'app-bundle'

export type EgoBrowserDiscovery = {
  available: boolean
  binaryPath?: string
  source?: EgoBrowserBinarySource
  appPath?: string
  platform: NodeJS.Platform
}

export type EgoBrowserDiscoveryOptions = {
  platform?: NodeJS.Platform
  env?: NodeJS.ProcessEnv
  homeDir?: string
  fileExists?: (path: string) => boolean
  readDir?: (path: string) => string[]
  isDirectory?: (path: string) => boolean
}

function defaultFileExists(path: string): boolean {
  try {
    return existsSync(path) && statSync(path).isFile()
  } catch {
    return false
  }
}

function defaultIsDirectory(path: string): boolean {
  try {
    return existsSync(path) && statSync(path).isDirectory()
  } catch {
    return false
  }
}

function defaultReadDir(path: string): string[] {
  try {
    return readdirSync(path)
  } catch {
    return []
  }
}

function envValue(
  env: NodeJS.ProcessEnv,
  name: string,
  platform: NodeJS.Platform
): string | undefined {
  if (platform !== 'win32') return env[name]
  const target = name.toLowerCase()
  const key = Object.keys(env).find((candidate) => candidate.toLowerCase() === target)
  return key ? env[key] : undefined
}

function compareVersionDescending(left: string, right: string): number {
  const leftParts = left.split(/[.-]/u).map((part) => Number.parseInt(part, 10))
  const rightParts = right.split(/[.-]/u).map((part) => Number.parseInt(part, 10))
  const length = Math.max(leftParts.length, rightParts.length)
  for (let index = 0; index < length; index += 1) {
    const a = Number.isFinite(leftParts[index]) ? leftParts[index]! : -1
    const b = Number.isFinite(rightParts[index]) ? rightParts[index]! : -1
    if (a !== b) return b - a
  }
  return right.localeCompare(left)
}

function findEgoBrowserInMacAppBundle(
  appPath: string,
  fileExists: (path: string) => boolean,
  isDirectory: (path: string) => boolean,
  readDir: (path: string) => string[]
): string | undefined {
  const frameworksDir = posix.join(appPath, 'Contents', 'Frameworks')
  if (!isDirectory(frameworksDir)) return undefined

  const preferredFramework = posix.join(frameworksDir, 'ego Framework.framework')
  const frameworkDirs = [
    ...(isDirectory(preferredFramework) ? [preferredFramework] : []),
    ...readDir(frameworksDir)
      .filter((entry) => entry.endsWith('.framework') && entry !== 'ego Framework.framework')
      .map((entry) => posix.join(frameworksDir, entry))
  ]

  for (const frameworkDir of frameworkDirs) {
    const currentCandidate = posix.join(frameworkDir, 'Versions', 'Current', 'Helpers', 'ego-browser')
    if (fileExists(currentCandidate)) return currentCandidate

    const versionsDir = posix.join(frameworkDir, 'Versions')
    if (!isDirectory(versionsDir)) continue
    const versionNames = readDir(versionsDir)
      .filter((entry) => entry !== 'Current')
      .sort(compareVersionDescending)
    for (const version of versionNames) {
      const candidate = posix.join(versionsDir, version, 'Helpers', 'ego-browser')
      if (fileExists(candidate)) return candidate
    }
  }
  return undefined
}

function findMacEgoLiteApp(
  homeDir: string,
  fileExists: (path: string) => boolean,
  isDirectory: (path: string) => boolean,
  readDir: (path: string) => string[]
): { appPath?: string; binaryPath?: string } {
  const appCandidates = [
    '/Applications/ego lite.app',
    ...(homeDir ? [posix.join(homeDir, 'Applications', 'ego lite.app')] : [])
  ]
  for (const appPath of appCandidates) {
    if (!isDirectory(appPath)) continue
    const binaryPath = findEgoBrowserInMacAppBundle(appPath, fileExists, isDirectory, readDir)
    if (binaryPath) return { appPath, binaryPath }
    return { appPath }
  }
  return {}
}

function findOnPath(
  env: NodeJS.ProcessEnv,
  platform: NodeJS.Platform,
  fileExists: (path: string) => boolean
): string | undefined {
  const rawPath = envValue(env, 'PATH', platform)
  if (!rawPath) return undefined
  const pathApi = platform === 'win32' ? win32 : posix
  const delimiter = platform === 'win32' ? ';' : ':'
  const executableNames = platform === 'win32'
    ? ['ego-browser.exe', 'ego-browser.cmd', 'ego-browser.bat']
    : ['ego-browser']

  for (const rawEntry of rawPath.split(delimiter)) {
    const dir = rawEntry.trim().replace(/^"(.*)"$/u, '$1')
    if (!dir) continue
    for (const name of executableNames) {
      const candidate = pathApi.join(dir, name)
      if (fileExists(candidate)) return candidate
    }
  }
  return undefined
}

export function discoverEgoBrowser(
  options: EgoBrowserDiscoveryOptions = {}
): EgoBrowserDiscovery {
  const platform = options.platform ?? process.platform
  const env = options.env ?? process.env
  const fileExists = options.fileExists ?? defaultFileExists
  const isDirectory = options.isDirectory ?? defaultIsDirectory
  const readDir = options.readDir ?? defaultReadDir
  const homeDir = options.homeDir ??
    (platform === 'win32'
      ? envValue(env, 'USERPROFILE', platform) ?? homedir()
      : env.HOME ?? homedir())

  const macApp = platform === 'darwin'
    ? findMacEgoLiteApp(homeDir, fileExists, isDirectory, readDir)
    : {}

  const explicit = envValue(env, KUN_EGO_BROWSER_BINARY_ENV, platform)?.trim()
  if (explicit && fileExists(explicit)) {
    return {
      available: true,
      binaryPath: explicit,
      source: 'env',
      ...(macApp.appPath ? { appPath: macApp.appPath } : {}),
      platform
    }
  }

  const fromPath = findOnPath(env, platform, fileExists)
  if (fromPath) {
    return {
      available: true,
      binaryPath: fromPath,
      source: 'path',
      ...(macApp.appPath ? { appPath: macApp.appPath } : {}),
      platform
    }
  }

  if (platform === 'win32') {
    const localAppData = envValue(env, 'LOCALAPPDATA', platform)
    const userBinCandidates = [
      ...(homeDir ? [win32.join(homeDir, '.local', 'bin', 'ego-browser.exe')] : [])
    ]
    for (const candidate of userBinCandidates) {
      if (fileExists(candidate)) {
        return { available: true, binaryPath: candidate, source: 'user-bin', platform }
      }
    }
    const egoDataCandidates = [
      ...(localAppData
        ? [
            win32.join(localAppData, 'ego', 'active_version_dir', 'Helpers', 'ego-browser.exe'),
            win32.join(localAppData, 'ego', 'ego-browser.exe'),
            win32.join(localAppData, 'Programs', 'ego lite', 'ego-browser.exe'),
            win32.join(localAppData, 'ego lite', 'Application', 'ego-browser.exe')
          ]
        : [])
    ]
    for (const candidate of egoDataCandidates) {
      if (fileExists(candidate)) {
        return { available: true, binaryPath: candidate, source: 'ego-data', platform }
      }
    }
    return { available: false, platform }
  }

  if (homeDir) {
    const userBin = posix.join(homeDir, '.local', 'bin', 'ego-browser')
    if (fileExists(userBin)) {
      return {
        available: true,
        binaryPath: userBin,
        source: 'user-bin',
        ...(macApp.appPath ? { appPath: macApp.appPath } : {}),
        platform
      }
    }
    const egoData = posix.join(homeDir, '.local', 'share', 'ego', 'active_version_dir', 'Helpers', 'ego-browser')
    if (fileExists(egoData)) {
      return {
        available: true,
        binaryPath: egoData,
        source: 'ego-data',
        ...(macApp.appPath ? { appPath: macApp.appPath } : {}),
        platform
      }
    }
  }

  if (macApp.binaryPath) {
    return {
      available: true,
      binaryPath: macApp.binaryPath,
      source: 'app-bundle',
      ...(macApp.appPath ? { appPath: macApp.appPath } : {}),
      platform
    }
  }

  return {
    available: false,
    ...(macApp.appPath ? { appPath: macApp.appPath } : {}),
    platform
  }
}
