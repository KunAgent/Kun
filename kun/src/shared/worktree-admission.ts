import { lstatSync, readFileSync, readdirSync, statfsSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { DEFAULT_WORKTREE_LIMITS, validWorktreeLimits, type WorktreeLimits } from './worktree-limits.js'

// The desktop and runtimes share the task volume even when the data store moves.
export const worktreeLimitsPath = (root: string) => join(root, '.kun-limits.json')
export function readWorktreeLimits(root: string): WorktreeLimits {
  const path = worktreeLimitsPath(root)
  const info = lstatSync(path, { throwIfNoEntry: false })
  if (!info) return DEFAULT_WORKTREE_LIMITS
  if (info.isFile() && info.size <= 1024) {
    const limits: unknown = JSON.parse(readFileSync(path, 'utf8'))
    if (validWorktreeLimits(limits)) return limits
  }
  throw new Error('Invalid worktree limits. Check Settings → Storage.')
}

/** Synchronous on purpose: check and reserve the creating record without yielding.
 * Only enumerate project/task directory names, never files inside a checkout. */
export function checkWorktreeCapacity(root: string, pending: string[], requested: number, limits = readWorktreeLimits(root)) {
  let volume = root
  while (!lstatSync(volume, { throwIfNoEntry: false })) {
    if (dirname(volume) === volume) throw new Error('Cannot inspect the worktree volume.')
    volume = dirname(volume)
  }
  const disk = statfsSync(volume)
  const available = disk.bavail * disk.bsize
  if (!Number.isFinite(available) || disk.bsize <= 0 || available < limits.minFreeGiB * 1024 ** 3) {
    throw new Error(`Worktree creation requires ${limits.minFreeGiB} GiB free. Check Settings → Storage.`)
  }
  const reserved = new Set(pending)
  let count = 0
  if (volume === root) {
    for (const project of readdirSync(root, { withFileTypes: true })) {
      if (!project.isDirectory() || !/-[a-f0-9]{8}$/.test(project.name)) continue
      for (const entry of readdirSync(join(root, project.name), { withFileTypes: true })) {
        if (!entry.isDirectory() || !/^tws_[a-z0-9]{8,32}$/.test(entry.name)) continue
        reserved.delete(entry.name)
        count++
      }
    }
  }
  if (count + reserved.size + requested > limits.maxWorktrees) {
    throw new Error(`Worktree limit (${limits.maxWorktrees}) reached or insufficient for ${requested} more. Check Settings → Storage.`)
  }
}
