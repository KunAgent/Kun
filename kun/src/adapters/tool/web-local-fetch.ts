import { isIP, type LookupFunction } from 'node:net'
import type { WebCapabilityConfig } from '../../contracts/capabilities.js'
import type { WebFetchRequest, WebFetchResult, WebProvider } from '../../ports/web-provider.js'
import { sourceIdFor } from '../../ports/web-provider.js'
import { readWebDocument } from './web-reader.js'
import {
  WebFetchPolicyError,
  awaitWithAbort,
  isPublicAddress,
  isRedirectStatus,
  isResolvedPublicAddress,
  normalizedHostname,
  pinnedLookup,
  readResponseBody,
  requestWithPinnedLookup,
  resolveHostAddresses,
  validateUrlPolicy
} from './web-request-support.js'

const MAX_WEB_REDIRECTS = 5

export type ResolvedAddress = {
  address: string
  family: 4 | 6
}

export type FetchWebTransportRequest = {
  url: URL
  lookup: LookupFunction
  signal: AbortSignal
}

export type FetchWebTransportResponse = {
  status: number
  contentType?: string
  location?: string
  body: AsyncIterable<Uint8Array>
  cancel(): void
}

export type FetchWebProviderOptions = {
  nowIso?: () => string
  /**
   * Injection point for deterministic tests. Production uses the OS resolver
   * and pins the vetted answers into the outbound socket lookup callback.
   */
  resolveHost?: (hostname: string) => Promise<ResolvedAddress[]>
  request?: (request: FetchWebTransportRequest) => Promise<FetchWebTransportResponse>
}

export class FetchWebProvider implements WebProvider {
  readonly id = 'fetch'
  private readonly config: WebCapabilityConfig
  private readonly nowIso: () => string
  private readonly resolveHost: (hostname: string) => Promise<ResolvedAddress[]>
  private readonly request: (request: FetchWebTransportRequest) => Promise<FetchWebTransportResponse>

  constructor(config: WebCapabilityConfig, options: FetchWebProviderOptions = {}) {
    this.config = config
    this.nowIso = options.nowIso ?? (() => new Date().toISOString())
    this.resolveHost = options.resolveHost ?? resolveHostAddresses
    this.request = options.request ?? requestWithPinnedLookup
  }

  async fetch(request: WebFetchRequest): Promise<WebFetchResult> {
    request.signal.throwIfAborted()
    const controller = new AbortController()
    const timeout = setTimeout(() => controller.abort(), request.timeoutMs)
    const onAbort = () => controller.abort()
    request.signal.addEventListener('abort', onAbort, { once: true })
    try {
      let currentUrl = new URL(request.url)
      let redirectCount = 0
      let response: FetchWebTransportResponse | undefined

      while (true) {
        const policy = validateUrlPolicy(currentUrl.href, this.config)
        if (!policy.ok) throw new WebFetchPolicyError(policy.reason)
        const resolved = await awaitWithAbort(this.resolveDestination(policy.url), controller.signal)
        response = await this.request({
          url: policy.url,
          lookup: pinnedLookup(policy.url.hostname, resolved),
          signal: controller.signal
        })

        if (!isRedirectStatus(response.status)) break
        const location = response.location
        response.cancel()
        if (!location) throw new Error(`HTTP ${response.status} redirect is missing a Location header`)
        if (redirectCount >= MAX_WEB_REDIRECTS) throw new Error(`redirect limit (${MAX_WEB_REDIRECTS}) exceeded`)
        try {
          currentUrl = new URL(location, policy.url)
        } catch {
          throw new WebFetchPolicyError('redirect Location must be a valid absolute or relative HTTP URL')
        }
        redirectCount += 1
      }

      if (!response) throw new Error('web response is unavailable')
      if (response.status < 200 || response.status >= 300) {
        response.cancel()
        throw new Error(`HTTP ${response.status}`)
      }

      // Oversized pages truncate at maxBytes via the streaming read below.
      // Hard-failing on the declared content-length made most real pages
      // unfetchable whenever the model passed a small byte budget.
      const body = await readResponseBody(response, request.maxBytes)
      const buffer = Buffer.concat(body.chunks)
      const contentType = response.contentType
      const finalUrl = currentUrl.href
      const raw = buffer.toString('utf8')
      const extracted = await readWebDocument(raw, {
        url: finalUrl, contentType, truncated: body.truncated, mode: request.mode, maxBytes: request.maxBytes
      })
      if (request.discoverLinks && !body.truncated && extracted.reading.extractor === 'fallback' &&
          /^(text\/html|application\/xhtml\+xml)(;|$)/i.test(contentType ?? '')) {
        const { discoverArticleLinks } = await import('./web-reader-links.js')
        extracted.reading.links = discoverArticleLinks(raw, finalUrl)
      }
      controller.signal.throwIfAborted()
      return {
        sourceId: sourceIdFor('fetch', finalUrl),
        url: request.url,
        finalUrl,
        ...extracted,
        contentType,
        retrievedAt: this.nowIso(),
        byteCount: body.totalBytes,
        truncated: body.truncated
      }
    } finally {
      clearTimeout(timeout)
      request.signal.removeEventListener('abort', onAbort)
    }
  }

  private async resolveDestination(url: URL): Promise<ResolvedAddress[]> {
    const hostname = normalizedHostname(url.hostname)
    const literalFamily = isIP(hostname)
    if (literalFamily === 4 || literalFamily === 6) {
      if (!isPublicAddress(hostname)) {
        throw new WebFetchPolicyError('URL targets a non-public IP address')
      }
      return [{ address: hostname, family: literalFamily }]
    }

    let records: ResolvedAddress[]
    try {
      records = await this.resolveHost(hostname)
    } catch {
      throw new WebFetchPolicyError('hostname could not be resolved to a public address')
    }
    if (records.length === 0 || records.some((record) => !isResolvedPublicAddress(record))) {
      throw new WebFetchPolicyError('hostname resolves to a non-public address')
    }
    return records
  }
}
