import { reviewRevisionValidity, type ReviewRevision } from '@shared/review-revision'
import type { TaskWorkspaceDiffFile } from '@shared/task-workspace'
import type { WorkspaceReview } from './review-store'

export type ReviewBaseline = { version?: string; text?: string }
export type ReviewProgress = {
  viewed: ReadonlySet<string>
  changed: ReadonlyMap<string, ReviewBaseline>
}

/** Only a matching patch (or, for legacy runtimes, a complete matching capture)
 * carries an explicit review across refreshes. Counts are not an identity. */
export function refreshReviewProgress(
  current: WorkspaceReview | undefined, files: TaskWorkspaceDiffFile[], revision?: ReviewRevision
): ReviewProgress | undefined {
  if (!current?.progress) return undefined
  const sameCapture = reviewRevisionValidity(current.revision, revision) === 'current'
  const previous = new Map(current.files.map(file => [file.path, file]))
  const viewed = new Set<string>()
  const changed = new Map<string, ReviewBaseline>()
  // Bound the optional old text kept for the incremental comparison.
  let remaining = 2_000_000
  for (const file of files) {
    const { path } = file
    const old = previous.get(path)
    const same = old && (file.patchDigest && old.patchDigest
      ? file.patchDigest === old.patchDigest : sameCapture)
    if (same && current.progress.viewed.has(path)) viewed.add(path)
    const prior = current.progress.changed.get(path)
    if (prior || !same) {
      const text = prior ? prior.text : current.details[path]?.detail?.newText
      const baseline: ReviewBaseline = { version: prior ? prior.version : current.revision?.contentHash }
      if (text !== undefined && text.length <= Math.min(remaining, 200_000)) {
        baseline.text = text
        remaining -= text.length
      }
      changed.set(path, baseline)
    }
  }
  return { viewed, changed }
}
