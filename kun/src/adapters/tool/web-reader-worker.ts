// Desktop-only entry, shipped as plain JS in kun/dist. Keep parsing and DNS/HTTP
// off Electron's UI thread. Never load credentials or browser cookies here.
import { parentPort, workerData } from 'node:worker_threads'
import type { WebCapabilityConfig } from '../../contracts/capabilities.js'
import { sourceIdFor, type WebFetchResult, type WebReadMode } from '../../ports/web-provider.js'
import { FetchWebProvider } from './web-local-fetch.js'
import { readWebDocument } from './web-reader.js'
import { validateUrlPolicy, WebFetchPolicyError } from './web-request-support.js'

export type DesktopReadJob = { url: string; html?: string; mode: WebReadMode; config: WebCapabilityConfig; discoverLinks?: boolean }
export async function readDesktopDocument({ url, html, mode, config, discoverLinks }: DesktopReadJob): Promise<WebFetchResult> {
  if (!config.enabled || !config.fetchEnabled) throw new Error('Web reading is disabled')
  const checked = validateUrlPolicy(url, config)
  if (!checked.ok) throw new WebFetchPolicyError(checked.reason)
  const maxBytes = Math.min(config.maxFetchBytes, 2_000_000)
  if (html !== undefined) {
    const byteCount = Buffer.byteLength(html)
    if (!html || byteCount > maxBytes) throw new Error('Page is empty or exceeds the reader limit')
    const contentType = 'text/html'
    return {
      url, finalUrl: url, retrievedAt: new Date().toISOString(), contentType, byteCount,
      sourceId: sourceIdFor('fetch', url), truncated: false,
      ...await readWebDocument(html, { url, contentType, mode, maxBytes })
    }
  }
  const page = await new FetchWebProvider(config).fetch({
    url, mode, maxBytes, discoverLinks, signal: AbortSignal.timeout(20_000), timeoutMs: 20_000
  })
  if (page.contentType && !/^(text\/(html|plain|markdown|x-markdown)|application\/xhtml\+xml)(;|$)/i.test(page.contentType)) {
    throw new Error('Not an HTML or text page')
  }
  return page
}

if (parentPort && workerData?.kind === 'kun-reader') {
  const port = parentPort
  void readDesktopDocument(workerData.job).then(
    page => port.postMessage({ page }),
    (err: unknown) => port.postMessage({ error: err instanceof Error ? err.message : 'Unable to read page' })
  )
}
