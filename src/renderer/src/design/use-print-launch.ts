import { useEffect } from 'react'
import { useChatStore } from '../store/chat-store'
import { normalizeWorkspaceRoot } from '../lib/workspace-path'
import { useCanvasInspectorStore } from './canvas/canvas-inspector-store'
import { useCanvasSelectionStore } from './canvas/canvas-selection-store'
import { useCanvasShapeStore } from './canvas/canvas-shape-store'
import { embeddedArtifactOf, isHtmlFrame, type CanvasDocument } from './canvas/canvas-types'
import { usePrintLaunch } from './print-launch'

/** Wait for the right canvas AND the pinned frame; other tabs may still be mounted. */
export function usePrintLaunchTarget(ready: boolean, workspaceRoot: string, documentId: string | null,
  threadId: string | null, canvas: CanvasDocument) {
  const launch = usePrintLaunch(s => s.pending)
  useEffect(() => {
    if (!ready || !launch || launch.threadId !== threadId || launch.documentId !== documentId ||
        normalizeWorkspaceRoot(launch.workspaceRoot) !== normalizeWorkspaceRoot(workspaceRoot) ||
        useChatStore.getState().activeThreadId !== threadId || usePrintLaunch.getState().pending !== launch ||
        canvas !== useCanvasShapeStore.getState().document) return
    if (launch.artifactId) {
      const frame = Object.values(canvas.objects).find(shape => {
        const ref = embeddedArtifactOf(shape)
        return shape.visible && isHtmlFrame(shape) && ref?.id === launch.artifactId && ref?.versionId === `${launch.artifactId}-v1`
      })
      if (!frame) return
      useCanvasSelectionStore.getState().select([frame.id])
      useCanvasInspectorStore.getState().focusBoard(frame.id)
    }
    usePrintLaunch.setState({ pending: null })
  }, [launch, ready, workspaceRoot, documentId, threadId, canvas])
}
