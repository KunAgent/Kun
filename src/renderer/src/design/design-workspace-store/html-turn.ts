import { initialVersionBusy } from './version-claims'
import { defaultPreviewNodeSizeForDesignTarget, normalizeDesignTarget } from '../design-context'
import {
  artifactDesignMdPath,
  artifactDesignMdPathOf,
  artifactDirPath,
  artifactDirOf
} from '../design-artifact-persistence'
import {
  createDesignArtifactId,
  currentDesignArtifactVersion,
  designArtifactVersionNumber,
  defaultDesignArtifactNode
} from '../design-types'
import type { DesignArtifact } from '../design-types'
import type { DesignWorkspaceState } from '../design-workspace-store-types'
import { buildDesignPreviewSkeleton, readDesignHtmlBase, takeDeferredScreen } from '../design-preview-file'
import { reserveTurnVersion, type TurnReservation } from './turn-reservation'
import { assertTurnPrepareContext } from './turn-context'
import {
  deleteDesignWorkspaceEntry,
  pendingDesignFileOperation,
  writeDesignWorkspaceFile
} from '../design-persistence-coordinator'

type SetDesignWorkspaceState = (
  partial:
    | Partial<DesignWorkspaceState>
    | ((state: DesignWorkspaceState) => Partial<DesignWorkspaceState>)
) => void

type PrepareHtmlTurnOptions = {
  forceNew?: boolean
  artifactId?: string
  baseVersionId?: string
  activate?: boolean
  reusePendingInitial?: boolean
  deferCommit?: boolean
}

type PrepareHtmlTurnArgs = {
  brief: string
  options?: PrepareHtmlTurnOptions
  get: () => DesignWorkspaceState
  set: SetDesignWorkspaceState
  persistIndex: () => void
}

type PreparedHtmlTurn = {
  reservation?: TurnReservation
  artifactId: string
  relativePath: string
  basePath?: string
  designMdPath: string
}

function createHtmlArtifactTitle(text: string): string {
  return text.length > 48 ? `${text.slice(0, 48)}...` : text || 'Untitled design'
}

function buildInitialHtmlArtifact(
  docId: string,
  artifactId: string,
  text: string,
  createdAt: string,
  index: number,
  designTarget: DesignWorkspaceState['designContext']['designTarget']
): DesignArtifact {
  const relativePath = `${artifactDirPath(docId, artifactId)}/v1.html`
  const designMdPath = artifactDesignMdPath(docId, artifactId)
  return {
    id: artifactId,
    kind: 'html',
    title: createHtmlArtifactTitle(text),
    relativePath,
    createdAt,
    updatedAt: createdAt,
    versions: [{ id: `${artifactId}-v1`, relativePath, createdAt, summary: text }],
    designMdPath,
    previewStatus: 'pending',
    node: {
      ...defaultDesignArtifactNode(index),
      ...defaultPreviewNodeSizeForDesignTarget(normalizeDesignTarget(designTarget ?? 'web'))
    }
  }
}

export async function prepareDesignHtmlTurn({
  brief,
  options = {},
  get,
  set,
  persistIndex
}: PrepareHtmlTurnArgs): Promise<PreparedHtmlTurn> {
  const text = brief.trim()
  const docId = get().ensureActiveDocument()
  const state = get()
  const active = state.artifacts.find((item) => item.id === state.activeArtifactId) ?? null
  const target = options.artifactId
    ? state.artifacts.find((item) => item.id === options.artifactId) ?? null
    : active
  const activeHtml = !options.forceNew && target?.kind === 'html' ? target : null
  const createdAt = new Date().toISOString()

  if (!activeHtml && (options.baseVersionId || (options.artifactId && !options.forceNew))) {
    throw new Error('The selected screen is no longer available.')
  }
  if (activeHtml) {
    const context = { workspaceRoot: state.workspaceRoot, documentId: docId }
    const { workspaceRoot } = context
    const base = activeHtml.versions.find(v => options.baseVersionId
      ? v.id === options.baseVersionId : v.relativePath === activeHtml.relativePath)
    if (options.baseVersionId && !base) throw new Error('The selected screen version is no longer available.')
    const basePath = base?.relativePath ?? activeHtml.relativePath
    const designMdPath = activeHtml.designMdPath ?? artifactDesignMdPathOf(activeHtml.relativePath)
    const initial = options.reusePendingInitial && activeHtml.versions.length === 1 && base &&
      activeHtml.previewStatus === 'pending' && !activeHtml.importedFromPath &&
      designArtifactVersionNumber(base) === 1 && basePath === activeHtml.relativePath
    await pendingDesignFileOperation(workspaceRoot, basePath)
    const api = typeof window !== 'undefined' ? window.kunGui : undefined
    if (initial && takeDeferredScreen(base)) {
      // Only a just-created ShapeOp reservation may lack its initial file.
      // Exclusive creation means an import or writer racing us always wins.
      if (!api?.createWorkspaceFile) throw new Error('Screen creation is unavailable.')
      const created = await api.createWorkspaceFile({ workspaceRoot, path: basePath, content: buildDesignPreviewSkeleton(basePath) })
      if (!created.ok && created.code !== 'already_exists') throw new Error(created.message)
    }
    const content = await readDesignHtmlBase(workspaceRoot, basePath)
    const placeholder = content === buildDesignPreviewSkeleton(basePath)
    const busy = base && initialVersionBusy(workspaceRoot, base)
    const reuse = initial && placeholder && !busy
    const waitingForInitial = !!(options.deferCommit && placeholder && busy)
    if (!reuse && !waitingForInitial && placeholder) {
      throw new Error(`The selected design version is still a placeholder: ${basePath}`)
    }
    const live = assertTurnPrepareContext(get, context).artifacts.find(a => a.id === activeHtml.id)
    if (live?.versions !== activeHtml.versions || live.relativePath !== activeHtml.relativePath) {
      throw new Error('The selected screen changed. Please retry.')
    }
    let relativePath = basePath
    let versions: DesignArtifact['versions'] = activeHtml.versions.map(v => ({ ...v, summary: text, initialClaimed: true }))
    if (!reuse) {
      if (!api?.createWorkspaceFile) throw new Error('Exclusive screen version creation is unavailable.')
      const dir = artifactDirOf(activeHtml.relativePath)
      let number = Math.max(activeHtml.versions.length, designArtifactVersionNumber(activeHtml) ?? 0,
        ...activeHtml.versions.map(v => designArtifactVersionNumber(v) ?? 0)) + 1
      for (let attempt = 0; ; attempt++, number++) {
        if (attempt >= 100 || !Number.isSafeInteger(number)) throw new Error(`Cannot allocate a version in ${dir}`)
        relativePath = `${dir}/v${number}.html`
        const created = await api.createWorkspaceFile({ workspaceRoot, path: relativePath, content })
        if (created.ok) break
        if (created.code !== 'already_exists') throw new Error(`Cannot create ${relativePath}: ${created.message}`)
      }
      versions = [{ id: `${activeHtml.id}-v${number}`, ...(base ? { baseVersionId: base.id } : {}),
        relativePath, createdAt, summary: text }, ...activeHtml.versions]
    }
    const after: DesignArtifact = { ...live, relativePath, updatedAt: createdAt, versions, designMdPath, previewStatus: 'pending' }
    const reservation = reserveTurnVersion({ before: activeHtml, after, content, context, get, set, persistIndex,
      ...(!reuse ? { basePath, waitingForInitial } : {}),
      activate: options.activate !== false })
    if (!options.deferCommit) {
      try {
        assertTurnPrepareContext(get, context)
        await reservation.commit()
      } catch (error) {
        await reservation.rollback()
        throw error
      }
    }
    return { artifactId: activeHtml.id, relativePath, designMdPath, ...(!reuse ? { basePath } : {}),
      ...(options.deferCommit ? { reservation } : {}) }
  }

  const artifactId = createDesignArtifactId()
  const artifact = buildInitialHtmlArtifact(
    docId,
    artifactId,
    text,
    createdAt,
    state.artifacts.length,
    state.designContext.designTarget
  )
  get().upsertArtifact(artifact)
  if (options.activate === false) set({ activeArtifactId: state.activeArtifactId })
  return {
    artifactId,
    relativePath: artifact.relativePath,
    designMdPath: artifact.designMdPath ?? artifactDesignMdPath(docId, artifactId)
  }
}

export async function duplicateHtmlArtifact(
  artifactId: string,
  get: () => DesignWorkspaceState,
  options?: Parameters<DesignWorkspaceState['duplicateArtifact']>[1]
): Promise<void> {
  const state = get()
  const original = state.artifacts.find((item) => item.id === artifactId)
  const version = options?.versionId && original?.versions.find(v => v.id === options.versionId)
  if (options?.versionId && !version) return
  const source = original && version ? { ...original, relativePath: version.relativePath } : original
  const workspaceRoot = state.workspaceRoot
  const documentId = state.activeDocumentId
  if (
    !source ||
    source.kind !== 'html' ||
    !workspaceRoot ||
    !documentId ||
    typeof window.kunGui?.readWorkspaceFile !== 'function'
  ) {
    return
  }
  const contextMatches = (): boolean => {
    const current = get()
    return current.workspaceRoot === workspaceRoot && current.activeDocumentId === documentId
  }

  const read = await window.kunGui
    .readWorkspaceFile({ path: source.relativePath, workspaceRoot })
    .catch(() => null)
  if (!read || !read.ok || read.truncated || !contextMatches()) return

  const docId = documentId
  const createdAt = new Date().toISOString()
  const copyId = createDesignArtifactId()
  const relativePath = `${artifactDirPath(docId, copyId)}/v1.html`
  const designMdPath = artifactDesignMdPath(docId, copyId)
  const write = await writeDesignWorkspaceFile({ path: relativePath, workspaceRoot, content: read.content })
  if (!write.ok) return
  let notesWritten = false
  const rollbackCopy = async (): Promise<void> => {
    await deleteDesignWorkspaceEntry({ path: relativePath, workspaceRoot })
    if (notesWritten) await deleteDesignWorkspaceEntry({ path: designMdPath, workspaceRoot })
  }
  if (!contextMatches()) {
    await rollbackCopy()
    return
  }

  const sourceDesignMdPath = source.designMdPath ?? artifactDesignMdPathOf(source.relativePath)
  const designNotes = await window.kunGui
    .readWorkspaceFile({ path: sourceDesignMdPath, workspaceRoot })
    .catch(() => null)
  if (designNotes?.ok && !designNotes.truncated) {
    const notesWrite = await writeDesignWorkspaceFile({
      path: designMdPath,
      workspaceRoot,
      content: designNotes.content
    })
    notesWritten = notesWrite.ok
  }
  if (!contextMatches()) {
    await rollbackCopy()
    return
  }

  const sourceNode =
    source.node ?? defaultDesignArtifactNode(state.artifacts.findIndex((item) => item.id === source.id))
  const sourceSummary = currentDesignArtifactVersion(source)?.summary ?? ''
  get().upsertArtifact({
    id: copyId,
    kind: 'html',
    title: `${source.title} copy`,
    relativePath,
    createdAt,
    updatedAt: createdAt,
    versions: [{ id: `${copyId}-v1`, relativePath, createdAt, summary: sourceSummary }],
    designMdPath,
    previewStatus: 'ready',
    node: { ...sourceNode, x: sourceNode.x + 44, y: sourceNode.y + 44, ...options?.position, boardHidden: false }
  })
}
