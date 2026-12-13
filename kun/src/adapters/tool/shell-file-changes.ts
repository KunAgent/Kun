import { execFile } from 'node:child_process'
import { lstat } from 'node:fs/promises'
import { join } from 'node:path'
import { promisify } from 'node:util'
import type { ToolHostContext } from '../../ports/tool-host.js'

const run = promisify(execFile)

// Status -z returns repository-relative names even for a nested workspace.
// Never read file contents or treat a failed/partial scan as an empty tree.
async function snapshot(cwd: string, signal?: AbortSignal, previous?: ReadonlyMap<string, string>) {
  const git = async (...args: string[]) => (await run('git', [
    '--no-optional-locks', '-c', 'core.fsmonitor=false', '-c', 'core.quotepath=false', ...args
  ], { cwd, signal, timeout: 2500, maxBuffer: 2 * 1024 * 1024 })).stdout
  const prefix = (await git('rev-parse', '--show-prefix')).replace(/\r?\n$/, '')
  const status = await git('status', '--porcelain=v1', '-z', '--untracked-files=all', '--no-renames', '--ignore-submodules=all', '--', '.')
  const files = new Map<string, string>()
  // Git omits newly clean paths. Re-stat them so an index-only commit
  // does not look like a worktree edit.
  const paths = new Set(previous?.keys())
  for (const entry of status.split('\0')) {
    const name = entry.slice(3)
    if (!name.startsWith(prefix)) continue
    const path = name.slice(prefix.length)
    if (path && !path.endsWith('/') && !path.split('/').includes('..')) paths.add(path)
  }
  const entries = [...paths]
  for (let i = 0; i < entries.length; i += 32) {
    signal?.throwIfAborted()
    await Promise.all(entries.slice(i, i + 32).map(async path => {
      try {
        const s = await lstat(join(cwd, path), { bigint: true })
        if (!s.isDirectory()) files.set(path, `${s.ino}:${s.size}:${s.mtimeNs}:${s.mode}`)
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
        files.set(path, 'deleted')
      }
    }))
  }
  return files
}

/** Only compare the command window, not the entire dirty tree. This is
 * display evidence, not a source of undo operations or model input. */
export async function trackShellChanges(cwd: string, context: ToolHostContext) {
  if (context.allowedReadPaths || context.allowedWritePaths || context.sandboxMode === 'read-only') return
  const before = await snapshot(cwd, context.abortSignal).catch(() => undefined)
  if (!before) return
  return async () => {
    const after = await snapshot(cwd, undefined, before).catch(() => undefined)
    if (!after) return []
    return [...new Set([...before.keys(), ...after.keys()])].filter(path => before.get(path) !== after.get(path)).sort()
  }
}
