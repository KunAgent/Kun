import { createHash } from 'node:crypto'
import { join } from 'node:path'
import { z } from 'zod'
import { artifactId } from '../artifacts/artifact-summary.js'
import { MergeRevisionSchema, type MergeAttentionCommand } from '../contracts/quota-coordination.js'
import type { TaskWorkspaceRecord } from '../contracts/task-workspace.js'
import { AtomicJsonFile } from '../extensions/atomic-json.js'

const emptyPatch = artifactId('')
const maxDismissals = 10_000
const Dismissals = z.object({ version: z.literal(1), dismissed: z.array(MergeRevisionSchema).max(maxDismissals) }).strict()
const empty = (): z.infer<typeof Dismissals> => ({ version: 1, dismissed: [] })

function pending(w: TaskWorkspaceRecord) {
  if (w.isolation !== 'worktree' || w.delivery || !['captured', 'conflict', 'preserved'].includes(w.state)) return false
  // Capture stores even the empty string as an artifact. An unknown legacy artifact
  // or a conflict must not be mistaken for a verified empty capture.
  return w.changedFiles.length > 0 || Boolean(w.headRevision && w.baseRevision && w.headRevision !== w.baseRevision) ||
    Boolean(w.patchArtifactId && (w.patchArtifactId !== emptyPatch || w.state === 'conflict'))
}

function reminder(w: TaskWorkspaceRecord) {
  // Patches are content-addressed. Recapturing identical content should not
  // revive a reminder, but a new patch or a subsequent conflict should.
  const revision = createHash('sha256').update(JSON.stringify([
    w.ownerThreadId, w.workspaceId, w.state, w.baseRevision, w.headRevision,
    w.patchArtifactId ?? [w.updatedAt, w.changedFiles]
  ])).digest('hex')
  return { threadId: w.ownerThreadId, workspaceId: w.workspaceId, revision }
}

/** Notification preferences only. Never change delivery evidence, Git or worktree retention. */
export class MergeAttention {
  private readonly file: AtomicJsonFile<z.infer<typeof Dismissals>>

  constructor(dataDir: string, private readonly workspaces: () => readonly TaskWorkspaceRecord[]) {
    this.file = new AtomicJsonFile(join(dataDir, 'ade', 'merge-attention.json'),
      value => Dismissals.parse(value), false, { cacheManagerReads: true })
  }

  async list() {
    const rows = this.workspaces().filter(pending)
    if (!rows.length) return []
    // A broken preference file must not hide reviews or other attention items.
    const { dismissed } = await this.file.read(empty).catch(empty)
    const hidden = new Set(dismissed)
    return rows.map(reminder).filter(row => !hidden.has(row.revision))
  }

  async change({ action, threadId, revisions }: MergeAttentionCommand): Promise<boolean> {
    const current = new Set(this.workspaces().filter(w => w.ownerThreadId === threadId && pending(w))
      .map(w => reminder(w).revision))
    const targets = revisions.filter(revision => current.has(revision))
    if (!targets.length || (action === 'dismiss' && targets.length !== revisions.length)) return false
    await this.file.update(empty, previous => {
      const hidden = new Set(previous.dismissed)
      for (const revision of targets) {
        if (action === 'restore') hidden.delete(revision)
        else hidden.add(revision)
      }
      return { version: 1, dismissed: [...hidden].slice(-maxDismissals) }
    })
    return true
  }
}
