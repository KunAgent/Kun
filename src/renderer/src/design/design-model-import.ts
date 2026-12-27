import { buildDesign3dBoardHtml } from '@shared/design-3d'
import { withNativeDialog } from '../lib/native-dialog-activity'
import { artifactRootKey } from '../artifacts/artifact-index'
import { canvasDocumentKey } from './canvas/canvas-persistence'
import { placeRectInViewportAvoiding } from './canvas/canvas-placement'
import { useCanvasShapeStore } from './canvas/canvas-shape-store'
import { shapeGeometry } from './canvas/canvas-types'
import { useCanvasViewportStore } from './canvas/canvas-viewport-store'
import {
  artifactDesignMdPath, artifactDirPath, artifactMetaPathOf, serializeArtifactMeta
} from './design-artifact-persistence'
import {
  documentDirPath, documentsIndexPath, flushPendingDocumentsIndexes, parseDocumentsIndex,
  persistDocumentsIndex, serializeDocumentsIndex
} from './design-document-persistence'
import {
  deleteDesignWorkspaceEntry, flushDesignPersistenceQueue, writeDesignWorkspaceFile
} from './design-persistence-coordinator'
import { createDesignArtifactId, createDesignDocumentId, type DesignArtifact, type DesignDocument } from './design-types'
import { useDesignWorkspaceStore } from './design-workspace-store'

const SIZE = { width: 1100, height: 750 }
const importing = new Set<string>()

type ModelImportTarget = {
  workspaceRoot: string
  /** null starts a new library drawing, never the currently projected document. */
  documentId: string | null
  isCurrent: () => boolean
}

export function canImportDesignModel(): boolean {
  return typeof window !== 'undefined' && typeof window.kunGui?.pickDesignModel === 'function'
}

function modelNode(onCanvas: boolean): DesignArtifact['node'] {
  const { document } = useCanvasShapeStore.getState()
  const rect = onCanvas ? placeRectInViewportAvoiding(
    SIZE, useCanvasViewportStore.getState().vbox,
    Object.values(document.objects)
      .filter(shape => shape.visible && shape.id !== document.rootId)
      .map(shape => shapeGeometry(shape).selrect)
  ) : { ...SIZE, x: 0, y: 0 }
  return { ...rect, sizeMode: 'manual', viewMode: 'preview' }
}

/** Publish only after HTML and metadata exist. Never switch the global Design
 * store just to edit a different project's index, or serialize that store over it. */
async function appendLibraryDocument(
  workspaceRoot: string, document: DesignDocument, isCurrent: () => boolean
): Promise<boolean> {
  const path = documentsIndexPath()
  const api = window.kunGui
  const localState = () => {
    const state = useDesignWorkspaceStore.getState()
    return artifactRootKey(state.workspaceRoot) === artifactRootKey(workspaceRoot) ? state : null
  }
  for (let attempt = 0; attempt < 4 && isCurrent(); attempt++) {
    const before = localState()
    const queueRoot = before?.workspaceRoot || workspaceRoot
    await flushPendingDocumentsIndexes(queueRoot)
    await flushDesignPersistenceQueue(queueRoot)
    const read = await api.readWorkspaceFile({ workspaceRoot, path })
    if (!isCurrent()) return false
    const latest = localState()
    if (before?.documents !== latest?.documents || before?.workspaceFolders !== latest?.workspaceFolders ||
      before?.activeDocumentId !== latest?.activeDocumentId) continue
    if (!read.ok && read.code !== 'not_found') throw new Error(read.message)
    const index = read.ok && !read.truncated ? parseDocumentsIndex(read.content) : null
    if (read.ok && (!index || read.mtimeMs === undefined)) throw new Error('Invalid or incomplete Design index.')
    if (index?.documents.some(item => item.id === document.id)) throw new Error('Design document already exists.')
    document.order = (index?.documents ?? []).reduce((max, item) => Math.max(max, item.order), -1) + 1
    const fresh = serializeDocumentsIndex([document], document.id)
    // Preserve even unknown fields, folders and the previous active document.
    let content = fresh
    if (read.ok) {
      const raw = JSON.parse(read.content)
      raw.documents.push(JSON.parse(fresh).documents[0])
      raw.activeDocumentId ??= document.id
      content = `${JSON.stringify(raw, null, 2)}\n`
    }
    const result = read.ok
      ? await writeDesignWorkspaceFile({ workspaceRoot, path, content, expectedMtimeMs: read.mtimeMs })
      : await api.createWorkspaceFile({ workspaceRoot, path, content })
    if (!result.ok) {
      if (result.code === 'modified_on_disk' || result.code === 'already_exists') continue
      throw new Error(result.message)
    }
    // A later store save must include the new document too. Leave unloaded
    // projects unloaded; opening one hydrates its complete index from disk.
    const state = localState()
    if (state?.documents.length && !state.documents.some(item => item.id === document.id)) {
      const documents = [...state.documents, document]
      useDesignWorkspaceStore.setState({ documents })
      const changed = state.documents !== before?.documents || state.workspaceFolders !== before?.workspaceFolders ||
        state.activeDocumentId !== before?.activeDocumentId
      if (changed && !state.drawingCreationOpen && !state.drawingCreationDocumentId &&
        !index?.documents.some(entry => !documents.some(doc => doc.id === entry.id))) {
        persistDocumentsIndex(state.workspaceRoot, documents, state.activeDocumentId, state.workspaceFolders)
      }
    }
    return true
  }
  if (!isCurrent()) return false
  throw new Error('Design index changed during import. Please retry.')
}

/** null means cancellation or an obsolete target. Only our newly reserved
 * directory is disposable; the picked .kun/design-models asset can be shared. */
export async function importDesignModel(target: ModelImportTarget): Promise<string | null> {
  const { workspaceRoot, documentId } = target
  const key = artifactRootKey(workspaceRoot)
  const pick = typeof window === 'undefined' ? undefined : window.kunGui?.pickDesignModel
  if (!key || !pick || importing.has(key)) return null
  const boardKey = useCanvasShapeStore.getState().documentKey
  const matchesBoard = (): boolean => {
    if (documentId === null) return true
    const state = useDesignWorkspaceStore.getState()
    return /^[A-Za-z0-9_-]+$/.test(documentId) && artifactRootKey(state.workspaceRoot) === key &&
      state.activeDocumentId === documentId && !state.drawingCreationOpen && !state.drawingHistoryMutation &&
      state.documents.some(item => item.id === documentId) &&
      useCanvasShapeStore.getState().documentKey === boardKey && state.artifacts.some(item =>
        item.kind === 'canvas' && canvasDocumentKey(workspaceRoot, item.id, documentDirPath(documentId)) === boardKey)
  }
  let stale = false
  const checkBoard = (): void => { if (!matchesBoard()) stale = true }
  const isCurrent = () => !stale && target.isCurrent() && matchesBoard()
  if (!target.isCurrent()) return null
  if (!matchesBoard()) throw new Error('The design board is not ready.')
  importing.add(key)
  const unsubscribeDesign = useDesignWorkspaceStore.subscribe(checkBoard)
  const unsubscribeCanvas = useCanvasShapeStore.subscribe(checkBoard)
  let reserved: string | null = null
  try {
    const result = await withNativeDialog(() => pick({ workspaceRoot }))
    if (!isCurrent()) return null
    if (!result.ok) {
      if (result.cancelled) return null
      throw new Error(result.message)
    }
    const title = result.name.replace(/\.[^.]+$/, '').trim() || result.name
    const html = buildDesign3dBoardHtml({ version: 1, model: result.path }, title)
    const docId = documentId ?? createDesignDocumentId()
    const id = createDesignArtifactId()
    const dir = artifactDirPath(docId, id)
    const relativePath = `${dir}/v1.html`
    if (documentId === null) {
      const root = await window.kunGui.createWorkspaceDirectory({ workspaceRoot, path: '.kun-design' })
      if (!root.ok && root.code !== 'already_exists') throw new Error(root.message)
      if (!isCurrent()) return null
    }
    const path = documentId === null ? documentDirPath(docId) : dir
    const created = await window.kunGui.createWorkspaceDirectory({ workspaceRoot, path })
    if (!created.ok) throw new Error(created.message)
    reserved = path
    if (!isCurrent()) return null
    const written = await writeDesignWorkspaceFile({ workspaceRoot, path: relativePath, content: html })
    if (!written.ok) throw new Error(written.message)
    if (!isCurrent()) return null
    const createdAt = new Date().toISOString()
    const artifact: DesignArtifact = {
      id, kind: 'html', title, relativePath, createdAt, updatedAt: createdAt,
      versions: [{ id: `${id}-v1`, relativePath, createdAt, summary: '' }],
      designMdPath: artifactDesignMdPath(docId, id), previewStatus: 'ready', node: modelNode(documentId !== null)
    }
    const meta = await writeDesignWorkspaceFile({
      workspaceRoot, path: artifactMetaPathOf(relativePath), content: serializeArtifactMeta(artifact)
    })
    if (!meta.ok) throw new Error(meta.message)
    if (!isCurrent()) return null
    if (documentId !== null) {
      // The viewport sync owns frame creation, canvas persistence and zoom-to-fit.
      const store = useDesignWorkspaceStore.getState()
      store.upsertArtifact({ ...artifact, node: modelNode(true) })
      reserved = null
      await flushPendingDocumentsIndexes(workspaceRoot)
      await flushDesignPersistenceQueue(workspaceRoot)
    } else {
      const committed = await appendLibraryDocument(workspaceRoot, {
        id: docId, title, titleOrigin: 'user', createdAt, updatedAt: createdAt, order: 0,
        activeArtifactId: id, artifacts: [artifact]
      }, isCurrent)
      if (!committed) return null
      reserved = null
    }
    return isCurrent() ? docId : null
  } catch (error) {
    if (!isCurrent()) return null
    throw error
  } finally {
    unsubscribeCanvas()
    unsubscribeDesign()
    if (reserved) await deleteDesignWorkspaceEntry({ workspaceRoot, path: reserved })
    importing.delete(key)
  }
}
