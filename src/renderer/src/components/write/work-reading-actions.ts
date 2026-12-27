import { useChatStore } from '../../store/chat-store'
import { useWorkViewStore } from '../../write/work-view-store'
import { normalizeWritePath } from '../../write/write-path-normalization'
import { useWriteWorkspaceStore } from '../../write/write-workspace-store'

/** A peek never navigates. Only explicit opens give the stage back to the document. */
export async function openWorkReadingFile(workspaceRoot: string, path: string, read = true): Promise<void> {
  const state = useWriteWorkspaceStore.getState()
  if (!workspaceRoot || !path || state.workspaceRoot !== workspaceRoot) return
  useChatStore.getState().setRoute('write')
  useWorkViewStore.getState().showDocument()
  if (!read || !/\.(md|markdown|mdx)$/i.test(path)) return state.openFile(workspaceRoot, path)

  // openFile intentionally preserves existing tab modes. Reuse the tab (and
  // its draft) but honor an explicit resume unless a review owns the editor.
  const groupId = state.editorLayout.focusedGroupId
  await state.openFile(workspaceRoot, path, { groupId, viewMode: 'read' })
  const next = useWriteWorkspaceStore.getState()
  if (next.workspaceRoot !== workspaceRoot || next.editorLayout.focusedGroupId !== groupId ||
      !next.activeFilePath || normalizeWritePath(next.activeFilePath) !== normalizeWritePath(path) ||
      next.reviewActive || next.pendingAgentReview || next.previewMode === 'read') return
  next.setTabViewMode(groupId, next.activeFilePath, 'read')
}
