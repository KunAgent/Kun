import { spawn } from 'node:child_process'
import { release } from 'node:os'
import { dirname, join } from 'node:path'
import { app } from 'electron'

export function supportsKundiveHelper() {
  const major = Number.parseInt(release(), 10)
  return (process.platform === 'darwin' && major >= 22) || (process.platform === 'win32' && major >= 10)
}

function windowsEnvironment(): NodeJS.ProcessEnv {
  // SAPI and the .NET Framework resolve per-user language packs and COM
  // components from OS paths. Never copy arbitrary app secrets or CLR flags.
  const env: NodeJS.ProcessEnv = { KUNDIVE_PARENT_PID: String(process.pid) }
  for (const key of ['SystemRoot', 'WINDIR', 'USERPROFILE', 'APPDATA', 'LOCALAPPDATA',
    'ProgramData', 'ProgramFiles', 'ProgramFiles(x86)', 'CommonProgramFiles', 'TEMP', 'TMP']) {
    if (process.env[key]) env[key] = process.env[key]
  }
  if (env.SystemRoot) env.PATH = join(env.SystemRoot, 'System32')
  return env
}

export function spawnKundiveHelper(args: string[]) {
  if (!supportsKundiveHelper()) throw new Error('unavailable')
  const windows = process.platform === 'win32'
  const file = windows ? 'kundive-helper.exe' : 'kundive-helper'
  const executable = app.isPackaged ? join(process.resourcesPath, 'native', file)
    : join(app.getAppPath(), '.cache/kundive-native', process.arch, file)
  return spawn(executable, args, {
    ...(windows ? { cwd: dirname(executable), env: windowsEnvironment(), windowsHide: true }
      : { cwd: '/', env: { PATH: '/usr/bin:/bin' } }),
    stdio: ['pipe', 'pipe', 'ignore'], shell: false
  })
}
