/** This window only. No bodies, credentials, persistence or analytics. */
export type RenderTiming = { receiveMs?: number; visibleMs?: number; paintMs?: number }
type Sample = { sent?: number; received?: number; painted?: number }
const samples = new Map<string, Sample>()
const key = (thread: string, turn: string) => JSON.stringify([thread, turn])

// A fast SSE event can precede the admission response. Keep the first timestamps
// independently and join only by exact thread/turn, never by active selection.
function sample(thread: string, turn: string): Sample {
  const id = key(thread, turn)
  let entry = samples.get(id)
  if (!entry) {
    entry = {}
    samples.set(id, entry)
    if (samples.size > 256) samples.delete(samples.keys().next().value!)
  }
  return entry
}

export function bindAgentSend(thread: string, turn: string, sent: number): void {
  if (thread && turn) sample(thread, turn).sent ??= sent
}

export function agentTextReceived(thread?: string, turn?: string): void {
  if (thread && turn) sample(thread, turn).received ??= performance.now()
}

export function agentRenderTiming(thread: string, turn: string): RenderTiming {
  const { sent, received, painted } = samples.get(key(thread, turn)) ?? {}
  if (sent === undefined || (received !== undefined && received < sent)) return {}
  return {
    ...(received !== undefined ? { receiveMs: Math.round(received - sent) } : {}),
    ...(painted !== undefined && painted >= sent ? { visibleMs: Math.round(painted - sent) } : {}),
    ...(painted !== undefined && received !== undefined && painted >= received
      ? { paintMs: Math.round(painted - received) } : {})
  }
}

export function percentiles(values: (number | null | undefined)[]) {
  const sorted = values.filter((x): x is number => typeof x === 'number' && Number.isFinite(x) && x >= 0).sort((a, b) => a - b)
  const rank = (p: number) => sorted[Math.ceil(sorted.length * p) - 1]
  return sorted.length ? { count: sorted.length, p50: rank(.5), p95: rank(.95) } : null
}

/** Intersection alone isn't text: the markdown shell may still be empty. */
export function observeAgentPaint(element: HTMLElement, thread: string, turn: string): (() => void) | undefined {
  const entry = samples.get(key(thread, turn))
  if (!entry || entry.painted !== undefined || typeof IntersectionObserver === 'undefined' ||
      typeof requestAnimationFrame === 'undefined' || typeof MutationObserver === 'undefined') return
  let frame = 0
  let intersecting = false
  let disposed = false
  const visible = () => !disposed && intersecting && !document.hidden && element.isConnected &&
    (!element.checkVisibility || element.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true })) &&
    /\S/.test(element.innerText ?? '')
  const schedule = () => {
    if (disposed || frame || !intersecting || document.hidden) return
    frame = requestAnimationFrame(() => {
      frame = 0
      if (!visible()) return
      // Two frames bracket a paint opportunity, NOT a compositor timestamp.
      frame = requestAnimationFrame(() => {
        frame = 0
        if (!visible()) return
        entry.painted ??= performance.now()
        stop()
      })
    })
  }
  const intersection = new IntersectionObserver(entries => {
    const hit = entries.at(-1)
    intersecting = !!hit?.isIntersecting && hit.intersectionRect.width > 0 && hit.intersectionRect.height > 0
    schedule()
  })
  const mutations = new MutationObserver(schedule)
  const stop = () => {
    disposed = true
    if (frame) cancelAnimationFrame(frame)
    intersection.disconnect()
    mutations.disconnect()
    document.removeEventListener('visibilitychange', schedule)
  }
  intersection.observe(element)
  mutations.observe(element, { childList: true, subtree: true, characterData: true })
  document.addEventListener('visibilitychange', schedule)
  return stop
}
