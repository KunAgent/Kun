type Ticket = { callback: FrameRequestCallback }
let pending = new Set<Ticket>()
let frame: number | undefined
let fallback: ReturnType<typeof setTimeout> | undefined

function clearClock(): void {
  if (frame !== undefined) cancelAnimationFrame(frame)
  if (fallback !== undefined) clearTimeout(fallback)
  frame = fallback = undefined
}

function flush(now: number): void {
  clearClock()
  const batch = pending
  pending = new Set()
  for (const ticket of batch) {
    try {
      ticket.callback(now)
    } catch (error) {
      // A failed subscriber must not starve other streams on this frame.
      queueMicrotask(() => { throw error })
    }
  }
}

/** One shot. Subscriptions made during dispatch belong to the next frame. */
export function requestStreamFrame(callback: FrameRequestCallback): () => void {
  const batch = pending
  const ticket = { callback }
  batch.add(ticket)
  if (batch.size === 1) {
    if (typeof requestAnimationFrame === 'function') frame = requestAnimationFrame(flush)
    // A minimized renderer may not deliver rAF at all.
    fallback = setTimeout(() => flush(performance.now()), 48)
  }
  return () => {
    if (batch.delete(ticket) && batch === pending && !batch.size) clearClock()
  }
}
