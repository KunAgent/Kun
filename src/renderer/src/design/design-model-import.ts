import { buildDesign3dBoardHtml, type Design3dScene } from '@shared/design-3d'
import type { DesignModelPickResult } from '@shared/design-model-file'
import { SCULTA_STARTER } from '@shared/design-sculta'
import { BLENDER_STARTER } from '@shared/design-blender'
import { withNativeDialog } from '../lib/native-dialog-activity'
import { artifactRootKey } from '../artifacts/artifact-index'
import { canvasDocumentKey } from './canvas/canvas-persistence'
import { modelNode } from './design-model-placement'
import { useCanvasShapeStore } from './canvas/canvas-shape-store'
import {
  artifactDesignMdPath, artifactDirPath, artifactMetaPathOf, serializeArtifactMeta
} from './design-artifact-persistence'
import {
  documentDirPath, documentsIndexPath, flushPendingDocumentsIndexes, parseDocumentsIndex,
  serializeDocumentsIndex
} from './design-document-persistence'
import {
  deleteDesignWorkspaceEntry, flushDesignPersistenceQueue, writeDesignWorkspaceFile
} from './design-persistence-coordinator'
import { createDesignArtifactId, createDesignDocumentId, type DesignArtifact, type DesignDocument } from './design-types'
import { useDesignWorkspaceStore } from './design-workspace-store'
import { loadArtifactsForDoc } from './design-workspace-store/helpers'
import { wasDesignDocumentRemoved, wasDesignFolderRemoved } from './design-workspace-registry'

const importing = new Set<string>()

export type ModelImportTarget = {
  workspaceRoot: string
  starterTitle?: string
  presentation?: boolean
  scultaOnly?: boolean
  /** Bind a fresh print to its own Code whiteboard only after picker validation. */
  printOwner?: (artifactId: string, current: () => boolean) => Promise<{ documentId: string; workspaceRoot: string } | null>
  /** null starts a new library drawing, never the currently projected document. */
  documentId: string | null
  isCurrent: () => boolean
}

export function canImportDesignModel(): boolean {
  return typeof window !== 'undefined' && typeof window.kunGui?.pickDesignModel === 'function' &&
    typeof window.kunGui.readDesignModel === 'function' && typeof window.kunGui.finishDesignModelImport === 'function'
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
    if (!read.ok && read.code !== 'not_found') throw new Error(read.message)
    const index = read.ok && !read.truncated ? parseDocumentsIndex(read.content) : null
    if (read.ok && (!index || read.mtimeMs === undefined)) throw new Error('Invalid or incomplete Design index.')
    if (index?.documents.some(item => item.id === document.id)) throw new Error('Design document already exists.')
    const missing: DesignDocument[] = []
    if ((before?.documents.length || before?.settingsLoaded) && index) {
      const known = new Set(before.documents.map(item => item.id))
      for (const entry of index.documents) {
        if (known.has(entry.id) || wasDesignDocumentRemoved(workspaceRoot, entry.id)) continue
        const artifacts = await loadArtifactsForDoc(workspaceRoot, entry.id)
        if (!isCurrent()) return false
        missing.push({ ...entry, artifacts })
      }
    }
    const latest = localState()
    if (before?.documents !== latest?.documents || before?.workspaceFolders !== latest?.workspaceFolders ||
      before?.activeDocumentId !== latest?.activeDocumentId) continue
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
    // Project remote additions with their artifacts. Keep the live local
    // objects and active selection (edits may have landed during the write).
    const state = localState()
    if (state && (state.documents.length || state.settingsLoaded)) {
      const known = new Set(state.documents.map(item => item.id))
      const folders = new Set(state.workspaceFolders.map(folder => folder.id))
      const additions = [...missing, document].filter(item =>
        !known.has(item.id) && !wasDesignDocumentRemoved(workspaceRoot, item.id))
      const addedFolders = index?.folders.filter(folder =>
        !folders.has(folder.id) && !wasDesignFolderRemoved(workspaceRoot, folder.id)) ?? []
      useDesignWorkspaceStore.setState({
        documents: [...state.documents, ...additions],
        workspaceFolders: [...state.workspaceFolders, ...addedFolders]
      })
    }
    return true
  }
  if (!isCurrent()) return false
  throw new Error('Design index changed during import. Please retry.')
}

/** Run the same bounded parser as preview, without creating a WebGL context.
 * Keep Three.js off the regular 2D design startup path. */
async function validatePickedModel(workspaceRoot: string, path: string): Promise<void> {
  const [read, { loadDesignModel }, { disposeModel }] = await Promise.all([
    window.kunGui.readDesignModel!({ workspaceRoot, path }),
    import('./model-3d/load-model'),
    import('../components/design/model-3d/model-scene')
  ])
  if (!read.ok) throw new Error(read.message)
  const model = await loadDesignModel(read.bytes, path)
  disposeModel(model)
}

/** null means cancellation or an obsolete target. */
export async function importDesignModel(target: ModelImportTarget): Promise<string | null> {
  const { documentId } = target
  let workspaceRoot = target.workspaceRoot
  const key = artifactRootKey(workspaceRoot)
  let destinationKey = key
  if (target.printOwner && (documentId !== null || !target.scultaOnly)) return null
  if (!key || !canImportDesignModel() || importing.has(key)) return null
  const { pickDesignModel: pick, finishDesignModelImport: finish } = window.kunGui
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
  let importToken: string | undefined
  let committed = false
  try {
    const result: DesignModelPickResult | { ok: true; name: string; scene: Design3dScene } = target.starterTitle
      ? target.presentation
        ? { ok: true, name: `${target.starterTitle}.html`, scene: BLENDER_STARTER }
        : { ok: true, name: `${target.starterTitle}.sculta`, sculta: SCULTA_STARTER }
      : await withNativeDialog(() => pick!(target.scultaOnly ? { workspaceRoot, scultaOnly: true } : { workspaceRoot }))
    if (result.ok && 'importToken' in result) importToken = result.importToken
    if (!isCurrent()) return null
    if (!result.ok) {
      if (result.cancelled) return null
      throw new Error(result.message)
    }
    if (target.scultaOnly && !('sculta' in result)) throw new Error('Expected a .sculta file.')
    if ('path' in result) await validatePickedModel(workspaceRoot, result.path)
    if (!isCurrent()) return null
    const title = result.name.replace(/\.[^.]+$/, '').trim() || result.name
    const scene = 'scene' in result ? result.scene : 'sculta' in result
      ? { version: 1 as const, sculta: result.sculta } : { version: 1 as const, model: result.path }
    const html = buildDesign3dBoardHtml(scene, title)
    const id = createDesignArtifactId()
    let docId = documentId
    if (target.printOwner) {
      // The Sculta picker only returns source text. Reserve and publish the
      // drawing exclusively under the thread's final execution root.
      const owner = await target.printOwner(id, isCurrent)
      if (!owner || !isCurrent()) return null
      const ownerKey = artifactRootKey(owner.workspaceRoot)
      if (!ownerKey || (ownerKey !== key && importing.has(ownerKey))) return null
      destinationKey = ownerKey
      importing.add(destinationKey)
      workspaceRoot = owner.workspaceRoot
      docId = owner.documentId
    } else {
      docId ??= createDesignDocumentId()
    }
    if (!docId || !isCurrent()) return null
    if (!/^[A-Za-z0-9_-]+$/.test(docId)) throw new Error('Invalid drawing id.')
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
      committed = true
      await flushPendingDocumentsIndexes(workspaceRoot)
      await flushDesignPersistenceQueue(workspaceRoot)
    } else {
      committed = await appendLibraryDocument(workspaceRoot, {
        id: docId, title, titleOrigin: 'user', createdAt, updatedAt: createdAt, order: 0,
        activeArtifactId: id, artifacts: [artifact]
      }, isCurrent)
      if (!committed) return null
    }
    return isCurrent() ? docId : null
  } catch (error) {
    if (!isCurrent()) return null
    throw error
  } finally {
    unsubscribeCanvas()
    unsubscribeDesign()
    try {
      if (reserved && !committed) await deleteDesignWorkspaceEntry({ workspaceRoot, path: reserved })
      // Only after removing our staged board can main check for other references.
      // Do not undo a successful publication if the target changed during save.
      if (importToken) await finish!({ importToken, committed }).catch(() => false)
    } finally {
      importing.delete(destinationKey)
      importing.delete(key)
    }
  }
}
