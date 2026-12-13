import { posix, win32 } from 'node:path'
import { homedir } from 'node:os'

function envValue(base: NodeJS.ProcessEnv, name: string, platform: NodeJS.Platform): string | undefined {
  if (platform !== 'win32') return base[name]
  const lower = name.toLowerCase()
  for (const [key, value] of Object.entries(base)) {
    if (key.toLowerCase() === lower && value !== undefined) return value
  }
  return undefined
}

/** Keep explicit PATH precedence while finding CLIs installed after the app was opened. */
export function harnessExecutableEnv(
  base: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform
): NodeJS.ProcessEnv {
  const isWin = platform === 'win32'
  const pathApi = isWin ? win32 : posix
  const home = envValue(base, 'HOME', platform) || envValue(base, 'USERPROFILE', platform) || homedir()
  const appData = envValue(base, 'APPDATA', platform)
  const localAppData = envValue(base, 'LOCALAPPDATA', platform)
  const pathKey = Object.keys(base).find((key) => key.toLowerCase() === 'path') ?? 'PATH'
  // Installer default directories a GUI launch lacks; CodeMaker's installer
  // uses ~/.codemaker/bin (%USERPROFILE%\.codemaker\bin on Windows).
  const extra = isWin
    ? [appData ? pathApi.join(appData, 'npm') : '', pathApi.join(home, '.local', 'bin'), pathApi.join(home, '.bun', 'bin'),
      pathApi.join(localAppData || pathApi.join(home, 'AppData', 'Local'), 'agy', 'bin'), pathApi.join(home, '.codemaker', 'bin')]
    : ['/opt/homebrew/bin', '/usr/local/bin', pathApi.join(home, '.local', 'bin'), pathApi.join(home, '.opencode', 'bin'),
      pathApi.join(home, '.codemaker', 'bin'), pathApi.join(home, '.npm-global', 'bin'), pathApi.join(home, '.bun', 'bin')]
  const existing = (base[pathKey] ?? '')
    .split(pathApi.delimiter)
    .map((entry) => isWin ? entry.trim().replace(/^"(.*)"$/u, '$1').trim() : entry)
    .filter(Boolean)
  const seen = new Set<string>()
  const merged: string[] = []
  for (const entry of [...existing, ...extra]) {
    if (!entry) continue
    const key = isWin ? entry.toLowerCase().replace(/[\\/]+$/u, '') : entry
    if (seen.has(key)) continue
    seen.add(key)
    merged.push(entry)
  }
  const env = { ...base }
  for (const key of Object.keys(env)) {
    if (key.toLowerCase() === 'path' && key !== 'PATH') delete env[key]
  }
  return { ...env, PATH: merged.join(pathApi.delimiter) }
}
