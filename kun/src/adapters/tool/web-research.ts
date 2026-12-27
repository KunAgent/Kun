import type { WebFetchRequest, WebFetchResult, WebProvider } from '../../ports/web-provider.js'
import { webDocumentHash } from './web-reader.js'

/** Resolve each distinct URL once; retain attribution even when two publishers share a body. */
export async function readResearchSources(provider: WebProvider, urls: string[], request: Omit<WebFetchRequest, 'url'>) {
  const documents: Array<WebFetchResult & { duplicateOf?: string }> = []
  const failures: Array<{ url: string; error: string }> = []
  const seen = new Map<string, string>()
  if (!provider.fetch) throw new Error('Web fetch is unavailable')
  for (const url of new Set(urls)) {
    request.signal.throwIfAborted()
    try {
      const page = await provider.fetch({ ...request, url })
      request.signal.throwIfAborted()
      if (!page.text.trim()) throw new Error('No readable content')
      const hash = webDocumentHash(page)
      const duplicateOf = !page.truncated && seen.get(hash)
      if (duplicateOf) documents.push({ ...page, text: '', duplicateOf })
      else {
        if (!page.truncated) seen.set(hash, page.sourceId)
        documents.push(page)
      }
    } catch (error) {
      request.signal.throwIfAborted()
      failures.push({ url, error: error instanceof Error ? error.message : 'Fetch failed' })
    }
  }
  const sources = documents.map(({ sourceId, finalUrl, title, retrievedAt }) => ({ sourceId, url: finalUrl, title, retrievedAt }))
  return { documents, failures, sources, citations: sources }
}
