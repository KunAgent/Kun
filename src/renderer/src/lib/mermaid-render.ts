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

function loadMermaid(): Promise<MermaidModule> {
  mermaidPromise ??= import('mermaid').then((m) => m.default)
  return mermaidPromise
}

export type MermaidRenderResult =
  | { ok: true; svg: string }
  | { ok: false; message: string }

export function renderMermaid(code: string, theme: 'light' | 'dark'): Promise<MermaidRenderResult> {
  const key = `${theme}\0${code}`
  const hit = cache.get(key)
  if (hit !== undefined) {
    // Refresh LRU position.
    cache.delete(key)
    cache.set(key, hit)
    return Promise.resolve({ ok: true, svg: hit.svg })
  }
  const task = queue
    .then(async (): Promise<MermaidRenderResult> => {
      const mermaid = await loadMermaid()
      mermaid.initialize({
        startOnLoad: false,
        securityLevel: 'strict',
        theme: theme === 'dark' ? 'dark' : 'default'
      })
      const { svg } = await mermaid.render(`kun-mmd-${crypto.randomUUID()}`, code)
      const bytes = (key.length + svg.length) * 2
      const previous = cache.get(key)
      if (previous) {
        cacheBytes = Math.max(0, cacheBytes - previous.bytes)
        cache.delete(key)
      }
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
  queue = task.then(() => undefined)
  return task
}

export function clearMermaidCache(): void {
  cache.clear()
  cacheBytes = 0
}
