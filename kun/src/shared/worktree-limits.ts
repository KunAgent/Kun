export type WorktreeLimits = { maxWorktrees: number; minFreeGiB: number }
export const DEFAULT_WORKTREE_LIMITS: WorktreeLimits = { maxWorktrees: 50, minFreeGiB: 2 }

export function validWorktreeLimits(value: unknown): value is WorktreeLimits {
  const limits = value as WorktreeLimits | null
  return !!limits && Number.isInteger(limits.maxWorktrees) && limits.maxWorktrees >= 1 && limits.maxWorktrees <= 1000 &&
    Number.isInteger(limits.minFreeGiB) && limits.minFreeGiB >= 1 && limits.minFreeGiB <= 100
}
