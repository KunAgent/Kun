import { canvasDocumentKey } from './canvas/canvas-persistence'
import { useCanvasShapeStore } from './canvas/canvas-shape-store'
import { isHtmlFrame } from './canvas/canvas-types'
import { embeddedArtifactFile } from './canvas/embedded-artifact-file'
import { useDesignWorkspaceStore } from './design-workspace-store'

/** Ephemeral view identity. Never serialize this or include a model draft in a message. */
export type FocusedBoard = {
  path: string
  documentId: string
  documentKey: string
  sculta: boolean
  current: () => boolean
}

export function focusedBoardOwner(view: FocusedBoard, shapeId: string | undefined): string | undefined {
  const state = useDesignWorkspaceStore.getState()
  const canvas = useCanvasShapeStore.getState()
  if (!view.current() || state.activeDocumentId !== view.documentId || state.drawingCreationOpen ||
      canvas.documentKey !== view.documentKey || !shapeId) return
  const shape = canvas.document.objects[shapeId]
  if (!shape?.visible || !isHtmlFrame(shape)) return
  const file = embeddedArtifactFile(shape, state.artifacts)
  if (!file || file.path !== view.path || file.artifact.relativePath !== view.path) return
  return state.artifacts.find(item => item.kind === 'canvas' &&
    canvasDocumentKey(state.workspaceRoot, item.id, `.kun-design/${view.documentId}`) === view.documentKey)?.id
}

export const SCULTA_EDIT_CONTEXT = [
  'This is an existing parametric Sculta 3D model, not a web UI. Read the pinned base file first.',
  'Keep the inert 3D board shell and Sculta source. Change only requested parameters or geometry in the reserved new version.',
  'Preserve units, formulas, named parts and unrelated dimensions. Summarize changes and distinguish unverified print checks.',
  'Do not launch a slicer, send a print, or claim a verified mesh.'
].join(' ')
