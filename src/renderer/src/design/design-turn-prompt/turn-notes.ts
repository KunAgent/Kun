import type { WorkspaceFileReadResult, WorkspaceFileRevealTarget } from '@shared/workspace-file'
import { normalizeDesignPersistenceWorkspaceRoot, pendingDesignFileOperation } from '../design-persistence-coordinator'
import { designArtifactVersionNumber } from '../design-types'
import type { TurnReservation } from '../design-workspace-store/turn-reservation'
import type { DesignTurnSetupApi } from './setup'

type NotesBatch = {
  users: number
  tail: Promise<void>
  published?: { number: number; file: WorkspaceFileReadResult }
}

// A batch lives only while requests for this specific file overlap. It lets
// a later revision replace our own write, never a concurrent editor's write.
const batches = new Map<string, NotesBatch>()

function unchanged(a: WorkspaceFileReadResult, b: WorkspaceFileReadResult): boolean {
  if (!a.ok || !b.ok) return !a.ok && !b.ok
  return a.mtimeMs === b.mtimeMs && a.content === b.content
}

export async function stageTurnNotes(
  reservation: TurnReservation, target: WorkspaceFileRevealTarget, content: string, api: DesignTurnSetupApi
): Promise<void> {
  const { workspaceRoot, path } = target
  const key = JSON.stringify([normalizeDesignPersistenceWorkspaceRoot(workspaceRoot), path])
  const number = designArtifactVersionNumber(reservation.preparedArtifact) ?? 0
  const snapshot = async () => {
    await pendingDesignFileOperation(workspaceRoot, path)
    const file = await api.readWorkspaceFile?.(target)
    if (!file || (file.ok ? file.truncated : file.code !== 'not_found' || !api.createWorkspaceFile)) {
      throw new Error(`Cannot safely access the design notes: ${path}`)
    }
    return file
  }
  const batch: NotesBatch = batches.get(key) ?? { users: 0, tail: Promise.resolve() }
  batches.set(key, batch)
  batch.users++
  const release = () => {
    if (--batch.users === 0) batches.delete(key)
  }
  let original: WorkspaceFileReadResult
  try {
    original = await snapshot()
  } catch (error) {
    release()
    throw error
  }
  const save = async () => {
    if (batch.published && batch.published.number >= number) return
    const current = await snapshot()
    if (!unchanged(batch.published?.file ?? original, current)) return
    const saved = current.ok
      ? await api.writeWorkspaceFile!({ ...target, content, expectedContent: current.content, expectedMtimeMs: current.mtimeMs })
      : await api.createWorkspaceFile!({ ...target, content, requireExistingParent: true })
    if (!saved.ok) throw new Error(`Could not save design notes: ${saved.message}`)
    const file = await snapshot()
    if (file.ok && file.content === content && (!('mtimeMs' in saved) || saved.mtimeMs == null || saved.mtimeMs === file.mtimeMs)) {
      batch.published = { number, file }
    }
  }
  reservation.finishNotes = async admitted => {
    try {
      if (!admitted) return
      batch.tail = batch.tail.then(save, save)
      await batch.tail
    } finally {
      release()
    }
  }
}
