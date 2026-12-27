import type { TurnItem } from '../contracts/items.js'
import { fastContextCoverage, type FastContextTask } from '../delegation/fast-context-evidence.js'

// Three discovery rounds as before, with up to two extra productive rounds
// and one synthesis request. The parent may impose a smaller ceiling.
const BASE_RETRIEVAL_ROUNDS = 3
export const FAST_CONTEXT_MAX_STEPS = BASE_RETRIEVAL_ROUNDS + 2 + 1

type Snapshot = ReturnType<typeof fastContextCoverage> & {
  turnId: string
  step: number
  stagnant: number
  final: boolean
  instruction?: string
}

/** One instance per managed retrieval child. Do not retain tool output or
 * count re-preparation of a request (e.g. context overflow) as another round. */
export class FastContextProgress {
  private previous?: Snapshot

  prepare(input: {
    turnId: string; step: number; history: readonly TurnItem[]; taskCount: number; remainingSteps: number
    tasks?: readonly FastContextTask[]
  }): Snapshot {
    const { turnId, step, history, taskCount, remainingSteps } = input
    const previous = this.previous?.turnId === turnId ? this.previous : undefined
    if (previous?.step === step) return previous
    const coverage = fastContextCoverage(history, turnId, taskCount, input.tasks)
    const { perTask, missing } = coverage
    // A narrow discovery for an uncovered task earns a chance to read it,
    // not a chain of extra glob-only rounds for that same task.
    const discoveries = missing.filter(index => {
      const before = previous?.perTask[index - 1]?.candidates ?? 0
      return perTask[index - 1]!.candidates > before && (step <= BASE_RETRIEVAL_ROUNDS || !before)
    })
    const improved = perTask.some((task, index) => {
      const before = previous?.perTask[index]
      if (!before) return task.lines > 0
      const gained = task.lines > before.lines || task.readLines > before.readLines
      // New definitions or confirmation by read can improve an existing
      // range. Changing the window or wording alone is never progress.
      if (task.definitions > before.definitions || (task.reads > before.reads && task.readLines > before.readLines)) return true
      if (!gained) return false
      // After discovery, extra low-ranked hits cannot buy another step.
      return step < BASE_RETRIEVAL_ROUNDS || task.hits > before.hits || task.relevance > before.relevance
    })
    const progressed = improved || discoveries.length > 0
    const stagnant = step === 0 || progressed ? 0 : (previous?.stagnant ?? 0) + 1
    // With a single permitted request, allow retrieval and settle from its pack.
    const final = step > 0 && (remainingSteps <= 1 || step >= FAST_CONTEXT_MAX_STEPS - 1 || stagnant >= 2 ||
      (step >= BASE_RETRIEVAL_ROUNDS && !progressed) || previous?.final === true)
    const instruction = final
      ? 'Final synthesis only. Tools are disabled. Do not emit tool calls. Return one Task N: conclusion per task using only the collected evidence. State any gaps.'
      : [
          stagnant ? 'No new source coverage. Do not repeat equivalent calls. Change scope, correct arguments, or conclude.' : '',
          step && missing.length ? `Prioritize tasks without line evidence: ${missing.join(', ')}. Use their task_indexes.` : '',
          discoveries.length ? `Read the new candidate files for tasks ${discoveries.join(', ')} now.` : ''
        ].filter(Boolean).join(' ') || undefined
    this.previous = { turnId, step, ...coverage, stagnant, final, instruction }
    return this.previous
  }
}
