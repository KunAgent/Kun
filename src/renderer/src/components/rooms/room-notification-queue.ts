export type RoomNotificationEvent = {
  seq: number; roomId: string; kind: string; createdAt?: string
  payload?: { id?: string; taskId?: string; threadId?: string; gateKind?: 'approval' | 'input'; occurredAt?: string }
}
type Pending = { event: RoomNotificationEvent; attempts: number; retryAt: number; receivedAt?: number }
type Digest = {
  composing: () => boolean
  /** Missing sequence = retry; null = not a visible message. */
  deliver: (events: RoomNotificationEvent[], known: (key: string) => boolean) => Promise<Map<number, string | null>>
}
type State = { cursor: number; pending: Record<string, Pending>; notified: string[] }
/** Event acknowledgement and notification delivery have separate durable lifetimes. */
export class RoomNotificationQueue {
  private state: State
  private draining?: Promise<void>
  private digesting?: Promise<void>
  constructor(initialCursor: number, private readonly persist: (value: string) => void, saved?: string | null,
    private readonly digest?: Digest) {
    this.state = { cursor: Number.isSafeInteger(initialCursor) && initialCursor >= 0 ? initialCursor : 0, pending: {}, notified: [] }
    try {
      const parsed = JSON.parse(saved ?? 'null') as State | null
      if (parsed && Number.isSafeInteger(parsed.cursor) && parsed.cursor >= 0 && parsed.pending &&
        Array.isArray(parsed.notified)) this.state = parsed
    } catch { /* A damaged cache starts from the server cursor; room state remains canonical. */ }
  }
  get cursor() { return this.state.cursor }
  get pendingCount() { return Object.keys(this.state.pending).length }
  private save() {
    try { this.persist(JSON.stringify(this.state)); return true } catch { return false }
  }
  accept(event: RoomNotificationEvent) {
    if (!Number.isSafeInteger(event.seq) || event.seq <= this.state.cursor) return false
    if (/^(task|integration|request|message|notification)\./.test(event.kind) && event.payload?.id) {
      const key = JSON.stringify([event.roomId, event.kind.split('.')[0], event.payload.id])
      this.state.pending[key] = { event, attempts: 0, retryAt: 0,
        receivedAt: this.state.pending[key]?.receivedAt ?? Date.now() }
    }
    const previous = this.state.cursor
    this.state.cursor = event.seq
    if (!this.save()) this.state.cursor = previous
    return true
  }
  private settle(id: string, pending: Pending, key: string | null | undefined, now: number) {
    if (key && !this.state.notified.includes(key)) {
      this.state.notified.push(key)
      this.state.notified = this.state.notified.slice(-2000)
    }
    if (this.state.pending[id] !== pending) return
    if (key !== undefined) delete this.state.pending[id]
    else {
      pending.attempts++
      pending.retryAt = now + Math.min(30000, 1000 * 2 ** Math.min(5, pending.attempts - 1))
    }
  }
  private async deliverMessages(digest: Digest, now: number) {
    const rooms = new Map<string, [string, Pending][]>()
    for (const [key, item] of Object.entries(this.state.pending)) {
      if (!item.event.kind.startsWith('message.') || item.retryAt > now) continue
      const group = rooms.get(item.event.roomId) ?? []
      if (group.length < 12) group.push([key, item])
      rooms.set(item.event.roomId, group)
    }
    for (const group of rooms.values()) {
      const age = now - Math.min(...group.map(([, p]) => p.receivedAt ?? 0))
      if (age >= 0 && (age < 2000 || (age < 12000 && digest.composing()))) continue
      const receipts = await digest.deliver(group.map(([, p]) => p.event), key => this.state.notified.includes(key))
        .catch(() => new Map<number, string | null>())
      for (const [key, item] of group) this.settle(key, item, receipts.get(item.event.seq), now)
      this.save()
    }
  }
  drain(deliver: (event: RoomNotificationEvent, known: (key: string) => boolean) => Promise<string | null>, now = Date.now()) {
    // Approvals and blockers must not queue behind a slow message fetch or the digest window.
    if (this.digest && !this.digesting) this.digesting = this.deliverMessages(this.digest, now)
      .finally(() => { this.digesting = undefined })
    if (this.draining) return Promise.all([this.draining, this.digesting]).then(() => undefined)
    this.draining = (async () => {
      for (const [id, pending] of Object.entries(this.state.pending)) {
        if (pending.retryAt > now || (this.digest && pending.event.kind.startsWith('message.'))) continue
        try {
          const key = await deliver(pending.event, (key) => this.state.notified.includes(key))
          this.settle(id, pending, key, now)
        } catch { this.settle(id, pending, undefined, now) }
        this.save()
      }
    })().finally(() => { this.draining = undefined })
    return Promise.all([this.draining, this.digesting]).then(() => undefined)
  }
}
