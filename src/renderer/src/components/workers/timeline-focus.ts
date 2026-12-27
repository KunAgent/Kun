import { create } from 'zustand'

export type TimelineTarget = { threadId: string } & (
  | { kind: 'dispatch'; intentId: string; title: string; members: { dispatchId: string; workerId: string; label: string }[] }
  | { kind: 'children'; blockIds: string[] }
)

/** The panel is lazy mounted: a window event alone would lose the selection before mount. */
export const useTimelineFocus = create<{ request: TimelineTarget | null }>(() => ({ request: null }))

export const OPEN_WORKERS_PANEL_EVENT = 'kun:open-workers-panel'

export function openCollaboration(target?: TimelineTarget): void {
  useTimelineFocus.setState({ request: target ?? null })
  window.dispatchEvent(new CustomEvent(OPEN_WORKERS_PANEL_EVENT))
}
