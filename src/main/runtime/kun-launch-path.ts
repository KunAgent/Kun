import { existsSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { posix, win32 } from 'node:path'

export type KunLaunchPathOptions = {
  platform?: NodeJS.Platform
  homeDir?: string
  dirExists?: (path: string) => boolean
}

function defaultDirExists(path: string): boolean {
  try {
    return existsSync(path) && statSync(path).isDirectory()
  } catch {
    return false
  }
}

function findPathKey(env: NodeJS.ProcessEnv, platform: NodeJS.Platform): string {
  if (platform !== 'win32') return 'PATH'
  return Object.keys(env).find((key) => key.toLowerCase() === 'path') ?? 'Path'
}

/**
 * Ensures user-installed CLI tools (such as `~/.local/bin/ego-browser` and
 * Homebrew/local binaries) remain reachable when Kun Desktop is launched from
 * macOS Finder/Dock or another GUI launcher with a stripped PATH. Entries are
 * appended so existing PATH entries always keep their precedence.
 */
export function enrichKunLaunchPath(
  env: NodeJS.ProcessEnv,
  options: KunLaunchPathOptions = {}
): NodeJS.ProcessEnv {
  const platform = options.platform ?? process.platform
  const dirExists = options.dirExists ?? defaultDirExists
  const homeDir = options.homeDir ??
    (platform === 'win32' ? env.USERPROFILE ?? homedir() : env.HOME ?? homedir())

  const pathKey = findPathKey(env, platform)
  const delimiter = platform === 'win32' ? ';' : ':'
  const existing = (env[pathKey] ?? '')
    .split(delimiter)
    .map((entry) => entry.trim())
    .filter(Boolean)
  const seen = new Set(
    existing.map((entry) =>
      platform === 'win32' ? entry.toLowerCase().replace(/[\\/]+$/u, '') : entry.replace(/\/+$/u, '')
    )
  )

  const candidates = platform === 'win32'
    ? [
        ...(homeDir ? [win32.join(homeDir, '.local', 'bin')] : []),
        ...(env.LOCALAPPDATA ? [win32.join(env.LOCALAPPDATA, 'ego', 'active_version_dir', 'Helpers')] : [])
      ]
    : platform === 'darwin'
      ? [
          ...(homeDir ? [posix.join(homeDir, '.local', 'bin')] : []),
          '/opt/homebrew/bin',
          '/usr/local/bin',
          '/Applications/ego lite.app/Contents/Frameworks/ego Framework.framework/Versions/Current/Helpers',
          ...(homeDir
            ? [posix.join(homeDir, 'Applications', 'ego lite.app', 'Contents', 'Frameworks', 'ego Framework.framework', 'Versions', 'Current', 'Helpers')]
            : [])
        ]
      : [
          ...(homeDir ? [posix.join(homeDir, '.local', 'bin')] : []),
          '/usr/local/bin'
        ]

  const additions: string[] = []
  for (const candidate of candidates) {
    const normalized = platform === 'win32'
      ? candidate.toLowerCase().replace(/[\\/]+$/u, '')
      : candidate.replace(/\/+$/u, '')
    if (!normalized || seen.has(normalized)) continue
    if (!dirExists(candidate)) continue
    seen.add(normalized)
    additions.push(candidate)
  }

  if (additions.length === 0) return env
  return {
    ...env,
    [pathKey]: [...existing, ...additions].join(delimiter)
  }
}
