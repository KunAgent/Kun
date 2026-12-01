/**
 * Real note writes for a day that is not the open draft.
 *
 * The desktop shell can toggle or re-classify a task from any day, but only the
 * selected day has a draft. Other days go through the same compare-and-swap the
 * draft uses: read the saved revision, apply the markdown change, save with that
 * expected revision. A conflict is reported, never retried blindly, and a day
 * with an unsaved draft is refused instead of being written behind the editor.
 */

export type NoteSaveOutcome = { status: 'saved' | 'conflict'; revision?: string; markdown?: string }

export type DayWriteGuard = 'ok' | 'dirty' | 'conflict' | 'identity-mismatch'

/**
 * `dirty` covers an unsaved or in-flight draft; `conflict` a failed save;
 * `identity-mismatch` a notebook identity that changed under the editor.
 */
export function dayWriteGuard(input: {
  pageStatus?: string | null
  pending?: boolean
  identityMismatch?: boolean
}): DayWriteGuard {
  if (input.identityMismatch) return 'identity-mismatch'
  if (input.pageStatus === 'conflict') return 'conflict'
  if (input.pending || input.pageStatus === 'saving' || input.pageStatus === 'error') return 'dirty'
  return 'ok'
}

export type DayWriteResult =
  | { result: 'saved'; markdown: string }
  | { result: 'unchanged'; markdown: string }
  | { result: 'conflict'; markdown: string }
  | { result: 'failed'; markdown: string }

export async function writeNoteDayChange(input: {
  /** Saved markdown of that day, as read from the notebook. */
  markdown: string
  /** Returns the next markdown, or null when the change is a no-op. */
  change: (markdown: string) => string | null
  /** Real notebook save, performing its own revision check. */
  save: (markdown: string) => Promise<NoteSaveOutcome>
}): Promise<DayWriteResult> {
  const next = input.change(input.markdown)
  if (next === null || next === input.markdown) return { result: 'unchanged', markdown: input.markdown }
  let outcome: NoteSaveOutcome
  try {
    outcome = await input.save(next)
  } catch {
    return { result: 'failed', markdown: input.markdown }
  }
  if (outcome.status === 'conflict') return { result: 'conflict', markdown: input.markdown }
  // The writer may normalise the markdown; the saved text wins.
  return { result: 'saved', markdown: outcome.markdown ?? next }
}
