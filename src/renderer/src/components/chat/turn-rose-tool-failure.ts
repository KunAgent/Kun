import { useEffect, useRef, useState } from 'react'
import type { ChatBlock } from '../../agent/types'
import { readToolPresentation } from '../../agent/tool-presentation'

// Only a new failure in an observed live turn may interrupt the activity mark.
// Rebaseline on handoff so failures behind a dedicated card are never replayed.
export function useTurnRoseToolFailure(turnId: string | undefined, blocks: ChatBlock[], active: boolean) {
  const previous = useRef<{ turnId?: string; ids: Set<string> } | null>(null)
  const [pulse, setPulse] = useState<{ turnId?: string } | null>(null)
  useEffect(() => {
    const before = previous.current
    if (!active) {
      previous.current = null
      setPulse(null)
      return
    }
    const ids = new Set<string>()
    for (const block of blocks) {
      if (block.kind === 'tool' && block.status === 'error' && !block.meta?.toolCallSuppressed &&
        readToolPresentation(block).state === 'failed') {
        ids.add(block.id)
      }
    }
    previous.current = { turnId, ids }
    if (!before || before.turnId !== turnId) setPulse(null)
    else if ([...ids].some((id) => !before.ids.has(id))) setPulse({ turnId })
  }, [active, blocks, turnId])
  useEffect(() => {
    if (!pulse) return
    const timer = setTimeout(() => setPulse(null), 900)
    return () => clearTimeout(timer)
  }, [pulse])
  return active && pulse !== null && pulse.turnId === turnId
}
