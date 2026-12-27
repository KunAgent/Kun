import { z } from 'zod'
import type { WebFetchResult } from '../../kun/src/ports/web-provider'

const url = z.string().min(1).max(4096).url()
const id = z.string().min(1).max(256)
const mode = z.enum(['auto', 'reader', 'full']).default('auto')
export const ReaderRequest = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('url'), url, mode }),
  z.strictObject({ kind: z.literal('preview'), url, guestWebContentsId: z.number().int().positive(), mode }),
  z.strictObject({ kind: z.literal('browser'), url, threadId: id, turnId: id.optional(), sessionId: id, tabId: id, mode })
])
export type ReaderRequest = z.input<typeof ReaderRequest>
export type BrowserReadRequest = Extract<ReaderRequest, { kind: 'browser' }>
export type ReaderPage = WebFetchResult
export type ReaderResponse = { ok: true; page: ReaderPage } | { ok: false; message: string }

export const MAX_READER_URLS = 5
export function readerUrls(value: string): string[] {
  const lines = value.split(/\r?\n/).map(s => s.trim()).filter(Boolean)
  const urls = new Set<string>()
  for (const line of lines) {
    if (line.length > 4096 || !/^https?:\/\//i.test(line)) return []
    try {
      const parsed = new URL(line)
      if (parsed.username || parsed.password) return []
      parsed.hash = ''
      if (parsed.href.length > 4096) return []
      urls.add(parsed.href)
    } catch { return [] }
  }
  return urls.size <= MAX_READER_URLS ? [...urls] : []
}

// Persist only compact fingerprints, never page text, alongside the user-selected URLs.
const fingerprint = z.string().regex(/^[a-f0-9]{32}$/)
export const watchUrls = z.array(z.string().trim().min(1).max(4096).regex(/^\S+$/)).min(1).max(MAX_READER_URLS)
  .refine(lines => readerUrls(lines.join('\n')).length > 0, 'Expected credential-free HTTP(S) URLs')
  .transform(lines => readerUrls(lines.join('\n')))
export const webWatchSchema = z.strictObject({
  urls: watchUrls,
  baseline: z.strictObject({
    key: fingerprint,
    pages: z.array(z.strictObject({
      hash: fingerprint,
      blocks: z.array(fingerprint).max(128),
      links: z.array(fingerprint).max(40)
    })).min(1).max(MAX_READER_URLS)
  }).optional()
})
export type WebWatch = z.infer<typeof webWatchSchema>
export type WatchBaseline = NonNullable<WebWatch['baseline']>
export function recurringSchedule(kind: string): boolean {
  return kind === 'daily' || kind === 'interval'
}
