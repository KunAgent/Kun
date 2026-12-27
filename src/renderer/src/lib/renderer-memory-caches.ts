import { clearHighlightCodeCache } from './code-highlighting'
import { clearMermaidCache } from './mermaid-render'
import { disposeIdlePdfWorker } from './pdf-worker-pool'
import { disposeIdleWorkParseWorker } from '../write/markdown/parse-work-async'

/**
 * Release rebuildable caches and idle workers, without discarding open threads.
 * Report whether anything was reclaimed now, never a system-wide memory delta.
 */
export function trimRendererMemoryCaches(): boolean {
  return [
    clearHighlightCodeCache(),
    clearMermaidCache(),
    disposeIdlePdfWorker(),
    disposeIdleWorkParseWorker()
  ].some(Boolean)
}
