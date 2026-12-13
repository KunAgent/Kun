import { expect, it } from 'vitest'
import { RelayAuthority } from './relay-authority'
it('only accepts the original authenticated envelope once, and fences it on disconnect', () => {
  const gate = new RelayAuthority()
  gate.observe(JSON.stringify({ v: 1, kind: 'hello', payload: { leaseExpiresAt: Date.now() + 60000 } }))
  const frame = { v: 1 as const, kind: 'invoke' as const, id: 'request', src: 'phone', dst: 'host', payload: { example: 'original' } }
  gate.observe(JSON.stringify(frame))
  expect(gate.consume({ ...frame, payload: { example: 'changed' } })).toBe(false)
  expect(gate.consume(frame)).toBe(true)
  expect(gate.consume(frame)).toBe(false)
  gate.observe(JSON.stringify(frame)); gate.clear()
  expect(gate.consume(frame)).toBe(false)
})

it('anchors hello leaseTtlMs against fast desktop clocks and re-anchors across NTP jumps', () => {
  const realNow = Date.now
  let mono = 2_000_000_000
  let wallOffset = 180_000 // Desktop clock is 3 minutes ahead of server time.
  Date.now = () => mono + wallOffset
  try {
    const gate = new RelayAuthority()
    const startedAt = Date.now()
    mono += 2000 // 2s downlink stall
    gate.observe(JSON.stringify({
      v: 1, kind: 'hello', payload: { leaseExpiresAt: (mono - 2000) + 60000, leaseTtlMs: 60000 }
    }), startedAt)
    expect(gate.online()).toBe(true)
    expect(gate.expiresAt - Date.now()).toBe(58000)

    mono += 20000
    wallOffset = 0 // NTP syncs desktop clock back to real server time.
    gate.renew(mono + 60000, Date.now(), Date.now())
    expect(gate.online()).toBe(true)
    expect(gate.expiresAt - Date.now()).toBe(60000)
  } finally { Date.now = realNow }
})
