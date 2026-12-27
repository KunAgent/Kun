import { beforeEach, expect, it, vi } from 'vitest'
import { RoomNotificationQueue, type RoomNotificationEvent } from './room-notification-queue'
import { deliverRoomDigest } from './room-message-digest'

const request = vi.hoisted(() => vi.fn())
vi.mock('./rooms-client', () => ({ roomsRequest: request }))
const event = (seq: number, id = String(seq), roomId = 'a') => ({ seq, roomId, kind: 'message.created', payload: { id } })
const show = vi.fn(async (_roomId: string, _notice: { key: string; body: string }) => {})
let composing = false, muted = false, focused = false, saved = ''
const digest = {
  composing: () => composing,
  deliver: (events: RoomNotificationEvent[], known: (key: string) => boolean) => deliverRoomDigest(events, known,
    { show, focused: () => focused, summary: n => `${n} replies` })
}
const resume = () => new RoomNotificationQueue(0, value => { saved = value }, saved, digest)
const gate = vi.fn(async () => 'approval:ok')
beforeEach(() => {
  saved = ''
  composing = muted = focused = false
  vi.clearAllMocks()
  request.mockImplementation(async (path: string) => {
    const id = path.split('/').at(-1)
    if (path.endsWith('/preferences')) return { preference: { mode: muted ? 'muted' : 'all' } }
    if (path.includes('/runs/')) return { run: { phase: 'conversation', threadId: id === 'old' ? 'old' : 'thread' } }
    return { message: { id, authorKind: 'member', status: 'final', deliveryPhase: id === 'progress' ? 'progress' : 'final',
      originRunId: id, body: `Reply ${id}` } }
  })
})

it('bypasses the quiet window for gates, folds only final replies and persists individual receipts across reload', async () => {
  const q = resume()
  q.accept(event(1)); q.accept(event(2)); q.accept(event(3, 'progress'))
  q.accept({ ...event(4), kind: 'notification.requested' })
  await q.drain(gate)
  expect(show).not.toHaveBeenCalled()
  expect(gate).toHaveBeenCalledOnce()
  expect(q.pendingCount).toBe(3)
  const next = resume()
  composing = true
  await next.drain(gate, Date.now() + 4000)
  expect(show).not.toHaveBeenCalled()
  await next.drain(gate, Date.now() + 12001)
  expect(show).toHaveBeenCalledExactlyOnceWith('a', { key: 'digest:1,2', body: '2 replies\nReply 1\nReply 2', threadId: 'thread' })
  expect(next.pendingCount).toBe(0)
  expect(saved).not.toContain('Reply')
  const reload = resume()
  reload.accept(event(5, '2'))
  await reload.drain(gate, Date.now() + 3000)
  expect(show).toHaveBeenCalledOnce()
})

it('separates rooms and threads and retries only failed groups', async () => {
  const q = resume()
  q.accept(event(1)); q.accept(event(2, 'old')); q.accept(event(3, '3', 'b'))
  show.mockRejectedValueOnce(new Error('offline'))
  const now = Date.now() + 2200
  await q.drain(gate, now)
  expect(show).toHaveBeenCalledTimes(3)
  expect(q.pendingCount).toBe(1)
  const reload = resume()
  await reload.drain(gate, now + 1000)
  expect(show).toHaveBeenLastCalledWith('a', expect.objectContaining({ key: 'message:1' }))
  expect(reload.pendingCount).toBe(0)
})

it('rechecks focus and mute on actual delivery', async () => {
  const q = resume()
  q.accept(event(1)); muted = true
  await q.drain(gate, Date.now() + 3000)
  q.accept(event(2)); muted = false; focused = true
  await q.drain(gate, Date.now() + 3000)
  expect(q.pendingCount).toBe(0)
  expect(show).not.toHaveBeenCalled()
})
