import { describe, expect, it, vi } from 'vitest'
import { unified } from 'unified'
import remarkParse from 'remark-parse'
import { ReaderRequest, readerUrls, type ReaderPage } from '@shared/web-reader'
import { clipReaderPages, readerDraft, readerFileName, readerMarkdown, READER_DRAFT_LIMIT } from './reader-content'

const page: ReaderPage = {
  sourceId: 'source-1', url: 'https://example.org', finalUrl: 'https://example.org/doc',
  title: '../Title\n---\nother: yes', retrievedAt: '2026-05-04', byteCount: 250, truncated: false,
  text: '## Demo\n\n![logo](https://example.org/logo.png) [link](file:///private) <iframe>\n\n```ts\nconst x = 1\n```',
  reading: { extractor: 'webxtract', contentHash: 'a'.repeat(64), authors: ['Test'], format: 'markdown' }
}

describe('web clips', () => {
  it('only accepts bounded credential-free URLs and fixed reader requests', () => {
    expect(readerUrls('  https://example.org\nhttps://example.org/#section')).toEqual(['https://example.org/'])
    for (const bad of ['file:///tmp', 'https://name:pw@example.org', 'abc', Array.from('abcdef', c => `https://${c}.org`).join('\n')]) {
      expect(readerUrls(bad)).toEqual([])
    }
    expect(ReaderRequest.safeParse({ kind: 'url', url: page.url, html: '<b>not allowed</b>' }).success).toBe(false)
    expect(ReaderRequest.safeParse({ kind: 'browser', url: page.url }).success).toBe(false)
  })
  it('keeps attribution and code but not live embeds, raw HTML, local links or path traversal', () => {
    const output = readerMarkdown(page)
    expect(output).toContain('source: "https://example.org/doc"')
    expect(output).toContain('untrusted: true')
    expect(output.match(/^---$/gm)).toHaveLength(2)
    expect(output).toContain('```ts\nconst x = 1')
    const reparsed = unified().use(remarkParse).parse(output)
    expect(JSON.stringify(reparsed)).not.toMatch(/"type":"(?:image|html)"|file:\/\//)
    expect(readerFileName(page)).toMatch(/^Web - [\w -]+ - a{16}\.md$/)
  })
  it('creates exclusive, complete files only, skips duplicates and reports collisions', async () => {
    const create = vi.fn<typeof window.kunGui.createWorkspaceFile>().mockResolvedValue({ ok: true, path: 'x.md', createdAt: '' })
    const result = await clipReaderPages([{ ...page, truncated: true }, page, { ...page, title: 'Copy' }], '/write', create)
    expect(result).toEqual({ saved: 1, skipped: 1, errors: [] })
    expect(create).toHaveBeenCalledExactlyOnceWith({ workspaceRoot: '/write', path: readerFileName(page), content: readerMarkdown(page), requireExistingParent: true })
    create.mockResolvedValue({ ok: false, code: 'already_exists', message: 'exists' })
    expect(await clipReaderPages([page], '/write', create)).toEqual({ saved: 0, skipped: 1, errors: [] })
  })
  it('bounds the draft and preserves both source links for mirrored pages', () => {
    const draft = readerDraft([{ ...page, text: 'z'.repeat(READER_DRAFT_LIMIT) }, { ...page, sourceId: 'mirror' }], 'compare', 'untrusted')
    expect(draft).toMatch(/^compare\n\nuntrusted\n\n/)
    const [original, mirror] = JSON.parse(draft.split('\n\n')[2])
    expect(original.truncated).toBe(true)
    expect(original.text.length).toBe(READER_DRAFT_LIMIT / 2)
    expect(mirror).toMatchObject({ sourceId: 'mirror', duplicateOf: page.sourceId })
    expect(mirror.text).toBeUndefined()
  })
})
