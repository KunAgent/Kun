import { readDesignOpenRequest, type DesignOpenRequestMetadata } from '../agent/design-open-request'
import type { ThreadWhiteboardTarget } from './thread-whiteboard'
import { migrateCodeWhiteboard, restoreThreadScreens } from './legacy-thread-whiteboard'
import { wasDesignDocumentRemoved } from './design-workspace-registry'
import { useChatStore } from '../store/chat-store'
import { useCodeCanvasDesignSurface } from './code-canvas-design-surface'
import { useDesignWorkspaceStore } from './design-workspace-store'
import { normalizeDesignWorkspaceRoot } from './design-workspace-lifecycle'
import { ensureDesignBoardArtifact, findDesignBoardArtifact, findDesignBoardArtifactById } from './design-board-artifact'
import { resolveThreadWhiteboard, threadBoardId, threadDocumentId } from './thread-whiteboard'
import { designDocumentResolvedEngine } from './design-types'

/** The submit path and card ingestion use the same owner as the panel, never the read-only preview. */
export function writableThreadBoard(workspaceRoot: string, threadId: string) {
  const thread = useChatStore.getState().threads?.find((item) => item.id === threadId)
  const locked = thread?.designProfile?.documentTarget
  const target = resolveThreadWhiteboard({
    workspaceRoot, activeThreadId: threadId, preview: false,
    surface: useCodeCanvasDesignSurface.getState().surface,
    designDocumentId: locked?.documentId, boardArtifactId: locked?.boardArtifactId
  })
  if (!target) throw new Error('A conversation and workspace are required for a whiteboard.')
  const state = useDesignWorkspaceStore.getState()
  const document = normalizeDesignWorkspaceRoot(state.workspaceRoot) === normalizeDesignWorkspaceRoot(workspaceRoot)
    ? state.documents.find((item) => item.id === target.documentId) : undefined
  const board = target.boardArtifactId
    ? findDesignBoardArtifactById(document?.artifacts ?? [], target.boardArtifactId)
    : findDesignBoardArtifact(document?.artifacts ?? [])
  return {
    ...target,
    defaultBoard: target.documentId === threadDocumentId(threadId) && !target.boardArtifactId,
    artifactId: target.boardArtifactId ?? board?.id ?? threadBoardId(target.documentId),
    baseDir: `.kun-design/${target.documentId}`,
    engine: document ? designDocumentResolvedEngine(document) : undefined,
    document
  }
}

// The panel, a card and live delivery can race on first open. Share the
// workspace load, not its caller's cancellation token or active selection.
let loading: { root: string; promise: Promise<void> } | undefined

async function hydrate(root: string, id: string, bound: boolean): Promise<void> {
  const store = useDesignWorkspaceStore.getState()
  const switching = normalizeDesignWorkspaceRoot(store.workspaceRoot) !== root
  if (switching) {
    store.setWorkspaceRoot(root)
    useDesignWorkspaceStore.setState({ settingsLoaded: false })
  }
  if (!switching && loading?.root === root) return loading.promise
  if (!switching && store.settingsLoaded && (!bound || store.documents.some((doc) => doc.id === id))) return
  const state = useDesignWorkspaceStore.getState()
  const promise = state.settingsLoaded ? state.rehydrateArtifacts() : state.loadDesignSettings()
  loading = { root, promise }
  try { await promise } finally {
    if (loading?.promise === promise) loading = undefined
  }
}

/** Select exactly the resolved document. Never create a replacement for an
 * unavailable locked board, and never let a stale load select another thread. */
export async function activateThreadWhiteboard(
  target: ThreadWhiteboardTarget,
  isCurrent: () => boolean,
  request?: DesignOpenRequestMetadata,
  live = false
): Promise<boolean> {
  const { documentId, threadId, boardArtifactId, readOnly } = target
  const root = normalizeDesignWorkspaceRoot(target.workspaceRoot)
  const store = useDesignWorkspaceStore.getState
  const valid = () => isCurrent() && normalizeDesignWorkspaceRoot(store().workspaceRoot) === root
  const active = () => valid() && store().activeDocumentId === documentId
  const canonical = documentId === threadDocumentId(threadId) && !boardArtifactId && !readOnly
  if (!isCurrent() || !root) return false
  await hydrate(root, documentId, !canonical)
  if (!valid() || wasDesignDocumentRemoved(root, documentId)) return false
  const chat = useChatStore.getState()
  const history = !readOnly && chat.activeThreadId === threadId && chat.threadLoadingId !== threadId
    ? chat.blocks.flatMap((block) => {
        const result = readDesignOpenRequest(block)
        return result?.status === 'ready' ? [result] : []
      }) : []
  const title = history[0]?.title || request?.title
  let doc = store().documents.find((item) => item.id === documentId)
  if (!doc && !canonical) return false
  if (canonical && !findDesignBoardArtifact(doc?.artifacts ?? [])) {
    const engine = await migrateCodeWhiteboard(root, threadId)
    if (!valid()) return false
    // A concurrent call may have created the document while we were reading.
    doc = store().documents.find((item) => item.id === documentId)
    if (!doc) {
      store().createDocument(title, { id: documentId, engine, ...(title ? { titleOrigin: 'generated' } : {}) })
    }
  }
  if (!active()) store().switchActiveDocument(documentId)
  if (!active()) return false
  if (readOnly) return true
  if (boardArtifactId && !findDesignBoardArtifactById(store().artifacts, boardArtifactId)) return false
  if (!boardArtifactId && !findDesignBoardArtifact(store().artifacts)) {
    const board = await ensureDesignBoardArtifact(root, documentId, canonical ? threadBoardId(documentId) : undefined)
    if (!active() || !board) return false
  }
  if (canonical && title && doc && doc.title === documentId && doc.titleOrigin !== 'user') {
    store().renameDocument(documentId, title, { titleOrigin: 'generated' })
  }
  await restoreThreadScreens({ root, threadId, documentId, history, request, live, active })
  return active()
}

/** A prompt can be submitted before React mounts the panel. In that case
 * complete the same migration first, and never apply it to a newly selected chat. */
export async function prepareThreadWhiteboardForPrompt(workspaceRoot: string, threadId: string) {
  const target = writableThreadBoard(workspaceRoot, threadId)
  const current = () => useChatStore.getState().activeThreadId === threadId
  if (!current()) return target
  const state = useDesignWorkspaceStore.getState()
  if (!target.document || state.activeDocumentId !== target.documentId ||
      target.document.artifacts.some((artifact) => artifact.reconstructed) ||
      !findDesignBoardArtifactById(target.document.artifacts, target.artifactId)) {
    if (!await activateThreadWhiteboard(target, current) || !current()) {
      throw new Error('The conversation whiteboard is unavailable or the active conversation changed.')
    }
    return writableThreadBoard(workspaceRoot, threadId)
  }
  return target
}
