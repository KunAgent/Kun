import type { DesignTaskProfile } from '../../agent/design-task-profile'
import { flushPendingCanvasDocuments } from '../../design/canvas/canvas-persistence'
import { useCodeCanvasDesignSurface } from '../../design/code-canvas-design-surface'
import { cloneDesignDocumentForFork } from '../../design/design-document-fork'
import { designContextFromTaskProfile } from '../../design/design-task-profile-input'
import { useDesignWorkspaceStore } from '../../design/design-workspace-store'
import { requestCodeCanvasPanelOpen } from '../../lib/code-canvas-panel-event'
import { useChatStore } from '../../store/chat-store'

export async function startPatternDirection(threadId: string, profile: DesignTaskProfile): Promise<void> {
  const { workspaceRoot } = useDesignWorkspaceStore.getState()
  const current = (): boolean => {
    const state = useDesignWorkspaceStore.getState()
    const chat = useChatStore.getState()
    return !chat.busy && !state.drawingCreationSubmitting && !state.pagesRun &&
      chat.activeThreadId === threadId && state.workspaceRoot === workspaceRoot &&
      state.activeDocumentId === profile.documentTarget.documentId
  }
  if (!current() || profile.outputMedium !== 'html' || profile.canvasEngine === 'excalidraw') return
  await flushPendingCanvasDocuments(workspaceRoot)
  if (!current()) return
  const copy = await cloneDesignDocumentForFork({ workspaceRoot, sourceTarget: profile.documentTarget })
  let activated = false
  try {
    if (!current()) return
    await useDesignWorkspaceStore.getState().rehydrateArtifacts()
    if (!current()) return
    const { documentId, boardArtifactId } = copy.designDocumentTarget
    const doc = useDesignWorkspaceStore.getState().documents.find((item) => item.id === documentId)
    if (!doc?.artifacts.some((item) => item.kind === 'canvas' && item.id === boardArtifactId)) {
      throw new Error('The copied whiteboard could not be loaded.')
    }
    const id = await useChatStore.getState().createThread({
      workspaceRoot, forceNew: true, agentSurface: 'code', activationGuard: current
    })
    if (!id || id === threadId || useChatStore.getState().activeThreadId !== id ||
      useDesignWorkspaceStore.getState().workspaceRoot !== workspaceRoot) return
    activated = true
    const store = useDesignWorkspaceStore.getState()
    store.switchActiveDocument(documentId)
    store.updateDesignContext({ ...designContextFromTaskProfile(profile), patternChoice: { mode: 'off' }, patternSnapshot: undefined })
    useCodeCanvasDesignSurface.getState().showDesignDocument(id, workspaceRoot, documentId, { boardArtifactId })
    await copy.commit?.()
    requestCodeCanvasPanelOpen({ threadId: id })
  } finally {
    if (!activated) {
      await copy.cleanup()
      if (current()) await useDesignWorkspaceStore.getState().rehydrateArtifacts()
    }
  }
}
