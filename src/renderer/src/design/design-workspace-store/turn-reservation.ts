import { wasDesignArtifactRemoved, wasDesignDocumentRemoved } from '../design-workspace-registry'
import { claimInitial, versionFileGuard } from './version-claims'
import { deleteDesignWorkspaceEntry, pendingDesignFileOperation } from '../design-persistence-coordinator'
import { retireReplacedSnapshot } from './admission-journal'
import { commitAdmittedTurn } from './admitted-turns'
import type { DesignArtifact } from '../design-types'
import type { DesignWorkspaceState } from '../design-workspace-store-types'
import { applyToContextDocument, type TurnPrepareContext } from './turn-context'

export type TurnReservation = {
  preparedArtifact: DesignArtifact
  finishNotes?: (admitted: boolean) => Promise<void>
  validate: (atDispatch?: boolean) => Promise<void>
  commit: () => Promise<void>
  rollback: () => Promise<void>
}

// Never remove a pre-existing file or a copy that has since been edited.
export async function discardUnchangedCopy(
  workspaceRoot: string, path: string, content: string, expectedMtimeMs?: number
): Promise<void> {
  await pendingDesignFileOperation(workspaceRoot, path)
  const file = await window.kunGui.readWorkspaceFile({ workspaceRoot, path })
  if (!file.ok) {
    if (file.code === 'not_found') return
    throw new Error(file.message)
  }
  if (file.truncated || file.content !== content || (expectedMtimeMs != null && file.mtimeMs !== expectedMtimeMs) ||
      pendingDesignFileOperation(workspaceRoot, path)) return
  const result = await deleteDesignWorkspaceEntry({ workspaceRoot, path, expectedMtimeMs: file.mtimeMs })
  if (!result.ok) throw new Error(result.message)
}

/** Only a private file exists during admission. Publishing a version earlier
 * would also publish its frame, selection and history via canvas sync. */
export function reserveTurnVersion(options: {
  before: DesignArtifact
  after: DesignArtifact
  content: string
  basePath?: string
  waitingForInitial?: boolean
  context: TurnPrepareContext
  get: () => DesignWorkspaceState
  set: (update: (state: DesignWorkspaceState) => Partial<DesignWorkspaceState>) => void
  persistIndex: () => void
  activate: boolean
}): TurnReservation {
  const { before, after, context, get, set, content } = options
  const { workspaceRoot, documentId } = context
  const path = after.relativePath
  const initial = path === before.relativePath
  if (!initial) retireReplacedSnapshot(workspaceRoot, before, path)
  const release = initial ? claimInitial(workspaceRoot, path) : undefined
  const files = versionFileGuard({ workspaceRoot, path, content, basePath: options.basePath,
    waitingForInitial: options.waitingForInitial })
  let settled = false
  function current() {
    const state = get()
    return state.workspaceRoot === workspaceRoot
      ? state.documents.find(doc => doc.id === documentId)?.artifacts.find(a => a.id === before.id)
      : undefined
  }
  function valid(atDispatch: boolean) {
    if (settled || wasDesignDocumentRemoved(workspaceRoot, documentId) || wasDesignArtifactRemoved(workspaceRoot, before.id)) return false
    const live = current()
    if (!atDispatch) {
      return get().activeDocumentId === documentId && live?.kind === before.kind &&
        live.relativePath === before.relativePath && live.versions === before.versions
    }
    // A queued turn owns the original root and revision, not the active tab.
    // Newer siblings and a changed selection do not invalidate a pinned base.
    if (!live) return get().workspaceRoot !== workspaceRoot || !get().documents.some(doc => doc.id === documentId)
    if (live.kind !== before.kind || live.createdAt !== before.createdAt) return false
    const baseId = initial ? before.versions[0]?.id : after.versions[0]?.baseVersionId
    if (baseId && !live.versions.some(v => v.id === baseId && v.relativePath === (options.basePath ?? path))) return false
    return !live.versions.some(v => v.relativePath === path && (!initial || v.initialClaimed))
  }
  const reservation: TurnReservation = {
    preparedArtifact: after,
    async validate(atDispatch = false) {
      await files.validate(atDispatch, () => valid(atDispatch))
    },
    async rollback() {
      if (settled) return
      settled = true
      release?.()
      await reservation.finishNotes?.(false)
      if (initial || current()?.versions.some(v => v.relativePath === path)) return
      await discardUnchangedCopy(workspaceRoot, path, files.content(), files.mtime())
    },
    async commit() {
      if (settled) return
      settled = true
      try {
        // Sidecar failures are independent. Never roll back an admitted file.
        const metadata = commitAdmittedTurn(options, current, (live, published, activate) => {
          set(state => applyToContextDocument(state, context,
            artifacts => artifacts.map(item => item === live ? published : item),
            activate ? before.id : undefined))
        })
        const saves = await Promise.allSettled([metadata, reservation.finishNotes?.(true)])
        for (const result of saves) if (result.status === 'rejected') throw result.reason
      } finally {
        release?.()
      }
    }
  }
  return reservation
}
