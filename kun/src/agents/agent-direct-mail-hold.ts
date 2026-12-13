import { z } from 'zod'
import type { RoomRequestState } from '../rooms/room-runtime-types.js'
import type { RoomStore } from '../rooms/room-store.js'
import { retryRoomInteraction } from '../rooms/room-interaction-store.js'

export const DirectMailHoldSchema = z.object({
  kind: z.literal('rate_limit_hold'),
  status: z.enum(['active', 'cleared']),
  roomId: z.string().min(1).max(256),
  until: z.string().datetime({ offset: true }),
  reason: z.string().max(400),
  waitReason: z.enum(['usage_limit', 'rate_limit']),
  updatedAt: z.string().datetime({ offset: true })
}).strict()
export type DirectMailHold = z.infer<typeof DirectMailHoldSchema>

export const directMailHoldId = (roomId: string) => 'agent-direct-hold:' + roomId

/** Background wakes (workbench outcomes, reminders, inbound triggers, handoffs) yield while a room is rate-limit held. */
export function isBackgroundPrivateRequest(request: Pick<RoomRequestState, 'privateContinuation' | 'privateReminder' | 'privateInboundTrigger' | 'handoffReturnId'>): boolean {
  return Boolean(request.privateContinuation || request.privateReminder || request.privateInboundTrigger || request.handoffReturnId)
}

export async function readDirectMailHold(
  store: RoomStore,
  roomId: string,
  nowMs = Date.now()
): Promise<DirectMailHold | null> {
  const row = await store.get<DirectMailHold>('agent_lifecycle', directMailHoldId(roomId))
  if (!row) return null
  const parsed = DirectMailHoldSchema.safeParse(row.value)
  if (!parsed.success || parsed.data.status !== 'active') return null
  const untilMs = Date.parse(parsed.data.until)
  if (!Number.isFinite(untilMs) || untilMs <= nowMs) return null
  return parsed.data
}

export async function setDirectMailHold(
  store: RoomStore,
  roomId: string,
  input: { until: string; reason: string; waitReason: 'usage_limit' | 'rate_limit' }
): Promise<DirectMailHold> {
  const id = directMailHoldId(roomId)
  return retryRoomInteraction(async () => {
    const existing = await store.get<DirectMailHold>('agent_lifecycle', id)
    const now = new Date().toISOString()
    const next = DirectMailHoldSchema.parse({
      kind: 'rate_limit_hold',
      status: 'active',
      roomId,
      until: input.until,
      reason: input.reason.slice(0, 400),
      waitReason: input.waitReason,
      updatedAt: now
    })
    await store.commit({
      requestId: `direct-hold-set:${roomId}:${existing?.revision ?? 'new'}:${input.until}`,
      checks: [{ kind: 'agent_lifecycle', id, expectedRevision: existing?.revision ?? null }],
      puts: [{ kind: 'agent_lifecycle', id, roomId, value: next }],
      events: [{ roomId, kind: 'room.updated', payload: { id: roomId, holdUntil: input.until } }]
    })
    return next
  })
}

export async function clearDirectMailHold(store: RoomStore, roomId: string): Promise<boolean> {
  const id = directMailHoldId(roomId)
  return retryRoomInteraction(async () => {
    const existing = await store.get<DirectMailHold>('agent_lifecycle', id)
    if (!existing) return false
    const parsed = DirectMailHoldSchema.safeParse(existing.value)
    if (!parsed.success || parsed.data.status === 'cleared') return false
    const next = DirectMailHoldSchema.parse({
      ...parsed.data,
      status: 'cleared',
      updatedAt: new Date().toISOString()
    })
    await store.commit({
      requestId: `direct-hold-clear:${roomId}:${existing.revision}`,
      checks: [{ kind: 'agent_lifecycle', id, expectedRevision: existing.revision }],
      puts: [{ kind: 'agent_lifecycle', id, roomId, value: next }],
      events: [{ roomId, kind: 'room.updated', payload: { id: roomId, holdCleared: true } }]
    })
    return true
  })
}

/**
 * Finds the earliest active mail-hold expiry and clears already-expired holds
 * so RoomRuntime wakes cleanly right when held continuations can drain.
 */
export async function reconcileDirectMailHolds(
  store: RoomStore,
  nowMs = Date.now()
): Promise<{ released: boolean; nextWakeAt?: number }> {
  const rows = await store.list<DirectMailHold>('agent_lifecycle', { status: 'active', limit: 100 })
  let released = false
  let nextWakeAt: number | undefined
  for (const row of rows) {
    const parsed = DirectMailHoldSchema.safeParse(row.value)
    if (!parsed.success) continue
    const untilMs = Date.parse(parsed.data.until)
    if (!Number.isFinite(untilMs) || untilMs <= nowMs) {
      if (await clearDirectMailHold(store, parsed.data.roomId)) released = true
    } else {
      nextWakeAt = nextWakeAt === undefined ? untilMs : Math.min(nextWakeAt, untilMs)
    }
  }
  return { released, nextWakeAt }
}
