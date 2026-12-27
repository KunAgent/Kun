import { create } from 'zustand'
import {
  readBrowserStorageItem,
  removeBrowserStorageItem,
  writeBrowserStorageItem
} from '../lib/browser-storage'

/** Last explicit view (including a read-only preview or an in-flight fork).
 * This cache is not the owner of the conversation whiteboard. The thread
 * resolver recovers that owner even when this entry belongs to another chat.
 * Old surfaceKind values remain readable for persisted v2 entries only.
 */
export type CodeCanvasDesignSurface = {
  surfaceKind?: 'kun-canvas' | 'kun-design' | 'kun-whiteboards'
  threadId: string
  workspaceRoot: string
  documentId: string
  boardArtifactId?: string
  /** Browsing a non-canonical drawing never changes the task's writable target. */
  readOnly?: boolean
  canonicalDocumentId?: string
  /** Durable local clone marker consumed by the first accepted Design turn. */
  continuationOperationId?: string
} | null

type CodeCanvasDesignSurfaceState = {
  surface: CodeCanvasDesignSurface
  showDesignDocument: (
    threadId: string,
    workspaceRoot: string,
    documentId: string,
    options?: {
      surfaceKind?: 'kun-canvas' | 'kun-design' | 'kun-whiteboards'
      boardArtifactId?: string
      readOnly?: boolean
      canonicalDocumentId?: string
      continuationOperationId?: string
    }
  ) => void
  clearDesignSurface: () => void
  /**
   * Atomically restore a previously captured target after a failed Design
   * send deleted its provisional document. `null` clears the cache so the
   * Code whiteboard falls back to the thread canvas instead of permanently
   * mounting a deleted Design document.
   */
  restoreDesignSurface: (previous: CodeCanvasDesignSurface) => void
}

const CODE_CANVAS_DESIGN_SURFACE_KEY = 'kun.codeCanvas.designSurface.v2'

function readPersistedSurface(): CodeCanvasDesignSurface {
  const raw = readBrowserStorageItem(CODE_CANVAS_DESIGN_SURFACE_KEY)
  if (!raw) return null
  try {
    const parsed = JSON.parse(raw) as Partial<NonNullable<CodeCanvasDesignSurface>>
    const threadId = parsed.threadId?.trim() ?? ''
    const workspaceRoot = parsed.workspaceRoot?.trim() ?? ''
    const documentId = parsed.documentId?.trim() ?? ''
    const boardArtifactId = parsed.boardArtifactId?.trim() ?? ''
    const canonicalDocumentId = parsed.canonicalDocumentId?.trim() ?? ''
    const continuationOperationId = parsed.continuationOperationId?.trim() ?? ''
    return threadId && workspaceRoot && documentId
      ? {
          threadId, workspaceRoot, documentId,
          surfaceKind: parsed.surfaceKind ?? 'kun-design',
          ...(boardArtifactId ? { boardArtifactId } : {}),
          ...(parsed.readOnly === true ? { readOnly: true } : {}),
          ...(canonicalDocumentId ? { canonicalDocumentId } : {}),
          ...(continuationOperationId ? { continuationOperationId } : {})
        }
      : null
  } catch {
    return null
  }
}

export const useCodeCanvasDesignSurface = create<CodeCanvasDesignSurfaceState>((set) => ({
  surface: readPersistedSurface(),
  showDesignDocument: (threadId, workspaceRoot, documentId, options) => {
    const surface = {
      threadId, workspaceRoot, documentId,
      surfaceKind: options?.surfaceKind ?? 'kun-design',
      ...(options?.boardArtifactId ? { boardArtifactId: options.boardArtifactId } : {}),
      ...(options?.readOnly ? { readOnly: true } : {}),
      ...(options?.canonicalDocumentId ? { canonicalDocumentId: options.canonicalDocumentId } : {}),
      ...(options?.continuationOperationId
        ? { continuationOperationId: options.continuationOperationId }
        : {})
    }
    writeBrowserStorageItem(CODE_CANVAS_DESIGN_SURFACE_KEY, JSON.stringify(surface))
    set({ surface })
  },
  clearDesignSurface: () => {
    removeBrowserStorageItem(CODE_CANVAS_DESIGN_SURFACE_KEY)
    set({ surface: null })
  },
  restoreDesignSurface: (previous) => {
    if (!previous) {
      removeBrowserStorageItem(CODE_CANVAS_DESIGN_SURFACE_KEY)
      set({ surface: null })
      return
    }
    writeBrowserStorageItem(CODE_CANVAS_DESIGN_SURFACE_KEY, JSON.stringify(previous))
    set({ surface: previous })
  }
}))
