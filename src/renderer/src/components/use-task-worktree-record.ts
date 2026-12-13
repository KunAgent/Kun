import { useEffect } from 'react'
import type { TaskWorkspaceRecord } from '@shared/task-workspace'
import { getProvider } from '../agent/registry'
import { publishTaskWorkspaceRecord, useReviewStore } from '../store/review-store'

const belongsToThread = (record: TaskWorkspaceRecord, threadId: string): boolean =>
  record.isolation === 'worktree' && (record.unitId === threadId || (!record.unitId && record.ownerThreadId === threadId))

export function useTaskWorktreeRecord(threadId: string | undefined, stamp?: string, workspaceId?: string): TaskWorkspaceRecord | undefined {
  const record = useReviewStore((s) => {
    if (workspaceId) return s.lifecycleRecords[workspaceId]
    if (!threadId) return undefined
    return Object.values(s.lifecycleRecords).filter((item) => belongsToThread(item, threadId))
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt) || b.updatedAt.localeCompare(a.updatedAt))[0]
  })
  useEffect(() => {
    if (!threadId && !workspaceId) return
    const provider = getProvider()
    let active = true
    if (workspaceId && provider.getTaskWorkspace) {
      void provider.getTaskWorkspace(workspaceId).then(({ record }) => {
        if (active && record.workspaceId === workspaceId) publishTaskWorkspaceRecord(record)
      }).catch(() => undefined)
    } else if (threadId && provider.listTaskWorkspaces) {
      void provider.listTaskWorkspaces({ boundThreadId: threadId }).then(({ records }) => {
        if (!active) return
        for (const item of records) {
          if (workspaceId ? item.workspaceId === workspaceId : belongsToThread(item, threadId)) publishTaskWorkspaceRecord(item)
        }
      }).catch(() => undefined)
    }
    return () => { active = false }
  }, [threadId, stamp, workspaceId])
  return record
}
