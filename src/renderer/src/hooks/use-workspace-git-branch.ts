import { useCallback, useEffect, useState } from 'react'
import { GIT_BRANCH_STATUS_CHANGED_EVENT } from '../lib/git-branch-status-event'

export type WorkspaceGitBranchState = {
  branch: string | null
  isRepository: boolean
}

export function useWorkspaceGitBranch(workspaceRoot: string): WorkspaceGitBranchState {
  const root = workspaceRoot.trim()
  const [branch, setBranch] = useState<string | null>(null)
  const [isRepository, setIsRepository] = useState(false)

  const load = useCallback(async (): Promise<void> => {
    if (
      !root ||
      typeof window === 'undefined' ||
      typeof window.kunGui?.getGitBranches !== 'function'
    ) {
      setBranch(null)
      setIsRepository(false)
      return
    }
    try {
      const result = await window.kunGui.getGitBranches(root)
      if (!result.ok) {
        setBranch(null)
        setIsRepository(false)
        return
      }
      setBranch(result.currentBranch)
      setIsRepository(true)
    } catch {
      setBranch(null)
      setIsRepository(false)
    }
  }, [root])

  useEffect(() => {
    void load()
  }, [load])

  useEffect(() => {
    if (typeof window === 'undefined') return
    const refreshForWorkspace = (event: Event): void => {
      const changedRoot = (event as CustomEvent<string>).detail?.trim()
      if (!changedRoot || changedRoot === root) void load()
    }
    const refreshOnFocus = (): void => {
      void load()
    }
    window.addEventListener(GIT_BRANCH_STATUS_CHANGED_EVENT, refreshForWorkspace)
    window.addEventListener('focus', refreshOnFocus)
    return () => {
      if (typeof window === 'undefined') return
      window.removeEventListener(GIT_BRANCH_STATUS_CHANGED_EVENT, refreshForWorkspace)
      window.removeEventListener('focus', refreshOnFocus)
    }
  }, [load, root])

  return { branch, isRepository }
}
