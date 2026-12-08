import { statSync, realpathSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { delimiter, isAbsolute, join, win32 } from 'node:path'
import { harnessExecutableEnv } from './harness-executable-env.js'

const WINDOWS_SUPPORTED_EXTENSIONS = ['.com', '.exe', '.bat', '.cmd']

function isFileSync(candidate: string): boolean {
  try { return statSync(candidate).isFile() } catch { return false }
}

function windowsSuffixes(name: string, env: NodeJS.ProcessEnv): string[] {
  if (/\.(?:exe|com|cmd|bat)$/iu.test(name)) return ['']
  const extKey = Object.keys(env).find((key) => key.toLowerCase() === 'pathext')
  const parsed = String(env[extKey ?? 'PATHEXT'] ?? WINDOWS_SUPPORTED_EXTENSIONS.join(';'))
    .split(';')
    .map((suffix) => suffix.trim().toLowerCase())
    .filter((suffix) => WINDOWS_SUPPORTED_EXTENSIONS.includes(suffix))
  return parsed.length ? parsed : WINDOWS_SUPPORTED_EXTENSIONS
}

/** In-place upgrades must invalidate probes/pools even if their launcher path is unchanged. */
export function harnessExecutableIdentity(
  path: string | undefined,
  options?: { platform?: NodeJS.Platform; env?: NodeJS.ProcessEnv }
): string {
  if (!path) return 'default'
  const platform = options?.platform ?? process.platform
  const isWin = platform === 'win32'
  const absolute = isWin ? (win32.isAbsolute(path) || isAbsolute(path)) : isAbsolute(path)
  if (!absolute) {
    const name = path
    const env = options?.env ?? harnessExecutableEnv(process.env, platform)
    const pathKey = Object.keys(env).find((key) => key.toLowerCase() === 'path') ?? 'PATH'
    const sep = isWin ? ';' : delimiter
    const dirs = (env[pathKey] ?? '')
      .split(sep)
      .map((dir) => isWin ? dir.trim().replace(/^"(.*)"$/u, '$1').trim() : dir)
      .filter(Boolean)
    const suffixes = isWin ? windowsSuffixes(name, env) : ['']
    const match = dirs
      .flatMap((dir) => suffixes.map((suffix) => join(dir, name + suffix)))
      .find(isFileSync)
    path = match ?? path
  }
  try {
    const target = realpathSync(path)
    const stat = statSync(target, { bigint: true })
    return createHash('sha256').update(`${target}:${stat.dev}:${stat.ino}:${stat.size}:${stat.mtimeNs}:${stat.ctimeNs}`).digest('hex')
  } catch { return createHash('sha256').update(`missing:${path}`).digest('hex') }
}
