import type {
  WorkspaceFileCreatePayload,
  WorkspaceFileCreateResult,
  WorkspaceFileReadResult,
  WorkspaceFileTarget,
  WorkspaceFileWritePayload,
  WorkspaceFileWriteResult
} from '@shared/workspace-file'
import type { DesignContext } from '../design-context'
import { buildDesignArtifactMarkdown } from '../design-artifact-markdown'
import type { DesignArtifact } from '../design-types'
import {
  prepareDesignPreviewFile,
  type PrepareDesignPreviewFileResult
} from '../design-preview-file'
import type { ResolvedDesignTurnTarget } from './target'
import { writeDesignWorkspaceFile } from '../design-persistence-coordinator'
import { stageTurnNotes } from './turn-notes'

export type DesignTurnSetupApi = {
  createWorkspaceFile?: (payload: WorkspaceFileCreatePayload) => Promise<WorkspaceFileCreateResult>
  readWorkspaceFile?: (options: WorkspaceFileTarget) => Promise<WorkspaceFileReadResult>
  writeWorkspaceFile?: (payload: WorkspaceFileWritePayload) => Promise<WorkspaceFileWriteResult>
}

export type PrepareDesignTurnFilesResult =
  | { ok: true; previewSource?: 'base' | 'skeleton'; notesWritten: boolean }
  | { ok: false; phase: 'preview' | 'notes'; message: string }

export type PrepareDesignTurnFilesOptions = {
  workspaceRoot: string
  promptText: string
  resolvedTarget: ResolvedDesignTurnTarget
  artifacts: readonly DesignArtifact[]
  designContext?: DesignContext
  api?: DesignTurnSetupApi
}

function currentSetupApi(api?: DesignTurnSetupApi): DesignTurnSetupApi | undefined {
  if (api) return api
  if (typeof window === 'undefined' || !window.kunGui) return undefined
  return {
    readWorkspaceFile: window.kunGui.readWorkspaceFile,
    createWorkspaceFile: window.kunGui.createWorkspaceFile,
    writeWorkspaceFile: (payload) => writeDesignWorkspaceFile(payload)
  }
}

function selectedContextForNotes(target: ResolvedDesignTurnTarget) {
  return target.visibleTargets.map((item) => ({
    kind: item.chip.kind,
    label: item.chip.label,
    detail: item.chip.detail
  }))
}

async function writeDesignNotes(options: {
  api: DesignTurnSetupApi | undefined
  workspaceRoot: string
  promptText: string
  resolvedTarget: ResolvedDesignTurnTarget
  artifacts: readonly DesignArtifact[]
  designContext?: DesignContext
}): Promise<{ ok: true; written: boolean } | { ok: false; message: string }> {
  const notesPath = options.resolvedTarget.designNotesPath
  const artifactId = options.resolvedTarget.htmlArtifactId ?? options.resolvedTarget.svgArtifactId
  const artifact = artifactId ? options.artifacts.find((item) => item.id === artifactId) : undefined
  if (!artifact || !notesPath || typeof options.api?.writeWorkspaceFile !== 'function') {
    return { ok: true, written: false }
  }
  const content = buildDesignArtifactMarkdown({
    artifact,
    designMdPath: notesPath,
    currentTurn: options.promptText,
    designContext: options.designContext,
    selectedContext: selectedContextForNotes(options.resolvedTarget)
  })
  const { workspaceRoot } = options
  const target = { path: notesPath, workspaceRoot }
  const reservation = options.resolvedTarget.reservation
  const api = options.api
  const writeFile = options.api.writeWorkspaceFile
  if (reservation) {
    // Keep the generated brief private to the waiter. A cancelled or rejected
    // request never writes DESIGN.md, even when cancellations arrive out of order.
    await stageTurnNotes(reservation, target, content, api)
    return { ok: true, written: false }
  }
  const write = await writeFile({ ...target, content }).catch((error: unknown): WorkspaceFileWriteResult => ({
    ok: false, message: error instanceof Error ? error.message : String(error)
  }))
  return write.ok ? { ok: true, written: true } : { ok: false, message: write.message }
}

export async function prepareDesignTurnFiles(
  options: PrepareDesignTurnFilesOptions
): Promise<PrepareDesignTurnFilesResult> {
  if (options.resolvedTarget.target === 'canvas') return { ok: true, notesWritten: false }
  const api = currentSetupApi(options.api)
  const { reservation, target } = options.resolvedTarget
  let preview: PrepareDesignPreviewFileResult
  if (reservation) {
    // The exact copy was created exclusively by the store. Never overwrite it
    // here, including when reusing a verified first-version skeleton.
    await reservation.validate()
    preview = { ok: true, source: options.resolvedTarget.basePath ? 'base' : 'skeleton' }
  } else if (target === 'svg') {
    const path = options.resolvedTarget.artifactRelativePath
    const prepared = await api?.readWorkspaceFile?.({ path, workspaceRoot: options.workspaceRoot })
    if (!prepared?.ok || prepared.truncated || !prepared.content.trim()) {
      return { ok: false, phase: 'preview', message: `SVG preview setup failed: ${path} is missing or incomplete.` }
    }
    preview = { ok: true, source: options.resolvedTarget.basePath ? 'base' : 'skeleton' }
  } else {
    preview = await prepareDesignPreviewFile(options.workspaceRoot, options.resolvedTarget.artifactRelativePath,
      options.resolvedTarget.basePath, api)
  }
  if (!preview.ok) return { ok: false, phase: 'preview', message: `Design preview setup failed: ${preview.message}` }
  const notes = await writeDesignNotes({ ...options, api })
  if (!notes.ok) return { ok: false, phase: 'notes', message: `Design notes setup failed: ${notes.message}` }
  return { ok: true, previewSource: preview.source, notesWritten: notes.written }
}
