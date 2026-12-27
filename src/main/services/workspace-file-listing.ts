import { readdir } from 'node:fs/promises'
import { join } from 'node:path'
import type { WorkspaceFileListResult } from '../../shared/workspace-file'
import { execGit, gitFailure } from './git-command'
import { resolveWorkspaceDirectory } from './workspace-paths'

export const MAX_WORKSPACE_LISTED_FILES = 50_000
const MAX_LISTING_DEPTH = 24
const LISTING_TIME_BUDGET_MS = 4_000

/** Folders that are never worth searching: VCS internals, dependencies and caches. */
const SKIPPED_DIRECTORIES = new Set([
  '.git', '.hg', '.svn', 'node_modules', '.pnpm-store', '__pycache__', '.venv', 'venv', '.tox',
  '.gradle', '.next', '.nuxt', '.turbo', '.cache', '.parcel-cache', '.DS_Store'
])

/**
 * Lists workspace files (relative, forward-slash paths) for quick-open style
 * search. Breadth first, so a capped or timed-out listing still covers the
 * shallow, most relevant part of the tree.
 */
export async function listWorkspaceFiles(
  payload: { workspaceRoot: string; writing?: boolean },
  now: () => number = Date.now
): Promise<WorkspaceFileListResult> {
  try {
    const root = await resolveWorkspaceDirectory({ workspaceRoot: payload.workspaceRoot })
    const started = now()
    const files: string[] = []
    let incomplete = false
    let truncated = false
    let queue: Array<{ path: string; relative: string; depth: number }> = [{ path: root, relative: '', depth: 0 }]
    while (queue.length > 0 && !truncated) {
      const next: typeof queue = []
      for (const directory of queue) {
        if (files.length >= MAX_WORKSPACE_LISTED_FILES || now() - started > LISTING_TIME_BUDGET_MS) {
          truncated = true
          break
        }
        const entries = await readdir(directory.path, { withFileTypes: true }).catch(() => {
          incomplete = true
          return []
        })
        // A nested repository has its own ignore policy and a separate history.
        if (payload.writing && directory.depth && entries.some((entry) => entry.name === '.git')) continue
        for (const entry of entries) {
          const relative = directory.relative ? `${directory.relative}/${entry.name}` : entry.name
          if (payload.writing && (entry.name.startsWith('.') || entry.isSymbolicLink())) continue
          if (entry.isDirectory()) {
            if (directory.depth >= MAX_LISTING_DEPTH) incomplete = true
            if (!SKIPPED_DIRECTORIES.has(entry.name) && directory.depth < MAX_LISTING_DEPTH) {
              next.push({ path: join(directory.path, entry.name), relative, depth: directory.depth + 1 })
            }
            continue
          }
          if (entry.name === '.DS_Store') continue
          if (entry.isFile() || entry.isSymbolicLink()) files.push(relative)
          if (files.length >= MAX_WORKSPACE_LISTED_FILES) {
            truncated = true
            break
          }
        }
        if (truncated) break
      }
      queue = next
    }
    if (!payload.writing) return { ok: true, root, files, truncated }
    // Status groups untracked folders, caps entries and may omit ignored
    // descendants. Ask Git for the exact allowlist instead. Intersect it with
    // existing, regular files so tracked deletions don't pass the link check.
    truncated ||= incomplete
    try {
      const { stdout } = await execGit(root, ['ls-files', '-t', '--cached', '--others', '--exclude-standard', '-z', '--', '.'])
      // -t tags untracked entries with '? '. Keep the tag separate even when
      // the filename itself starts with a question mark or includes spaces.
      const allowed = new Map<string, string>()
      for (const record of stdout.split('\0')) if (record) allowed.set(record.slice(2), record[0])
      const ignored = files.filter((path) => !allowed.has(path))
      const untracked = files.filter((path) => allowed.get(path) === '?')
      return { ok: true, root, files: files.filter((path) => allowed.has(path)), ignored, untracked, truncated, writingScope: 'git' }
    } catch (error) {
      const plainFolder = gitFailure(error).reason === 'not_git_repo'
      return { ok: true, root, files, truncated, writingScope: plainFolder ? 'folder' : 'unverified' }
    }
  } catch (error) {
    return { ok: false, message: error instanceof Error ? error.message : String(error) }
  }
}
