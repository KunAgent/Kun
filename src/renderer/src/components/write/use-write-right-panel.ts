import { useWorkConversationStage } from '../../write/work-conversation-stage'
import { resolveWriteRightPanelId } from '../../write/write-right-panel-state'
import { useWriteWorkspaceStore } from '../../write/write-workspace-store'

/** The rail selection and the rendered tool must agree even for a restored panel. */
export function useWriteRightPanel() {
  const stage = useWorkConversationStage()
  const panel = useWriteWorkspaceStore((state) => state.writeRightPanel)
  const hasDocument = useWriteWorkspaceStore((state) => Boolean(state.activeFilePath && !state.activeWhiteboardId))
  const documentTools = !stage && hasDocument
  const tool = resolveWriteRightPanelId(panel, documentTools)
  return { stage, documentTools, tool, expanded: panel.expanded }
}
