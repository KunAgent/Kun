import { useEffect, type RefObject } from 'react'
import type { ChatBlock } from '../../agent/types'
import { observeAgentPaint } from '../../agent/agent-render-timing'
import { useChatStore } from '../../store/chat-store'
import { useTimelineFilePreviewThreadId } from './timeline-file-preview-workspace'

export function useAgentPaint(block: ChatBlock, ref: RefObject<HTMLElement | null>): void {
  const thread = useTimelineFilePreviewThreadId()
  const live = block.id === 'live-assistant'
  const current = useChatStore(s => live && s.activeThreadId === thread ? s.currentTurnId : null)
  const turn = block.kind === 'assistant' && !block.sourceHistoryOrder ? block.turnId ?? current : null
  // Streaming updates must not reset the frame pair. The observer also covers
  // typewriter, lazy markdown and a previously collapsed process section.
  useEffect(() => {
    if (ref.current && thread && turn) return observeAgentPaint(ref.current, thread, turn)
  }, [ref, block.id, thread, turn])
}
