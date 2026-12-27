import { getProvider } from '../../agent/registry'
import type { NormalizedThread } from '../../agent/types'
import { isDesignWorkbenchThread } from '../../design/design-task-classification'
import { readDesignThreadRegistry } from '../../design/design-thread-registry'
import { filterThreadsForSidebar } from '../../lib/thread-sidebar-visibility'
import { getDefaultThreadTitle, isInternalPlaceholderThreadTitle } from '../../lib/thread-title'
import { workspaceDirectoryExists, workspaceMissingError } from '../../lib/workspace-availability'
import { workspaceRootScopeKey } from '../../lib/workspace-path'
import { readSddThreadRegistry } from '../../sdd/sdd-thread-registry'
import { useChatStore } from '../../store/chat-store'
import { composerModeForThread, readThreadComposerMode } from '../../store/chat-store-helpers'
import { isCodeThread } from '../../store/chat-store-runtime-projection-support'
import { threadWorkspaceBlocksSend } from '../../store/task-workspace-store'
import { readWriteThreadRegistry } from '../../write/write-thread-registry'

// Persisted card bindings are hints, not authority. Recheck the exact workspace
// and product surface before reading a transcript and again on every command.
function canvasThreadFilter(root: string) {
  const workspace = workspaceRootScopeKey(root)
  const { clawChannels } = useChatStore.getState()
  const design = readDesignThreadRegistry()
  const write = readWriteThreadRegistry()
  const sdd = readSddThreadRegistry()
  return (thread: NormalizedThread): boolean => Boolean(
    workspace && thread.id && workspaceRootScopeKey(thread.workspace) === workspace &&
    thread.status !== 'archived' && thread.status !== 'deleted' &&
    thread.relation !== 'side' && !thread.executionUnit && !thread.roomContext &&
    (!thread.lockedTaskSurface || thread.lockedTaskSurface === 'code') &&
    !isInternalPlaceholderThreadTitle(thread.title) && !isDesignWorkbenchThread(thread.id, thread, design) &&
    isCodeThread(thread, clawChannels, write, design, sdd)
  )
}

export async function listCanvasThreads(root: string): Promise<NormalizedThread[]> {
  const provider = getProvider()
  if (!root.trim()) return []
  const threads = await provider.listThreads({ workspace: root, workbenchScope: 'code', lean: true })
  return filterThreadsForSidebar(threads.filter(canvasThreadFilter(root)), provider)
}

export async function canvasThread(root: string, id: string): Promise<NormalizedThread | undefined> {
  const provider = getProvider()
  if (!provider.getThreadSummary) return (await listCanvasThreads(root)).find(thread => thread.id === id)
  const thread = await provider.getThreadSummary(id)
  return thread.id === id && canvasThreadFilter(root)(thread) ? thread : undefined
}

export async function createCanvasThread(root: string, current: () => boolean, zh: boolean) {
  const project = typeof window !== 'undefined'
    ? await window.kunGui?.getAdeProjectDefaults?.({ projectPath: root }) : undefined
  if (!root.trim() || !current()) return
  // Only full Code can allocate and bind an isolated checkout. Never silently
  // execute in the source directory instead of the requested worktree.
  if (project?.value.isolation === 'worktree') {
    throw new Error(zh ? '此项目需要独立工作树，请在 Code 中新建会话。' : 'This project requires a worktree. Create the session in Code.')
  }
  const thread = await getProvider().createThread({
    workspace: root, mode: 'agent', agentSurface: 'code', title: getDefaultThreadTitle(), titleAuto: true,
    ...(project ? { projectDefaultsRevision: project.revision, routeIntent: 'inherit' } : {})
  })
  if (!canvasThreadFilter(root)(thread)) throw new Error(unavailable(zh))
  return thread
}

export function unavailable(zh: boolean): string {
  return zh ? '此会话已不可用或不属于当前目录。' : 'Session unavailable or outside this folder.'
}

export function canvasMode(thread: NormalizedThread) {
  return composerModeForThread(thread, readThreadComposerMode(thread.id))
}

// Two cards can reference the same thread. Serialize only admission/interrupt
// for that thread, never unrelated cards or the lifetime of the running turn.
const pending = new Set<string>()

type Command = { turnId: string } | { text: string; requestId: string }
export async function runCanvasCommand(root: string, id: string, command: Command, current: () => boolean, zh: boolean) {
  if (pending.has(id)) throw new Error(zh ? '此会话正在处理另一项操作。' : 'Another action is pending in this session.')
  pending.add(id)
  try {
    if ('text' in command && !(await workspaceDirectoryExists(root))) throw new Error(workspaceMissingError())
    if (!current()) return
    const thread = await canvasThread(root, id)
    if (!current()) return
    if (!thread) throw new Error(unavailable(zh))
    const provider = getProvider()
    if ('turnId' in command) {
      // Never substitute a newer turn from another view or a queued turn.
      await provider.interruptTurn(id, command.turnId, { discard: false })
      return
    }
    const mode = canvasMode(thread)
    if (!thread.approvalPolicy || !thread.sandboxMode || !thread.approvalReviewer) {
      throw new Error(zh ? '无法确认会话权限，请在 Code 中检查。' : 'Cannot verify permissions. Check the session in Code.')
    }
    if (threadWorkspaceBlocksSend(id, { threads: [thread], adeThreads: [] }) ||
        (thread.executionConfig?.isolation === 'worktree' && !thread.taskWorkspaceId) ||
        mode === 'auto' || (mode === 'plan' && (thread.executionConfig?.route.harnessId ?? thread.harnessId ?? 'kun') !== 'kun')) {
      throw new Error(zh ? '请在 Code 中确认工作区和任务模式后发送。' : 'Check workspace and task mode in Code before sending.')
    }
    if (command.requestId.startsWith('canvas-browser:') && (mode !== 'agent' ||
        (thread.executionConfig?.route.harnessId ?? thread.harnessId ?? 'kun') !== 'kun' ||
        !['workspace-write', 'danger-full-access'].includes(thread.sandboxMode))) {
      throw new Error(zh ? '本轮操作需要可写的 Kun Agent 会话。' : 'Operation requires a writable Kun Agent session.')
    }
    // Inherit the thread route. Never read the selected composer's model,
    // harness preferences or permissions, and never enqueue on a busy race.
    const result = await provider.sendUserMessage(id, command.text, {
      clientRequestId: command.requestId, mode, agentSurface: 'code', inheritHarnessPreferences: false,
      approvalPolicy: thread.approvalPolicy, sandboxMode: thread.sandboxMode, approvalReviewer: thread.approvalReviewer
    })
    if (result.threadId !== id || !result.turnId) {
      throw new Error(zh ? '无法确认发送结果，请检查会话。' : 'Could not confirm delivery. Check the session.')
    }
    return result
  } finally {
    pending.delete(id)
  }
}
