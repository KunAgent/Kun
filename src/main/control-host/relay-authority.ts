import { createHash } from 'node:crypto'
import { canonical, parseFrame, Reassembler, type Frame } from '@kun/remote-protocol'

/** Authenticate the immutable business envelope before handing transport policy to the child. */
export class RelayAuthority {
  private assembly = new Reassembler()
  private frames = new Map<string, { count: number; size: number; expires: number }>()
  private bytes = 0
  private hello = false
  private clockOffset = 0
  private lastSpan?: number
  private lastAt?: number
  expiresAt = 0
  observe(raw: string, startedAt?: number) {
    const frame = this.assembly.accept(parseFrame(raw))
    if (!frame) return
    if (frame.kind === 'hello') {
      this.hello = true
      const now = Date.now(), ttl = frame.payload?.leaseTtlMs, expiresAt = frame.payload?.leaseExpiresAt
      if (Number.isSafeInteger(ttl) && ttl >= 0) {
        const anchor = Number.isSafeInteger(startedAt) && (startedAt as number) <= now ? (startedAt as number) : now
        const bounded = Math.min(ttl, 300000)
        this.clockOffset = Number.isSafeInteger(expiresAt) ? expiresAt - (anchor + ttl) : 0
        this.lastSpan = bounded > 0 ? bounded : undefined
        this.lastAt = now
        this.expiresAt = anchor + bounded
      } else {
        this.clockOffset = 0
        this.renew(expiresAt, now, now)
      }
      return
    }
    if (['pong', 'ack', 'result', 'error'].includes(frame.kind) || frame.kind === 'event' && frame.src === undefined) return
    for (const [key, item] of this.frames) if (Date.now() >= item.expires) { this.bytes -= item.size * item.count; this.frames.delete(key) }
    const value = canonical(frame), size = Buffer.byteLength(value)
    if (this.frames.size >= 64 || this.bytes + size > 8388608) throw Error('BACKPRESSURE')
    const key = createHash('sha256').update(value).digest('hex'), previous = this.frames.get(key)
    this.frames.set(key, { count: (previous?.count ?? 0) + 1, size, expires: Date.now() + 30000 }); this.bytes += size
  }
  consume(frame: Frame) {
    const key = createHash('sha256').update(canonical(frame)).digest('hex'), record = this.frames.get(key)
    if (!this.online() || !record || Date.now() >= record.expires) return false
    this.bytes -= record.size
    if (--record.count === 0) this.frames.delete(key)
    return true
  }
  online() { return this.hello && Date.now() < this.expiresAt }
  renew(value: unknown, started = Date.now(), receivedAt = started) {
    const ref = Number.isSafeInteger(receivedAt) ? receivedAt : started
    const prevAt = this.lastAt
    this.lastAt = ref
    if (!Number.isSafeInteger(value)) { this.expiresAt = ref + 60000; this.lastSpan = 60000; return }
    const expiresAt = value as number
    const steppedBack = ref < started || (prevAt !== undefined && started < prevAt)
    const adjusted = expiresAt - (ref + this.clockOffset)
    if (!steppedBack && adjusted > 0 && adjusted <= 305000) {
      const span = Math.min(adjusted, 300000)
      this.lastSpan = span; this.expiresAt = ref + span; return
    }
    if (!steppedBack && this.clockOffset === 0 && adjusted > 300000) {
      this.lastSpan = 300000; this.expiresAt = ref + 300000; return
    }
    const direct = expiresAt - ref
    const ceiling = this.lastSpan ? Math.min(this.lastSpan + 5000, 305000) : 305000
    if (direct > 0 && direct <= ceiling) {
      this.clockOffset = 0
      const span = Math.min(direct, 300000)
      this.lastSpan = span; this.expiresAt = ref + span; return
    }
    if (steppedBack || this.clockOffset !== 0) {
      const span = Math.min(this.lastSpan ?? 60000, 60000)
      this.clockOffset = expiresAt - (ref + span)
      this.expiresAt = ref + span; return
    }
    this.expiresAt = ref
  }
  clear() {
    this.assembly.clear(); this.frames.clear(); this.bytes = 0; this.hello = false
    this.clockOffset = 0; this.lastSpan = undefined; this.lastAt = undefined; this.expiresAt = 0
  }
}
