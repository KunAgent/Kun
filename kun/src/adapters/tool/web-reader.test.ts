import { describe, expect, it, vi } from 'vitest'
import { readWebDocument } from './web-reader.js'
import { readResearchSources } from './web-research.js'
import { FetchWebProvider } from './web-local-fetch.js'
import { WebCapabilityConfig } from '../../contracts/capabilities.js'

const article = `<html><title>Kun 页面</title><nav>热门 精选</nav><article><h1>为什么批量写入</h1><a rel="author">小明</a><time datetime="2026-05-04">May 4, 2026</time><p>爬虫在处理请求时，每个链接都需要一次单独的数据库写入操作。在处理大型爬取任务时，它大部分时间都在等待。</p><pre><code>const count = 100;</code></pre><p>为了减少延迟，我们把数据分成不同批次，每个批次有一百条记录。现在每个节点可以同时处理一百条消息。</p></article></html>`
const url = 'https://example.com/'
const input = { url, maxBytes: 10000, contentType: 'text/html; charset=utf-8' }

describe('local Web Reader', () => {
  it('uses the pinned model for Chinese prose and code without retaining navigation', async () => {
    const page = await readWebDocument(article, input)
    expect(page.reading).toMatchObject({ extractor: 'webxtract', format: 'markdown', authors: ['小明'], publishedAt: '2026-05-04', codeBlocks: 1 })
    expect(page.text).toContain('```\nconst count = 100;')
    expect(page.text).not.toContain('热门')
    expect(page.reading.contentHash).toBe((await readWebDocument(article.replace('热门', '最近'), input)).reading.contentHash)
  })
  it('preserves full text, reference material, indentation and explicit truncation', async () => {
    const source = article.replace('const count', 'if x:\n    count') + '<table><tr><td>required</td></tr></table>'
    expect((await readWebDocument(source, input)).text).toContain('required')
    expect((await readWebDocument(source, input)).text).toContain('if x:\n    count')
    expect((await readWebDocument(article, { ...input, mode: 'full' })).text).toContain('热门')
    expect((await readWebDocument(article, { ...input, truncated: true })).reading.reason).toBe('truncated')
    expect((await readWebDocument('a\n    b', { ...input, contentType: 'text/markdown' })).text).toBe('a\n    b')
  })
  it('keeps the document title separate from inline vector icon labels and ignores cut-off tags', async () => {
    const raw = '<title>Map | MDN</title><svg><title>MDN</title></svg><title>Mozilla</title><p>API</p><a href="private'
    const result = await readWebDocument(raw, { ...input, truncated: true })
    expect(result.title).toBe('Map | MDN')
    expect(result.text).toBe('API')
  })
  it('does not lose the body after raw-text comparisons or malformed attribute names', async () => {
    const raw = `<script>if (n < 2) warn('hidden');</script><style>/* < */</style>
      <div "=""><p title = "x > y">Visible text</p></div>`
    const result = await readWebDocument(raw, { ...input, mode: 'full' })
    expect(result.text).toBe('Visible text')
  })
  it('keeps low-confidence articles in full unless the user prefers the reader', async () => {
    const body = 'Readable page content. '.repeat(8)
    vi.doMock('webxtract', () => ({ extract: async () => ({
      markdown: body, bodyText: body, bodyConfidence: 0.55, isArticle: true, isArticleConfidence: 0.92,
      authors: [], codeBlocks: [], images: []
    }) }))
    try {
      const raw = `<div>Other content</div><p>${body}</p>`
      expect((await readWebDocument(raw, input)).reading.reason).toBe('low-quality')
      expect((await readWebDocument(raw, { ...input, mode: 'reader' })).reading.extractor).toBe('webxtract')
    } finally { vi.doUnmock('webxtract') }
  })
  it('falls back if the model throws, without leaking its error', async () => {
    vi.doMock('webxtract', () => ({ extract: vi.fn().mockRejectedValue(new Error('broken')) }))
    try {
      const page = await readWebDocument(article, input)
      expect(page.reading.reason).toBe('extract-failed')
      expect(page.text).toContain('批量写入')
    } finally { vi.doUnmock('webxtract') }
  })
  it('discovers only public same-origin index links on demand, without requesting them', async () => {
    const index = `<nav><a href="/navigation">nav</a></nav><main><a href="/post#one">News</a>
      <a href="/post#two">News again</a><a href="//another.org/other">Other</a>
      <a href="/tracking?x=y">Ad</a><a href="file:///hello">File</a></main>`
    const request = vi.fn(async () => ({ status: 200, contentType: input.contentType,
      body: (async function* () { yield Buffer.from(index) })(), cancel: () => {} }))
    const provider = new FetchWebProvider(WebCapabilityConfig.parse({ enabled: true, fetchEnabled: true }), {
      request, resolveHost: async () => [{ address: '93.184.216.34', family: 4 }]
    })
    const base = { url, maxBytes: 10000, timeoutMs: 3000, signal: new AbortController().signal }
    expect((await provider.fetch(base)).reading?.links).toBeUndefined()
    expect((await provider.fetch({ ...base, discoverLinks: true })).reading?.links).toEqual([url + 'post'])
    expect(request).toHaveBeenCalledTimes(2)
  })
  it('keeps citations, deduplicates bodies and enforces the transport policy for every URL', async () => {
    const request = vi.fn(async () => ({ status: 200, contentType: input.contentType,
      body: (async function* () { yield Buffer.from(article) })(), cancel: () => {} }))
    const provider = new FetchWebProvider(WebCapabilityConfig.parse({ enabled: true, fetchEnabled: true }), {
      request, resolveHost: async () => [{ address: '93.184.216.34', family: 4 }]
    })
    const result = await readResearchSources(provider, [url, url, url + 'copy', 'http://127.0.0.1/'], {
      maxBytes: 10000, timeoutMs: 3000, signal: new AbortController().signal
    })
    expect(request).toHaveBeenCalledTimes(2)
    expect(result.documents[1]).toMatchObject({ duplicateOf: result.documents[0].sourceId, text: '' })
    expect(result.citations).toHaveLength(2)
    expect(result.failures).toHaveLength(1)
  })
})
