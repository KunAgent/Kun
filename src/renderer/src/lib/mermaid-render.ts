/**
 * Lazy, serialized Mermaid rendering.
 *
 * - `mermaid` is loaded on first use; renders are queued because
 *   `mermaid.render` mutates a global element id.
 * - Successful SVGs are cached per `(theme, code)` in a small LRU.
 */
type MermaidModule = typeof import('mermaid').default

let mermaidPromise: Promise<MermaidModule> | null = null
let queue: Promise<unknown> = Promise.resolve()

const MERMAID_CACHE_MAX = 64
const MERMAID_CACHE_MAX_BYTES = 2 * 1024 * 1024
const cache = new Map<string, { svg: string; bytes: number }>()
let cacheBytes = 0
// Queued copies hold their own batch, even after a trim detaches it from the LRU.
type RenderBatch = { pending: number; svg?: string }
const batches = new Map<string, RenderBatch>()

function loadMermaid(): Promise<MermaidModule> {
  mermaidPromise ??= import('mermaid').then((m) => m.default)
  return mermaidPromise
}

export type MermaidRenderResult =
  | { ok: true; svg: string }
  | { ok: false; message: string }

function cachedDiagram(key: string): MermaidRenderResult | undefined {
  const hit = cache.get(key)
  if (!hit) return undefined
  cache.delete(key)
  cache.set(key, hit)
  return { ok: true, svg: hit.svg }
}

export function renderMermaid(code: string, theme: 'light' | 'dark'): Promise<MermaidRenderResult> {
  const key = `${theme}\0${code}`
  const hit = cachedDiagram(key)
  if (hit) return Promise.resolve(hit)
  const batch: RenderBatch = batches.get(key) ?? { pending: 0 }
  batch.pending++
  batches.set(key, batch)
  const task = queue
    .then(async (): Promise<MermaidRenderResult> => {
      // Reuse only a successful render. A queued copy can still retry a failure in order.
      if (batch.svg !== undefined) return { ok: true, svg: batch.svg }
      const mermaid = await loadMermaid()
      mermaid.initialize({
        startOnLoad: false,
        securityLevel: 'strict',
        theme: theme === 'dark' ? 'dark' : 'default'
      })
      const { svg } = await mermaid.render(`kun-mmd-${crypto.randomUUID()}`, code)
      batch.svg = svg
      // Complete pre-trim callers without refilling the cache or affecting a newer batch.
      if (batches.get(key) !== batch) return { ok: true, svg }
      const bytes = (key.length + svg.length) * 2
      if (bytes <= MERMAID_CACHE_MAX_BYTES) {
        cache.set(key, { svg, bytes })
        cacheBytes += bytes
        while (cache.size > MERMAID_CACHE_MAX || cacheBytes > MERMAID_CACHE_MAX_BYTES) {
          const oldest = cache.entries().next().value
          if (!oldest) break
          cache.delete(oldest[0])
          cacheBytes = Math.max(0, cacheBytes - oldest[1].bytes)
        }
      }
      return { ok: true, svg }
    })
    .catch((error): MermaidRenderResult => ({
      ok: false,
      message: error instanceof Error ? error.message : String(error)
    }))
    .finally(() => {
      batch.pending--
      if (!batch.pending && batches.get(key) === batch) batches.delete(key)
    })
  queue = task.then(() => undefined)
  return task
}

export function clearMermaidCache(): boolean {
  const hadEntries = cache.size > 0
  batches.clear()
  cache.clear()
  cacheBytes = 0
  return hadEntries
}
