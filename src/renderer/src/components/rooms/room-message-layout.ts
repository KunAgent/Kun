import type { RoomMessage } from '@shared/rooms-api'

const GROUP_WINDOW_MS = 5 * 60 * 1000

/** Keep grouping presentational: message order and persisted records never change. */
export function roomMessageLayout(previous: RoomMessage | undefined, current: RoomMessage) {
  const currentTime = Date.parse(current.createdAt)
  const previousTime = previous ? Date.parse(previous.createdAt) : NaN
  const newDay = !previous || !Number.isFinite(currentTime) || !Number.isFinite(previousTime) ||
    new Date(currentTime).toDateString() !== new Date(previousTime).toDateString()
  const continuation = Boolean(previous && !newDay && current.authorKind !== 'system' &&
    previous.authorKind === current.authorKind &&
    previous.authorMemberId === current.authorMemberId &&
    previous.authorAgentId === current.authorAgentId &&
    !previous.presentationKind && !current.presentationKind &&
    currentTime >= previousTime && currentTime - previousTime <= GROUP_WINDOW_MS)
  return { newDay, continuation }
}

/** "今天" and "昨天" read faster than a date in a conversation that never ends. */
export function roomDayLabel(createdAt: string, language: string, now = new Date()): string {
  const date = new Date(createdAt)
  const midnight = (value: Date) => Date.UTC(value.getFullYear(), value.getMonth(), value.getDate())
  const days = Math.round((midnight(date) - midnight(now)) / 86_400_000)
  if (days === 0 || days === -1) {
    const label = new Intl.RelativeTimeFormat(language, { numeric: 'auto' }).format(days, 'day')
    return label.charAt(0).toLocaleUpperCase(language) + label.slice(1)
  }
  return date.toLocaleDateString([], { year: 'numeric', month: 'short', day: 'numeric' })
}
