import { useChatStore } from '../../store/chat-store'

/**
 * Narrow subscribers for the streaming turn text. Only the components that
 * render the live answer (timeline, live composer status, dev-preview card)
 * subscribe; the workbench shell must stay out of the per-token render path.
 */
export function useWorkbenchLiveAssistant(): string {
  return useChatStore((state) => state.liveAssistant)
}

export function useWorkbenchLiveReasoning(): string {
  return useChatStore((state) => state.liveReasoning)
}

/** Presence-only selector: flips once per turn instead of once per token. */
export function useWorkbenchHasLiveText(): boolean {
  return useChatStore((state) => state.liveAssistant.length > 0 || state.liveReasoning.length > 0)
}
