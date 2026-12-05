import { readFile, realpath } from 'node:fs/promises'
import { basename, isAbsolute, resolve } from 'node:path'
import type { ThreadSummary } from '../contracts/threads.js'

export type BoardThreadMembership = {
  thread: ThreadSummary
  workspace: string
  gitProjectRoot: string | null
}

export async function canonicalWorkspaceRoot(workspace: string): Promise<string> {
  const trimmed = workspace.trim()
  if (!isAbsolute(trimmed)) throw new Error('project board workspace must be an absolute path')
  return realpath(resolve(trimmed))
}

/** Best-effort canonical path for thread workspaces that may no longer exist. */
export async function resolveWorkspacePath(rawWorkspace: string): Promise<string> {
  return realpath(resolve(rawWorkspace)).catch(() => resolve(rawWorkspace))
}

export function workspaceBelongsToProject(threadWorkspace: string, projectRoot: string): boolean {
  const normalized = resolve(threadWorkspace)
  if (pathIdentity(normalized) === pathIdentity(projectRoot)) return true
  const forward = normalized.replaceAll('\\', '/')
  const managed = forward.match(/\/\.kun\/worktrees\/(?:[0-9a-f]{4}|[0-9a-f-]{36})\/([^/]+)$/i)
  return Boolean(managed?.[1] && managed[1] === basename(projectRoot))
}

export function threadMembershipMatchesProject(
  membership: BoardThreadMembership,
  projectRoot: string
): boolean {
  return workspaceBelongsToProject(membership.workspace, projectRoot) ||
    (membership.gitProjectRoot !== null &&
      pathIdentity(membership.gitProjectRoot) === pathIdentity(projectRoot))
}

function pathIdentity(path: string): string {
  return process.platform === 'win32' || process.platform === 'darwin'
    ? path.toLocaleLowerCase()
    : path
}

export async function gitProjectRootForWorktree(workspace: string): Promise<string | null> {
  let dotGit: string
  try {
    dotGit = await readFile(resolve(workspace, '.git'), 'utf8')
  } catch {
    return null
  }
  const match = dotGit.match(/^gitdir:\s*(.+?)\s*$/im)
  if (!match?.[1]) return null
  const gitDir = resolve(workspace, match[1])
  const normalized = gitDir.replaceAll('\\', '/')
  const marker = normalized.toLocaleLowerCase().lastIndexOf('/.git/worktrees/')
  if (marker < 0) return null
  const root = normalized.slice(0, marker)
  return realpath(root).catch(() => resolve(root))
}
