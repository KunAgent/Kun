import type { WorkspaceProtection } from '@shared/workspace-cleanup'
import type { WorkspaceFileTarget } from '@shared/workspace-file'
import type { NormalizedThread } from '../agent/types-thread'

// A file preview can hold an unsaved editor buffer even after the active thread changes.
const previews = new Set<readonly string[]>()

function absolutePath(path: string, root: string): string {
  return !root || /^(?:[a-z]:[\\/]|[\\/])/i.test(path) ? path : `${root}/${path}`
}

export function protectPreviewFiles(files: readonly WorkspaceFileTarget[], root: string): () => void {
  const paths = files.map(file => absolutePath(file.path, file.workspaceRoot || root))
  previews.add(paths)
  return () => { previews.delete(paths) }
}

export function workspaceProtection(
  chat: {
    threads: NormalizedThread[]; adeThreads: NormalizedThread[]; workspaceRoot: string; conversationWorkspaceRoot: string
    activeThreadId: string | null; threadLoadingId: string | null; lastCodeThreadId: string | null
    lastAdeThreadId: string | null; sideConversations: Record<string, { threadId: string; parentThreadId: string }>
  },
  write: { workspaceRoot: string; documentsByPath: Record<string, { path: string }> }
): WorkspaceProtection {
  const threadIds = new Set([chat.activeThreadId, chat.threadLoadingId, chat.lastCodeThreadId, chat.lastAdeThreadId,
    ...Object.values(chat.sideConversations).flatMap(side => [side.threadId, side.parentThreadId])
  ].filter((id): id is string => !!id))
  const workspaceIds = new Set<string>()
  const paths = new Set([chat.workspaceRoot, chat.conversationWorkspaceRoot, write.workspaceRoot,
    ...Object.values(write.documentsByPath).map(file => absolutePath(file.path, write.workspaceRoot)),
    ...Array.from(previews).flat()
  ].filter(Boolean))
  for (const thread of [...chat.threads, ...chat.adeThreads]) {
    if (!thread.pinned && !threadIds.has(thread.id)) continue
    threadIds.add(thread.id)
    if (thread.taskWorkspaceId) workspaceIds.add(thread.taskWorkspaceId)
    if (thread.workspace) paths.add(thread.workspace)
    for (const path of thread.additionalWorkspaces ?? []) paths.add(path)
  }
  return { threadIds: [...threadIds], workspaceIds: [...workspaceIds], paths: [...paths] }
}
