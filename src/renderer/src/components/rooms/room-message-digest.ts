import type { RoomPreferenceDetail } from '@shared/rooms-api'
import { roomNotificationSuppressed, roomNotificationsMuted } from '../../../../../kun/src/contracts/room-experience'
import type { RoomNotificationEvent } from './room-notification-queue'
import type { RoomNotice } from './room-notifications'
import { privateRoomNotice } from './room-private-notices'
import { roomsRequest } from './rooms-client'

/** One native banner per thread. A failure in one lookup/thread must not consume
 * its receipt or prevent the rest of the room from being delivered. */
export async function deliverRoomDigest(events: RoomNotificationEvent[], known: (key: string) => boolean, options: {
  focused: (roomId: string) => boolean
  summary: (count: number) => string
  show: (roomId: string, notice: RoomNotice) => Promise<void>
}) {
  const receipts = new Map<number, string | null>()
  const roomId = events[0]?.roomId
  if (!roomId || events.some(e => e.roomId !== roomId || !e.kind.startsWith('message.'))) return receipts
  const results = await Promise.allSettled(events.map(privateRoomNotice))
  const visible: { event: RoomNotificationEvent; notice: RoomNotice }[] = []
  results.forEach((result, index) => {
    const event = events[index]
    if (result.status === 'rejected') {
      if (result.reason?.status === 404) receipts.set(event.seq, null)
    } else if (!result.value || known(result.value.key)) receipts.set(event.seq, result.value?.key ?? null)
    else visible.push({ event, notice: result.value })
  })
  if (!visible.length) return receipts
  const { preference } = await roomsRequest<RoomPreferenceDetail>('/v1/rooms/' + encodeURIComponent(roomId) + '/preferences')
  const groups = new Map<string, typeof visible>()
  for (const item of visible) {
    const { event, notice } = item
    if (roomNotificationSuppressed(preference, event.payload?.occurredAt ?? event.createdAt)) {
      receipts.set(event.seq, roomNotificationsMuted(preference) ? notice.key : null)
      continue
    }
    const group = groups.get(notice.threadId) ?? []
    group.push(item)
    groups.set(notice.threadId, group)
  }
  for (const [threadId, group] of groups) {
    const notices = group.map(item => item.notice)
    try {
      if (!options.focused(roomId)) {
        const notice = notices.length === 1 ? notices[0] : {
          key: 'digest:' + group.map(item => item.event.seq).sort((a, b) => a - b).join(','), threadId,
          body: [options.summary(notices.length), ...notices.slice(-3).map(n => n.body.replace(/\s+/g, ' ').slice(0, 130))].join('\n')
        }
        await options.show(roomId, notice)
      }
      for (const { event, notice } of group) receipts.set(event.seq, notice.key)
    } catch { /* The durable queue will retry the unacknowledged group. */ }
  }
  return receipts
}
