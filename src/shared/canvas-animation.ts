/** Steps play in order; targets within a step play together. An empty list clears playback. */
export type CanvasAnimation = {
  steps: { targets: string[]; durationMs: number }[]
  particles?: boolean
  autoFocus?: boolean
}
