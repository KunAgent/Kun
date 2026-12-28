import { create } from 'zustand'
import { useChatStore } from '../store/chat-store'
import { setComposerDraft } from '../store/composer-draft-store'
import { useTaskWorkspaceStore } from '../store/task-workspace-store'
import { normalizeWorkspaceRoot } from '../lib/workspace-path'
import { artifactRootKey } from '../artifacts/artifact-index'
import { threadDocumentId } from './thread-whiteboard'

// One-shot handoff. Do not store imported content or a local file path here.
export type PrintOwner = { threadId: string; workspaceRoot: string; documentId: string; taskWorkspaceId?: string }
export type PrintLaunch = PrintOwner & { artifactId?: string }
export const usePrintLaunch = create<{ pending: PrintLaunch | null; briefThreadId: string | null }>(() => ({
  pending: null, briefThreadId: null
}))

function activePrintThread(threadId: string) {
  const chat = useChatStore.getState()
  if (chat.activeThreadId !== threadId) return null
  const thread = chat.threads.find(item => item.id === threadId)
  return thread && !thread.latestTurnId && !thread.designProfile ? thread : null
}

export function printOwnerCurrent(owner: PrintOwner): boolean {
  const thread = activePrintThread(owner.threadId)
  const prep = useTaskWorkspaceStore.getState().prepByThread[owner.threadId]
  if (!thread || thread.taskWorkspaceId !== owner.taskWorkspaceId ||
    normalizeWorkspaceRoot(thread.workspace) !== owner.workspaceRoot) return false
  if (!owner.taskWorkspaceId) return !prep && thread.executionConfig?.isolation !== 'worktree'
  return !prep || (prep.ownerThreadId === owner.threadId && prep.state === 'ready' &&
    prep.workspaceId === owner.taskWorkspaceId && (!prep.path || artifactRootKey(prep.path) === artifactRootKey(owner.workspaceRoot)))
}

export async function newPrintThread(workspaceRoot: string, current: () => boolean): Promise<PrintOwner | null> {
  const chat = useChatStore.getState()
  const previous = chat.activeThreadId
  const defaults = chat.composerProjectDefaults
  const source = artifactRootKey(workspaceRoot)
  const isolated = defaults?.workspaceRoot === normalizeWorkspaceRoot(workspaceRoot) && defaults.value.isolation === 'worktree'
  if (!normalizeWorkspaceRoot(workspaceRoot) || !current()) return null
  const threadId = await chat.createThread({ workspaceRoot, agentSurface: 'code', forceNew: true, separateDraft: true,
    activationGuard: () => current() && useChatStore.getState().activeThreadId === previous })
  if (!threadId) return null

  // createThread can resolve before the runtime PATCH. A ready event alone is
  // not a binding; wait for the owner thread's ID and execution path together.
  return new Promise(resolve => {
    const finish = (owner: PrintOwner | null) => {
      clearTimeout(timer)
      stopChat()
      stopPrep()
      resolve(owner)
    }
    let requestedId = ''
    let needsBinding = isolated
    const check = () => {
      const thread = activePrintThread(threadId)
      const prep = useTaskWorkspaceStore.getState().prepByThread[threadId]
      if (!current() || !thread) return finish(null)
      if (prep) {
        if (prep.ownerThreadId !== threadId || (prep.sourceRoot && artifactRootKey(prep.sourceRoot) !== source) ||
          !['creating', 'setting-up', 'ready'].includes(prep.state)) return finish(null)
        requestedId ||= prep.workspaceId
        if (requestedId !== prep.workspaceId) return finish(null)
      }
      needsBinding ||= !!prep || thread.executionConfig?.isolation === 'worktree' || !!thread.taskWorkspaceId
      const root = normalizeWorkspaceRoot(thread.workspace)
      if (needsBinding) {
        if (!thread.taskWorkspaceId) return
        if (!root || artifactRootKey(root) === source || (requestedId && thread.taskWorkspaceId !== requestedId)) return finish(null)
        if (prep && prep.state !== 'ready') return
      } else if (artifactRootKey(root) !== source) return finish(null)
      const owner = { threadId, workspaceRoot: root, documentId: threadDocumentId(threadId),
        ...(thread.taskWorkspaceId ? { taskWorkspaceId: thread.taskWorkspaceId } : {}) }
      finish(printOwnerCurrent(owner) ? owner : null)
    }
    const timer = setTimeout(() => finish(null), 30_000)
    const stopChat = useChatStore.subscribe(check)
    const stopPrep = useTaskWorkspaceStore.subscribe(check)
    check()
  })
}

export function openPrintThread(launch: PrintLaunch, prompt?: string) {
  const chat = useChatStore.getState()
  if (!printOwnerCurrent(launch)) return
  if (prompt) setComposerDraft(text => text.trim() ? `${text}\n${prompt}` : prompt)
  chat.setRoute('chat')
  usePrintLaunch.setState({ pending: launch, briefThreadId: prompt ? launch.threadId : null })
}
