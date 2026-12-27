import { useEffect } from 'react'
import i18n from '../../i18n'
import {
  projectFocusedDocument,
  writeDocumentKey
} from '../../write/write-editor-layout'
import { snapshotEncoding, startWriteWorkspaceFileWatch } from '../../write/write-file-watch'
import { startWriteOfficeSessionWatch } from '../../write/write-office-session-watch'
import { emptySelection, pathsEqual } from '../../write/write-workspace-store-helpers'
import { isWriteWorkspaceSaveContentPending } from '../../write/write-save-coordinator'
import {
  useWriteWorkspaceStore,
  type WriteDocumentSession,
  type WriteEditorLayoutV1
} from '../../write/write-workspace-store'
import type { WorkspaceOfficePreviewSuccess } from '@shared/office-document'

type Options = {
  workspaceRoot: string
  editorLayout: WriteEditorLayoutV1
}

type OfficeWatchIdentity = { workspaceRoot: string; documentEpoch: number; sourceSha256?: string }
const spreadsheetRebaseGenerations = new Map<string, number>()

export function useWriteEditorGroupFileWatches({ workspaceRoot, editorLayout }: Options): void {
  const visibleKey = editorLayout.groups
    .map((group) => group.activePath ?? '')
    .filter(Boolean)
    .sort()
    .join('\0')
  const watchIdentity = useWriteWorkspaceStore((state) => editorLayout.groups.map((group) => {
    const document = group.activePath ? state.documentsByPath[writeDocumentKey(group.activePath)] : null
    return document ? `${document.documentEpoch}:${document.fileEncoding ?? ''}` : ''
  }).join('\0'))

  useEffect(() => {
    if (!workspaceRoot.trim()) return
    if (
      typeof window.kunGui?.watchWorkspaceFile !== 'function' ||
      typeof window.kunGui?.unwatchWorkspaceFile !== 'function' ||
      typeof window.kunGui?.onWorkspaceFileChanged !== 'function'
    ) return

    const state = useWriteWorkspaceStore.getState()
    const paths = [...new Set(state.editorLayout.groups.map((group) => group.activePath).filter((path): path is string => Boolean(path)))]
    const cleanups = paths.flatMap((path) => {
      const document = state.documentsByPath[writeDocumentKey(path)]
      if (!document || document.kind === 'pdf' || document.kind === 'latex') return []
      if (document.kind === 'office') {
        const identity: OfficeWatchIdentity = {
          workspaceRoot, documentEpoch: document.documentEpoch, sourceSha256: document.spreadsheetSourceSha256
        }
        return [startWriteOfficeSessionWatch({
          api: window.kunGui,
          workspaceRoot,
          path,
          callbacks: {
            onLoading: (officeLoading) => {
              if (officeLoading) {
                const current = useWriteWorkspaceStore.getState().documentsByPath[writeDocumentKey(path)]
                if (current?.documentEpoch === identity.documentEpoch) identity.sourceSha256 = current.spreadsheetSourceSha256
              }
              patchOfficeDocument(path, { officeLoading }, identity)
            },
            onAgentEditing: (officeAgentEditing) => patchOfficeDocument(path, { officeAgentEditing }, identity),
            onRefreshError: (officeRefreshError) => patchOfficeDocument(path, { officeRefreshError }, identity),
            onPreview: (officePreview) => {
              void reconcileWriteOfficePreview(path, officePreview, identity)
            }
          }
        })]
      }
      return [startWriteWorkspaceFileWatch({
        api: window.kunGui,
        workspaceRoot,
        path,
        kind: document.kind === 'image' ? 'image' : 'text',
        preferredEncoding: document.fileEncoding,
        onTextSnapshot: (snapshot) => {
          useWriteWorkspaceStore.setState((current) => {
            const key = writeDocumentKey(path)
            const latest = current.documentsByPath[key]
            if (!latest || latest.documentEpoch !== document.documentEpoch || current.workspaceRoot !== workspaceRoot ||
              (latest.kind !== 'text' && latest.kind !== 'code')) return {}
            if (snapshot.message) {
              const documentsByPath = {
                ...current.documentsByPath,
                [key]: {
                  ...latest,
                  fileError: snapshot.message,
                  saveStatus: latest.kind === 'text' ? 'error' as const : 'saved' as const
                }
              }
              return { documentsByPath, ...projectFocusedDocument(current.editorLayout, documentsByPath) }
            }
            if (typeof snapshot.content !== 'string') return {}
            const content = snapshot.content
            const fileEncoding = snapshotEncoding(latest.fileEncoding, snapshot.encoding, content)
            if (latest.kind === 'code') {
              const documentsByPath = {
                ...current.documentsByPath,
                [key]: {
                  ...latest,
                  fileContent: content,
                  persistedContent: content,
                  fileEncoding,
                  fileSize: snapshot.size ?? content.length,
                  fileTruncated: snapshot.truncated === true,
                  fileError: null,
                  saveStatus: 'saved' as const
                }
              }
              return { documentsByPath, ...projectFocusedDocument(current.editorLayout, documentsByPath) }
            }
            if (isWriteWorkspaceSaveContentPending(workspaceRoot, path, content)) return {}
            const dirty = latest.fileContent !== latest.persistedContent
            if (dirty && snapshot.truncated) {
              const documentsByPath = { ...current.documentsByPath, [key]: {
                ...latest, saveStatus: 'error' as const, fileError: i18n.t('common:writeExternalChangeConflict')
              } }
              return { documentsByPath, ...projectFocusedDocument(current.editorLayout, documentsByPath) }
            }
            if (latest.pendingAgentReview && content === latest.persistedContent) return {}
            if (dirty && content !== latest.persistedContent && content !== latest.fileContent) {
              const documentsByPath = {
                ...current.documentsByPath,
                [key]: {
                  ...latest,
                  persistedContent: content,
                  fileEncoding,
                  saveStatus: 'error' as const,
                  pendingAgentReview: {
                    workspaceRoot,
                    filePath: path,
                    documentEpoch: latest.documentEpoch,
                    nextContent: content
                  },
                  reviewActive: true,
                  fileError: i18n.t('common:writeExternalChangeConflict')
                }
              }
              return { documentsByPath, ...projectFocusedDocument(current.editorLayout, documentsByPath) }
            }
            const documentsByPath = {
              ...current.documentsByPath,
              [key]: {
                ...latest,
                fileContent: dirty ? latest.fileContent : content,
                ...(latest.pendingAgentReview && content === latest.fileContent ? { pendingAgentReview: null, reviewActive: false } : {}),
                persistedContent: content,
                fileEncoding,
                fileSize: snapshot.size ?? content.length,
                fileTruncated: snapshot.truncated === true,
                saveStatus: dirty && latest.fileContent !== content ? 'dirty' as const : 'saved' as const,
                fileError: null
              }
            }
            return { documentsByPath, ...projectFocusedDocument(current.editorLayout, documentsByPath) }
          })
        },
        onImageChanged: () => {
          void window.kunGui.readWorkspaceImage({ path, workspaceRoot }).then((result) => {
            if (!result.ok) return
            useWriteWorkspaceStore.setState((current) => {
              const key = writeDocumentKey(path)
              const latest = current.documentsByPath[key]
              if (!latest || latest.kind !== 'image') return {}
              const documentsByPath = {
                ...current.documentsByPath,
                [key]: {
                  ...latest,
                  imageDataUrl: result.dataUrl,
                  imageMimeType: result.mimeType,
                  fileSize: result.size,
                  fileError: null
                }
              }
              return { documentsByPath, ...projectFocusedDocument(current.editorLayout, documentsByPath) }
            })
          })
        },
        onError: (message) => {
          useWriteWorkspaceStore.setState((current) => {
            const key = writeDocumentKey(path)
            const latest = current.documentsByPath[key]
            if (!latest) return {}
            const documentsByPath = { ...current.documentsByPath, [key]: { ...latest, fileError: message } }
            return { documentsByPath, ...projectFocusedDocument(current.editorLayout, documentsByPath) }
          })
        }
      })]
    })
    return () => cleanups.forEach((cleanup) => cleanup())
  }, [visibleKey, workspaceRoot, watchIdentity])
}

export async function reconcileWriteOfficePreview(
  path: string,
  officePreview: WorkspaceOfficePreviewSuccess,
  expectedIdentity?: OfficeWatchIdentity
): Promise<void> {
  const key = writeDocumentKey(path)
  const state = useWriteWorkspaceStore.getState()
  const initial = state.documentsByPath[key]
  if (!initial || initial.kind !== 'office') return
  const identity: OfficeWatchIdentity = expectedIdentity ? { ...expectedIdentity } : {
    workspaceRoot: state.workspaceRoot, documentEpoch: initial.documentEpoch
  }
  if (!pathsEqual(state.workspaceRoot, identity.workspaceRoot) || initial.documentEpoch !== identity.documentEpoch) return
  const authoritativeSha256 = initial.spreadsheetSourceSha256 || initial.officePreview?.sourceSha256 || ''
  // A request begun before a local save cannot roll its persisted baseline back.
  if (identity.sourceSha256 !== undefined && identity.sourceSha256 !== authoritativeSha256 &&
    officePreview.sourceSha256 !== authoritativeSha256) return
  const trueExternalSpreadsheet =
    officePreview.sourceFormat === 'xlsx' &&
    authoritativeSha256 !== officePreview.sourceSha256 &&
    initial.spreadsheetMutations.length > 0
  if (!trueExternalSpreadsheet) {
    patchOfficePreview(path, (latest) => applyWriteOfficePreviewUpdate(
      latest,
      officePreview,
      i18n.t('common:writeSpreadsheetExternalConflict')
    ), identity)
    return
  }

  const generation = (spreadsheetRebaseGenerations.get(key) ?? 0) + 1
  spreadsheetRebaseGenerations.set(key, generation)
  const mutationSignature = JSON.stringify(initial.spreadsheetMutations)
  try {
    const { evaluateSpreadsheetExternalRebase, spreadsheetConflictTargetLabel } =
      await import('../../lib/workspace-spreadsheet-rebase')
    const rebase = await evaluateSpreadsheetExternalRebase({
      preview: officePreview,
      mutations: initial.spreadsheetMutations,
      baseFingerprints: initial.spreadsheetMutationBaseFingerprints
    })
    if (spreadsheetRebaseGenerations.get(key) !== generation) return
    patchOfficePreview(path, (latest) => {
      const latestAuthoritativeSha256 = latest.spreadsheetSourceSha256 || latest.officePreview?.sourceSha256 || ''
      if (
        latestAuthoritativeSha256 !== authoritativeSha256 ||
        JSON.stringify(latest.spreadsheetMutations) !== mutationSignature
      ) return latest
      if (rebase.conflictTargets.length > 0) {
        const labels = rebase.conflictTargets.slice(0, 3).map(spreadsheetConflictTargetLabel)
        const message = i18n.t('common:writeSpreadsheetExternalConflictTargets', {
          count: rebase.conflictTargets.length,
          targets: labels.join(', ')
        })
        return {
          ...latest,
          spreadsheetConflictPreview: officePreview,
          spreadsheetConflictTargets: rebase.conflictTargets,
          spreadsheetConflictBaseFingerprints: rebase.externalBaseFingerprints,
          officeLoading: false,
          officeRefreshError: message,
          fileError: message,
          saveStatus: 'error'
        }
      }
      const accepted = applyWriteOfficePreviewUpdate(
        { ...latest, spreadsheetMutations: [] },
        officePreview,
        i18n.t('common:writeSpreadsheetExternalConflict')
      )
      return {
        ...accepted,
        spreadsheetMutations: latest.spreadsheetMutations,
        spreadsheetMutationBaseFingerprints: rebase.externalBaseFingerprints,
        spreadsheetConflictTargets: [],
        spreadsheetConflictBaseFingerprints: {},
        saveStatus: 'dirty',
        fileError: null,
        officeRefreshError: null
      }
    }, identity)
  } catch (error) {
    if (spreadsheetRebaseGenerations.get(key) !== generation) return
    const message = error instanceof Error ? error.message : String(error)
    patchOfficeDocument(path, { officeLoading: false, officeRefreshError: message }, identity)
  }
}

function patchOfficePreview(
  path: string,
  update: (document: WriteDocumentSession) => WriteDocumentSession,
  identity: OfficeWatchIdentity
): void {
  useWriteWorkspaceStore.setState((current) => {
    const key = writeDocumentKey(path)
    const latest = current.documentsByPath[key]
    if (!latest || latest.kind !== 'office' || latest.documentEpoch !== identity.documentEpoch ||
      !pathsEqual(current.workspaceRoot, identity.workspaceRoot)) return {}
    const next = update(latest)
    if (next === latest) return {}
    const documentsByPath = { ...current.documentsByPath, [key]: next }
    return { documentsByPath, ...projectFocusedDocument(current.editorLayout, documentsByPath) }
  })
}

export function applyWriteOfficePreviewUpdate(
  latest: WriteDocumentSession,
  officePreview: WorkspaceOfficePreviewSuccess,
  conflictMessage: string
): WriteDocumentSession {
  const authoritativeSha256 = latest.spreadsheetSourceSha256 || latest.officePreview?.sourceSha256 || ''
  const sourceChanged = authoritativeSha256 !== officePreview.sourceSha256
  const editableSpreadsheet = latest.officePreview?.sourceFormat === 'xlsx' || officePreview.sourceFormat === 'xlsx'
  if (
    sourceChanged &&
    editableSpreadsheet &&
    latest.spreadsheetMutations.length > 0 &&
    latest.saveStatus !== 'saving'
  ) {
    return {
      ...latest,
      spreadsheetConflictPreview: officePreview,
      officeLoading: false,
      officeRefreshError: conflictMessage,
      fileError: conflictMessage,
      saveStatus: 'error'
    }
  }
  return {
    ...latest,
    officePreview,
    spreadsheetSourceSha256: officePreview.sourceSha256,
    spreadsheetConflictPreview: null,
    officeLoading: false,
    officeRefreshError: null,
    fileError: null,
    fileSize: officePreview.size,
    ...(sourceChanged ? {
      officeSemanticText: '',
      officeSemanticSha256: '',
      officeSemanticTruncated: false,
      selection: emptySelection()
    } : {})
  }
}

function patchOfficeDocument(
  path: string,
  patch: Partial<Pick<
    import('../../write/write-workspace-store').WriteDocumentSession,
    'officeLoading' | 'officeAgentEditing' | 'officeRefreshError'
  >>,
  identity: OfficeWatchIdentity
): void {
  useWriteWorkspaceStore.setState((current) => {
    const key = writeDocumentKey(path)
    const latest = current.documentsByPath[key]
    if (!latest || latest.kind !== 'office' || latest.documentEpoch !== identity.documentEpoch ||
      !pathsEqual(current.workspaceRoot, identity.workspaceRoot)) return {}
    const documentsByPath = {
      ...current.documentsByPath,
      [key]: { ...latest, ...patch }
    }
    return { documentsByPath, ...projectFocusedDocument(current.editorLayout, documentsByPath) }
  })
}
