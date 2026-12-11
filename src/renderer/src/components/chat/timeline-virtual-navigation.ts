export const REVEAL_VIRTUAL_TIMELINE_BLOCK = 'kun:reveal-virtual-timeline-block'

// The reading anchor may be unmounted after a prepend. Its list can still
// report the keyed row's offset relative to the list host.
export const virtualTimelineRowOffsets = new WeakMap<HTMLElement, (key: string) => number | undefined>()

export function revealVirtualTimelineBlock(turn: HTMLElement, blockId: string): boolean {
  return !turn.dispatchEvent(new CustomEvent(REVEAL_VIRTUAL_TIMELINE_BLOCK, {
    detail: blockId, cancelable: true
  }))
}
