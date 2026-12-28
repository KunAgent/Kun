import { useLayoutEffect } from 'react'
import { create } from 'zustand'
import { useChatStore } from '../store/chat-store'
import { useSddDraftStore } from '../sdd/sdd-draft-store'
import { useCodexReferenceState } from './codex-reference-state'
import type { RecentProjectSession } from './use-recent-project-history'

// Keep a selection, never the transcript, in the navigation layer. Do not replace the
// active thread: its unsent draft, running task and scroll position still belong to it.
type Selection = {
  row: RecentProjectSession
  workspace: string
  threadId: string | null
  settings: ReturnType<typeof useCodexReferenceState.getState>
}
const useSelection = create<{ current?: Selection }>(() => ({}))

export function selectProjectPreview(row?: RecentProjectSession): void {
  const { activeThreadId, workspaceRoot } = useChatStore.getState()
  useSelection.setState({ current: row ? {
    row, workspace: workspaceRoot, threadId: activeThreadId, settings: useCodexReferenceState.getState()
  } : undefined })
}

// Check on invocation as well as render: a shortcut listener or an open menu
// can still hold a callback from the frame before the user switched surfaces.
export function canTargetWorkbenchThread(threadId: string | null): boolean {
  return !useSelection.getState().current && useChatStore.getState().activeThreadId === threadId
}

// Match the workbench stage: other editors occupy the chat route too, but
// cannot display a read-only history pane or open a continuation.
export function useProjectPreviewAvailable(): boolean {
  const chat = useChatStore(state => state.route === 'chat' && !state.adeDraftOpen)
  const editingRequirement = useSddDraftStore(state => Boolean(state.activeDraft))
  return chat && !editingRequirement
}

export function useProjectPreview() {
  const available = useProjectPreviewAvailable()
  const selection = useSelection(state => state.current)
  const settings = useCodexReferenceState()
  const current = useChatStore(state => Boolean(selection && available &&
    state.activeThreadId === selection.threadId && state.workspaceRoot === selection.workspace &&
    settings === selection.settings))
  useLayoutEffect(() => {
    if (selection && !current && useSelection.getState().current === selection) selectProjectPreview()
  }, [selection, current])
  return current ? selection : undefined
}
