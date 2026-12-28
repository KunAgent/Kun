import { sha256 } from '@noble/hashes/sha2.js'
import { bytesToHex } from '@noble/hashes/utils.js'
import { legacyWhiteboardKey, threadWhiteboardKey, whiteboardScreenKey } from '../../../../kun/src/contracts/thread-whiteboard'
import type { CodeCanvasDesignSurface } from './code-canvas-design-surface'
import { designDocRefForThreadId } from './design-thread-registry'
import { normalizeDesignWorkspaceRoot } from './design-workspace-lifecycle'

const shortId = (key: string): string => bytesToHex(sha256(new TextEncoder().encode(key))).slice(0, 8)

export const threadDocumentId = (threadId: string): string => shortId(threadWhiteboardKey(threadId))
export const legacyDesignId = (threadId: string, title: string): string => shortId(legacyWhiteboardKey(threadId, title))
export const threadScreenId = (documentId: string, name: string): string => shortId(whiteboardScreenKey(documentId, name))
export const threadBoardId = (documentId: string): string => shortId(`thread-board\0${documentId}`)

export type ThreadWhiteboardTarget = NonNullable<CodeCanvasDesignSurface>

/** A view is not a binding. Never infer a thread's owner from the workspace's active document. */
export function resolveThreadWhiteboard(options: {
  surface: CodeCanvasDesignSurface
  workspaceRoot: string
  activeThreadId: string | null
  designTaskActive?: boolean
  designDocumentId?: string
  boardArtifactId?: string
  preview?: boolean
}): ThreadWhiteboardTarget | null {
  const threadId = options.activeThreadId?.trim()
  const workspaceRoot = normalizeDesignWorkspaceRoot(options.workspaceRoot)
  if (!threadId || !workspaceRoot.trim()) return null
  const ref = designDocRefForThreadId(threadId)
  const registryId = ref && normalizeDesignWorkspaceRoot(ref.workspaceRoot) === workspaceRoot ? ref.docId : undefined
  const bound = options.designDocumentId?.trim() || registryId
  const boardId = options.boardArtifactId?.trim()
  const cached = options.surface
  const view = cached?.threadId === threadId && normalizeDesignWorkspaceRoot(cached.workspaceRoot) === workspaceRoot &&
    (cached.surfaceKind ?? 'kun-design') === 'kun-design' ? cached : null
  if (view?.readOnly && options.preview !== false &&
      (!bound || view.canonicalDocumentId === bound || view.documentId === bound)) return view
  if (!bound && !view && options.designTaskActive) return null // waiting for a locked target
  // The continuation of an explicitly cloned drawing is writable before the
  // first turn locks its profile. A cached title-keyed card is not a binding.
  if (!bound && view && !view.readOnly && (view.boardArtifactId || view.continuationOperationId)) return view
  const documentId = bound || threadDocumentId(threadId)
  return {
    surfaceKind: 'kun-design', threadId, workspaceRoot, documentId,
    ...(boardId ? { boardArtifactId: boardId } : {})
  }
}
