import { requestCodeCanvasPanelFocus } from '../../lib/code-canvas-panel-event'
import { usePrintLaunch } from '../../design/print-launch'
import { useCallback, useEffect } from 'react'
import { useChatStore } from '../../store/chat-store'

export type WorkbenchFocusedCanvasController = {
  canvasFocusMode: boolean
  exitCanvasFocusMode: () => void
  startNewDesignCanvasConversation: () => Promise<void>
}

/**
 * Bundles the focused-whiteboard presentation state with the "new design
 * conversation" action so Workbench.tsx stays under the file-size gate.
 */
export function useWorkbenchFocusedCanvasController(layout: {
  canvasFocusMode: boolean
  exitCanvasFocusMode: () => void
}, options: {
  designWorkspaceRoot: string
  workspaceRoot: string
  designActiveDocumentId: string | null
  lockedDesignDocumentId?: string
}): WorkbenchFocusedCanvasController {
  const { canvasFocusMode, exitCanvasFocusMode } = layout
  const { designWorkspaceRoot, workspaceRoot, designActiveDocumentId, lockedDesignDocumentId } = options
  const launch = usePrintLaunch(s => s.pending)
  const activeThread = useChatStore(s => launch ? s.activeThreadId : null)
  const route = useChatStore(s => launch ? s.route : null)
  useEffect(() => {
    if (!launch || usePrintLaunch.getState().pending !== launch) return
    if (route !== 'chat' || activeThread !== launch.threadId) {
      usePrintLaunch.setState({ pending: null })
      return
    }
    // Run after the layout has restored the new thread's tabs, not during navigation.
    requestCodeCanvasPanelFocus()
  }, [launch, activeThread, route])
  const startNewDesignCanvasConversation = useCallback(async (): Promise<void> => {
    // New conversation for the SAME drawing: append and activate another
    // registered design thread without clearing history or the canvas.
    const documentId = lockedDesignDocumentId ?? designActiveDocumentId
    if (!documentId) return
    await useChatStore.getState().createDesignThread(
      designWorkspaceRoot || workspaceRoot,
      documentId
    )
  }, [designActiveDocumentId, designWorkspaceRoot, lockedDesignDocumentId, workspaceRoot])
  return { canvasFocusMode, exitCanvasFocusMode, startNewDesignCanvasConversation }
}
