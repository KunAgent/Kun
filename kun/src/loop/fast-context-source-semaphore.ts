import type { ToolHostContext } from '../ports/tool-host.js'
import { AbortableSemaphore } from '../shared/abortable-semaphore.js'

export const FAST_CONTEXT_SOURCE_TOOL_CAPACITY = 4
const FAST_CONTEXT_SOURCE_TOOL_NAMES = new Set(['grep', 'glob', 'read'])

/** One parent-session source-tool budget. */
export class FastContextSourceSemaphore extends AbortableSemaphore {
  constructor(capacity = FAST_CONTEXT_SOURCE_TOOL_CAPACITY, onIdle?: () => void) {
    super(capacity, 'Fast Context source tool', onIdle)
  }
}

const scopedSemaphores = new Map<string, FastContextSourceSemaphore>()

export function withFastContextSourceToolSlot<T>(input: {
  context: ToolHostContext
  toolName: string
  work: () => Promise<T>
}): Promise<T> {
  if (input.context.fastContext !== true || !FAST_CONTEXT_SOURCE_TOOL_NAMES.has(input.toolName)) {
    return input.work()
  }
  const scopeId = input.context.fastContextScopeId?.trim() || input.context.threadId
  let semaphore = scopedSemaphores.get(scopeId)
  if (!semaphore) {
    semaphore = new FastContextSourceSemaphore(FAST_CONTEXT_SOURCE_TOOL_CAPACITY, () => {
      if (scopedSemaphores.get(scopeId) === semaphore) scopedSemaphores.delete(scopeId)
    })
    scopedSemaphores.set(scopeId, semaphore)
  }
  return semaphore.run(input.context.abortSignal, input.work)
}

/** Test-only observability for one parent-session lane. */
export function fastContextSourceToolSemaphoreSnapshot(
  scopeId: string
): { active: number; waiting: number; capacity: number; exists: boolean } {
  const semaphore = scopedSemaphores.get(scopeId)
  return semaphore
    ? { ...semaphore.snapshot(), exists: true }
    : {
        active: 0,
        waiting: 0,
        capacity: FAST_CONTEXT_SOURCE_TOOL_CAPACITY,
        exists: false
      }
}
