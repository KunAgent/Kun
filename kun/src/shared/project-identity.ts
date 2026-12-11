import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { lstat, readFile, realpath } from 'node:fs/promises'
import { basename, dirname, isAbsolute, join, resolve } from 'node:path'
import { promisify } from 'node:util'

const execFileAsync = promisify(execFile)

function hasGitPathEnvOverride(): boolean {
  return Boolean(
    process.env.GIT_DIR ||
    process.env.GIT_WORK_TREE ||
    process.env.GIT_COMMON_DIR ||
    process.env.GIT_CEILING_DIRECTORIES
  )
}

async function buildGitIdentity(topLevel: string, commonRaw: string): Promise<CanonicalProjectIdentity> {
  const commonPath = await realpath(commonRaw)
  const sourcePath = basename(commonPath) === '.git'
    ? await realpath(dirname(commonPath))
    : await realpath(topLevel)
  return { key: sourcePath, sourcePath, kind: 'git' }
}

async function resolveCommonGitDir(gitDir: string): Promise<string> {
  try {
    const raw = (await readFile(join(gitDir, 'commondir'), 'utf8')).trim()
    if (raw) return isAbsolute(raw) ? raw : resolve(gitDir, raw)
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code
    if (code !== 'ENOENT' && code !== 'ENOTDIR') throw error
  }
  return gitDir
}

/**
 * Resolve standard repositories and linked worktrees directly from `.git`
 * metadata so per-step callers avoid spawning two `git rev-parse` processes,
 * returning `null` whenever unusual layouts or env overrides require git.
 */
async function tryResolveGitIdentityFromFs(actual: string): Promise<CanonicalProjectIdentity | null> {
  if (hasGitPathEnvOverride()) return null
  let dir = actual
  for (;;) {
    if (basename(dir) === '.git') return null
    const dotGit = join(dir, '.git')
    let entry
    try {
      entry = await lstat(dotGit)
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code
      if (code !== 'ENOENT' && code !== 'ENOTDIR') return null
      entry = null
    }
    if (entry) {
      let gitDir: string
      if (entry.isDirectory()) {
        gitDir = dotGit
      } else if (entry.isFile()) {
        const firstLine = (await readFile(dotGit, 'utf8')).split('\n', 1)[0]?.replace(/\r$/, '') ?? ''
        if (!firstLine.startsWith('gitdir: ')) return null
        const target = firstLine.slice('gitdir: '.length).trim()
        if (!target) return null
        gitDir = isAbsolute(target) ? target : resolve(dir, target)
      } else {
        return null
      }
      const head = await lstat(join(gitDir, 'HEAD')).catch(() => null)
      if (!head) return null
      return buildGitIdentity(dir, await resolveCommonGitDir(gitDir))
    }
    const parent = dirname(dir)
    if (parent === dir) return { key: actual, sourcePath: actual, kind: 'directory' }
    dir = parent
  }
}

export type CanonicalProjectIdentity = {
  key: string
  sourcePath: string
  kind: 'git' | 'directory'
}

/** Same object-scoped revision in Main settings and Kun task admission. */
export function adeProjectDefaultsRevision(projectKey: string, value: unknown): string {
  return `ade-project-v1:${createHash('sha256')
    .update(JSON.stringify([projectKey, value])).digest('hex')}`
}

/** Source checkout identity shared by Main settings and Kun thread creation. */
export async function canonicalProjectIdentity(projectPath: string): Promise<CanonicalProjectIdentity> {
  const actual = await realpath(resolve(projectPath))
  const fromFs = await tryResolveGitIdentityFromFs(actual).catch(() => null)
  if (fromFs) return fromFs
  const git = async (...args: string[]): Promise<string> => {
    const result = await execFileAsync('git', ['-C', actual, ...args], {
      encoding: 'utf8', timeout: 10_000, maxBuffer: 64 * 1024
    })
    return result.stdout.trim()
  }
  try {
    const [topLevel, common] = await Promise.all([
      git('rev-parse', '--show-toplevel'),
      git('rev-parse', '--git-common-dir')
    ])
    return await buildGitIdentity(topLevel, isAbsolute(common) ? common : resolve(actual, common))
  } catch {
    return { key: actual, sourcePath: actual, kind: 'directory' }
  }
}
