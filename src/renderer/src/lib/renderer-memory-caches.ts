import { clearHighlightCodeCache } from './code-highlighting'
import { clearMermaidCache } from './mermaid-render'
import { disposeIdlePdfWorker } from './pdf-worker-pool'
import { disposeIdleWorkParseWorker } from '../write/markdown/parse-work-async'

/**
 * Releases rebuildable renderer caches and idle workers when the window hides
 * or enters a low-memory background state, without discarding open threads.
 */
export function trimRendererMemoryCaches(): void {
  clearHighlightCodeCache()
  clearMermaidCache()
  disposeIdlePdfWorker()
  disposeIdleWorkParseWorker()
}
