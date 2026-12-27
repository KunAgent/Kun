import { createHash } from 'node:crypto'
import type { WebFetchResult, WebReading, WebReadMode } from '../../ports/web-provider.js'
import { extractReadableText } from './web-readable-text.js'

export type WebDocumentBody = { title?: string; text: string; reading: WebReading }
type Input = { url: string; contentType?: string; truncated?: boolean; mode?: WebReadMode; maxBytes: number }

export function contentHash(text: string): string {
  // Keep indentation and code whitespace significant. Ignore line ending conventions.
  return createHash('sha256').update(text.replace(/\r\n?/g, '\n').trim()).digest('hex')
}

export function webDocumentHash(page: WebFetchResult): string {
  return page.reading?.contentHash ?? contentHash(page.text)
}

// No network, rendering or persistence here. Returned Markdown is untrusted, not sanitized HTML.
export async function readWebDocument(raw: string, input: Input): Promise<WebDocumentBody> {
  const mime = input.contentType?.split(';')[0].trim().toLowerCase()
  const html = mime === 'text/html' || mime === 'application/xhtml+xml'
  const fallback = (reason: WebReading['reason'], scores?: Partial<WebReading>): WebDocumentBody => {
    const original = html ? extractReadableText(raw, mime) : { text: raw.trim() }
    return {
      ...original,
      title: original.title?.slice(0, 512),
      reading: {
        ...scores, extractor: 'fallback', reason, format: mime === 'text/markdown' || mime === 'text/x-markdown' ? 'markdown' : 'text',
        contentHash: contentHash(original.text)
      }
    }
  }
  if (input.truncated) return fallback('truncated')
  if (input.mode === 'full') return fallback('full')
  if (!html || !raw.trim() || Buffer.byteLength(raw) > 10 * 1024 * 1024) return fallback('unsupported')
  try {
    const { extract } = await import('webxtract')
    const doc = await extract(raw, { url: input.url, formats: ['text', 'markdown'] })
    const scores = { isArticle: doc.isArticle, confidence: doc.isArticleConfidence, bodyConfidence: doc.bodyConfidence }
    if (input.mode !== 'reader' && (!doc.isArticle || doc.isArticleConfidence < 0.6)) return fallback('not-article', scores)
    const text = doc.markdown.trim()
    // Don't let a prose classifier silently discard API tables or examples. Reader mode
    // permits non-articles, but never an empty, oversized or incomplete extraction.
    const preCount = raw.match(/<pre[\s>]/gi)?.length ?? 0
    const minBodyConfidence = input.mode === 'reader' ? 0.35 : 0.6
    // Short link-heavy indexes can score as prose despite losing entire sections.
    const bodyLength = doc.bodyText?.trim().length ?? 0
    const linkHeavy = bodyLength < 1_400 && text.length > bodyLength * 1.7 && /<a\s/i.test(raw)
    if (!text || bodyLength < 80 || doc.bodyConfidence < minBodyConfidence ||
        Buffer.byteLength(text) > input.maxBytes || preCount > doc.codeBlocks.length ||
        (input.mode !== 'reader' && (/<table[\s>]/i.test(raw) || linkHeavy))) {
      return fallback('low-quality', scores)
    }
    return {
      title: doc.title?.trim().slice(0, 512) || undefined,
      text,
      reading: {
        extractor: 'webxtract', format: 'markdown', contentHash: contentHash(text), ...scores,
        authors: doc.authors.slice(0, 12).map(name => name.slice(0, 160)),
        publishedAt: doc.publishedAt?.slice(0, 64), publishedAtRaw: doc.publishedAtRaw?.slice(0, 160),
        codeBlocks: doc.codeBlocks.length, images: doc.images.length
      }
    }
  } catch {
    return fallback('extract-failed')
  }
}
