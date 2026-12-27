import { ActivityGlyph, type ActivityKind } from '../icons/ActivityGlyph'

export type TurnStatus = 'thinking' | 'working' | 'waiting' | 'done' | 'error'

/** Status text is announced separately. Replace the drawing, never the live region. */
export function TurnStatusIcon({ state, action = state, size = 16 }: {
  state: TurnStatus
  action?: ActivityKind
  size?: number
}) {
  return <ActivityGlyph key={action} action={action} size={size} />
}
