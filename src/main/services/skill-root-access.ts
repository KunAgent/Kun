import { constants as fsConstants } from 'node:fs'
import { access, lstat, stat } from 'node:fs/promises'
import { dirname, resolve } from 'node:path'

const PERMISSION_ERROR_CODES = new Set(['EACCES', 'EPERM', 'EROFS'])

export class SkillRootPermissionError extends Error {
  readonly code = 'EACCES' as const
  readonly rootPath: string
  readonly fsCode?: string

  constructor(rootPath: string, cause?: unknown) {
    super(formatSkillRootWriteError(rootPath, cause))
    this.name = 'SkillRootPermissionError'
    this.rootPath = rootPath
    const causeCode = readErrnoCode(cause)
    if (causeCode) this.fsCode = causeCode
  }
}

function readErrnoCode(error: unknown): string | undefined {
  if (!error || typeof error !== 'object') return undefined
  const code = (error as NodeJS.ErrnoException).code
  return typeof code === 'string' && code ? code : undefined
}

export function isSkillRootPermissionError(error: unknown): boolean {
  if (error instanceof SkillRootPermissionError) return true
  const code = readErrnoCode(error)
  return Boolean(code && PERMISSION_ERROR_CODES.has(code))
}

export function formatSkillRootWriteError(rootPath: string, error?: unknown): string {
  const displayPath = rootPath.trim() || 'skill directory'
  if (error === undefined || isSkillRootPermissionError(error)) {
    return `No write permission for skill directory "${displayPath}". Switch the install target to a writable directory such as ~/.kun/skills, or update folder permissions.`
  }
  return error instanceof Error ? error.message : String(error)
}

export function wrapSkillRootWriteError(rootPath: string, error: unknown): unknown {
  if (error instanceof SkillRootPermissionError) return error
  if (isSkillRootPermissionError(error)) {
    return new SkillRootPermissionError(rootPath, error)
  }
  return error
}

/**
 * Checks whether the current process can create/modify skills inside `rootPath`.
 * When `rootPath` does not exist yet, walks up to the nearest existing ancestor
 * directory and checks write permission there.
 */
export async function isSkillRootWritable(rootPath: string): Promise<boolean> {
  const trimmed = rootPath.trim()
  if (!trimmed) return false
  let current = resolve(trimmed)
  const writeMode = process.platform === 'win32'
    ? fsConstants.W_OK
    : fsConstants.W_OK | fsConstants.X_OK

  for (let depth = 0; depth < 128; depth += 1) {
    try {
      const info = await stat(current)
      if (!info.isDirectory()) return false
      await access(current, writeMode)
      return true
    } catch (error) {
      const code = readErrnoCode(error)
      if (code === 'ENOENT') {
        // Broken symlink: `stat` fails with ENOENT while `lstat` succeeds.
        const isDanglingLink = await lstat(current).then(() => true, () => false)
        if (isDanglingLink) return false
        const parent = dirname(current)
        if (parent === current) return false
        current = parent
        continue
      }
      return false
    }
  }
  return false
}
