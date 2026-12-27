import { DESIGN_MODEL_BOARD_PATTERN, DESIGN_MODEL_MAX_BYTES } from '@shared/design-model-file'
import { checkScultaSource } from '@shared/design-sculta'
import { artifactRootKey } from '../artifacts/artifact-index'
import { withNativeDialog } from '../lib/native-dialog-activity'
import { artifactDirPath, artifactMetaPathOf, parseArtifactMeta, serializeArtifactMeta } from './design-artifact-persistence'
import { flushPendingDocumentsIndexes } from './design-document-persistence'
import { writeDesignWorkspaceFile } from './design-persistence-coordinator'
import { designArtifactVersionNumber, type DesignArtifact } from './design-types'
import { persistDesignWorkspaceIndex } from './design-workspace-index-persistence'
import { useDesignWorkspaceStore } from './design-workspace-store'
import { applyToActiveDoc } from './design-workspace-store/helpers'
import { modelNode } from './design-model-placement'

const saving = new Set<string>()
const changed = 'The model board changed during save. Please reopen it and try again.'

function checkSize(bytes: ArrayBuffer): void {
  if (!(bytes instanceof ArrayBuffer) || !bytes.byteLength || bytes.byteLength > DESIGN_MODEL_MAX_BYTES) {
    throw new Error('The model must be non-empty and no larger than 64 MiB.')
  }
}

export async function exportDesignModelGlb(bytes: ArrayBuffer, title: string): Promise<boolean> {
  checkSize(bytes)
  const save = window.kunGui?.exportDesignModel
  if (!save) throw new Error('Model export is unavailable.')
  const stem = title.trim().replace(/\.(glb|gltf|obj|stl)$/i, '').replace(/[/\\:\p{Cc}\p{Cf}]+/gu, '-').trim()
  const filename = `${Array.from(stem).slice(0, 60).join('') || 'model'}.glb`
  const result = await withNativeDialog(() => save({ bytes, filename }))
  if (result.ok) return true
  if (result.canceled) return false
  throw new Error(result.message || 'Unable to export this GLB model.')
}

/** relativePath is the saved HTML snapshot being edited, never a GLB destination.
 * A parametric revision stores the tested source, never a flattened preview. */
export async function saveDesignModelVersion(
  workspaceRoot: string, relativePath: string, model: ArrayBuffer | { sculta: string }, title: string,
  onSaved?: (relativePath: string) => void
): Promise<void> {
  if (model instanceof ArrayBuffer) checkSize(model)
  else checkScultaSource(model.sculta)
  const payload = model instanceof ArrayBuffer ? { bytes: model } : { sculta: model.sculta }
  const api = window.kunGui
  const stage = api?.stageDesignModelVersion
  const finish = api?.finishDesignModelImport
  if (!stage || !finish || !api.readWorkspaceFile || !api.writeWorkspaceFile) throw new Error('Model saving is unavailable.')
  const store = useDesignWorkspaceStore
  const initial = store.getState()
  const rootKey = artifactRootKey(workspaceRoot)
  const docId = initial.activeDocumentId
  const board = initial.artifacts.find(item => item.kind === 'html' && item.relativePath === relativePath)
  const base = board?.versions.find(version => version.relativePath === relativePath)
  if (!rootKey || artifactRootKey(initial.workspaceRoot) !== rootKey || !docId || !board || !base ||
    !DESIGN_MODEL_BOARD_PATTERN.test(relativePath) || !relativePath.startsWith(`${artifactDirPath(docId, board.id)}/`)) {
    throw new Error('Select a saved model board in the current drawing.')
  }
  const path = artifactMetaPathOf(relativePath)
  const key = `${rootKey}\0${path}`
  if (saving.has(key)) throw new Error('This model is already being saved.')
  workspaceRoot = initial.workspaceRoot
  let stale = false
  const check = (): void => {
    const state = store.getState()
    if (state.workspaceRoot !== workspaceRoot || state.activeDocumentId !== docId || state.drawingCreationOpen ||
      state.drawingCreationDocumentId || state.drawingHistoryMutation || state.activeArtifactId !== initial.activeArtifactId ||
      !state.artifacts.includes(board) || !state.documents.find(doc => doc.id === docId)?.artifacts.includes(board)) stale = true
  }
  check()
  if (stale) throw new Error(changed)
  saving.add(key)
  const unsubscribe = store.subscribe(check) // Also catch switching away and back between awaits.
  let importToken: string | undefined
  let committed = false
  try {
    // Run the entire read/compare/publish inside the existing per-meta queue. Never
    // use upsertArtifact here: it schedules a second unconditional sidecar write.
    const result = await writeDesignWorkspaceFile({ workspaceRoot, path, content: '' }, {
      writeWorkspaceFile: async () => {
        if (stale) throw new Error(changed)
        const read = await api.readWorkspaceFile({ workspaceRoot, path })
        if (!read.ok) throw new Error(read.message)
        const disk = parseArtifactMeta(read.content, board.id, artifactDirPath(docId, board.id))
        if (stale || read.truncated || read.mtimeMs === undefined || disk?.kind !== 'html' ||
          disk.relativePath !== relativePath || disk.versions.length !== board.versions.length ||
          disk.versions.some((v, i) => v.relativePath !== board.versions[i].relativePath)) throw new Error(changed)
        const nextVersion = board.versions.reduce((n, v) => Math.max(n, designArtifactVersionNumber(v) ?? 0), 0) + 1
        const staged = await stage({ workspaceRoot, relativePath, ...payload, title: (title.trim() || board.title).slice(0, 512), nextVersion })
        if (!staged.ok) throw new Error(staged.message)
        importToken = staged.importToken
        if (stale || !Number.isSafeInteger(staged.version) || staged.version < nextVersion) throw new Error(changed)
        const createdAt = new Date().toISOString()
        const version = {
          id: `${board.id}-v${staged.version}`, baseVersionId: base.id,
          relativePath: `${artifactDirPath(docId, board.id)}/v${staged.version}.html`, createdAt, summary: ''
        }
        const next: DesignArtifact = {
          ...board, relativePath: version.relativePath, updatedAt: createdAt, previewStatus: 'ready',
          node: modelNode(true, board.node), versions: [version, ...board.versions]
        }
        const raw = JSON.parse(read.content)
        const content = serializeArtifactMeta({
          ...raw, relativePath: next.relativePath, updatedAt: createdAt, previewStatus: 'ready',
          node: { ...raw.node, ...next.node }, versions: [version, ...raw.versions]
        })
        const saved = await api.writeWorkspaceFile({ workspaceRoot, path, content, expectedMtimeMs: read.mtimeMs })
        if (!saved.ok) return saved
        if (stale) {
          // Only undo our own revision. Main retains both files if a later sidecar
          // references them, including when an IPC reply was lost.
          if (saved.mtimeMs !== undefined) {
            const restored = await api.writeWorkspaceFile({ workspaceRoot, path, content: read.content, expectedMtimeMs: saved.mtimeMs })
            if (!restored.ok) return restored
          }
          throw new Error(changed)
        }
        committed = true
        store.setState(state => applyToActiveDoc(state, items => items.map(item => item === board ? next : item)))
        onSaved?.(version.relativePath)
        persistDesignWorkspaceIndex(store.getState())
        return saved
      }
    })
    if (!result.ok) throw new Error(result.message)
    await flushPendingDocumentsIndexes(workspaceRoot)
  } finally {
    unsubscribe()
    try {
      if (importToken) await finish({ importToken, committed }).catch(() => false)
    } finally {
      saving.delete(key)
    }
  }
}
