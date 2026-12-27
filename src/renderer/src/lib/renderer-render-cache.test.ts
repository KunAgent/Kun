import { afterEach, expect, it, vi } from 'vitest'
import { clearHighlightCodeCache, highlightCodeHtml, highlightCodeCacheSize, renderFallbackCodeHtml } from './code-highlighting'
import { clearMermaidCache, renderMermaid } from './mermaid-render'
import { trimRendererMemoryCaches } from './renderer-memory-caches'
import { acquireSharedPdfWorker } from './pdf-worker-pool'

const { highlight, diagram } = vi.hoisted(() => ({ highlight: vi.fn(), diagram: vi.fn() }))
vi.mock('shiki', () => ({ codeToHtml: highlight }))
vi.mock('mermaid', () => ({ default: { initialize: vi.fn(), render: diagram } }))

afterEach(() => {
  clearHighlightCodeCache()
  clearMermaidCache()
  vi.resetAllMocks()
})

it('trims both render caches without closing a leased PDF worker and detects a no-op', async () => {
  const destroy = vi.fn()
  const lease = acquireSharedPdfWorker(class { destroy = destroy } as never)
  try {
    highlight.mockResolvedValue('code')
    diagram.mockResolvedValue({ svg: '<diagram/>' })
    await highlightCodeHtml('const x = 1', 'ts')
    await renderMermaid('graph TD; A-->B', 'light')
    expect(trimRendererMemoryCaches()).toBe(true)
    expect(highlightCodeCacheSize()).toBe(0)
    expect(trimRendererMemoryCaches()).toBe(false)
    expect(destroy).not.toHaveBeenCalled()
    await renderMermaid('graph TD; A-->B', 'light')
    expect(diagram).toHaveBeenCalledTimes(2)
    expect(trimRendererMemoryCaches()).toBe(true)
  } finally {
    lease.release()
  }
  expect(trimRendererMemoryCaches()).toBe(true)
  expect(destroy).toHaveBeenCalledOnce()
  expect(trimRendererMemoryCaches()).toBe(false)
})

it('does not let late Shiki output refill a trimmed cache or detach a newer request', async () => {
  let finish!: (html: string) => void
  let finishCurrent!: (html: string) => void
  highlight.mockImplementationOnce(() => new Promise<string>(resolve => { finish = resolve }))
    .mockImplementationOnce(() => new Promise<string>(resolve => { finishCurrent = resolve }))
  const old = highlightCodeHtml('const example = 42', 'ts')
  await vi.waitFor(() => expect(highlight).toHaveBeenCalledOnce())
  clearHighlightCodeCache()
  const current = () => highlightCodeHtml('const example = 42', 'ts')
  const fresh = current()
  await vi.waitFor(() => expect(highlight).toHaveBeenCalledTimes(2))
  finish('old')
  expect(await old).toBe('old')
  expect(highlightCodeCacheSize()).toBe(0)
  const joined = current()
  finishCurrent('new')
  expect(await Promise.all([fresh, joined])).toEqual(['new', 'new'])
  expect(await current()).toBe('new')
  expect(highlight).toHaveBeenCalledTimes(2)
})

it('keeps escaped code visible on failure and can retry after a cache trim', async () => {
  const code = '<b>你好🙂 & "text"</b>\n\nend'
  highlight.mockRejectedValueOnce(new Error('temporary failure')).mockResolvedValueOnce('styled')
  const fallback = await highlightCodeHtml(code, 'ts')
  expect(fallback).toBe(renderFallbackCodeHtml(code))
  expect(fallback).toContain('&lt;b&gt;你好🙂 &amp; &quot;text&quot;&lt;/b&gt;')
  clearHighlightCodeCache()
  expect(await highlightCodeHtml(code, 'ts')).toBe('styled')
})

it('keeps diagram themes separate and lets a queued copy recover from a transient render error', async () => {
  const code = 'graph TD; A-->B'
  diagram.mockRejectedValueOnce(new Error('temporary failure'))
    .mockResolvedValueOnce({ svg: '<light/>' }).mockResolvedValueOnce({ svg: '<dark/>' })
  const results = await Promise.all([renderMermaid(code, 'light'), renderMermaid(code, 'light'), renderMermaid(code, 'dark')])
  expect(results).toEqual([
    { ok: false, message: 'temporary failure' }, { ok: true, svg: '<light/>' }, { ok: true, svg: '<dark/>' }
  ])
  expect(await renderMermaid(code, 'light')).toEqual(results[1])
  expect(await renderMermaid(code, 'dark')).toEqual(results[2])
  expect(diagram).toHaveBeenCalledTimes(3)
})

it('coalesces duplicate diagrams and never recaches the result of an earlier generation', async () => {
  const render = () => renderMermaid('graph TD; A-->B', 'dark')
  diagram.mockResolvedValueOnce({ svg: '<old/>' }).mockResolvedValue({ svg: '<new/>' })
  const queued = Array.from({ length: 8 }, render)
  clearMermaidCache()
  const pending = Array.from({ length: 24 }, render)
  expect(await Promise.all(queued)).toEqual(Array(8).fill({ ok: true, svg: '<old/>' }))
  const batch = await Promise.all(pending)
  expect(batch.every(result => result.ok && result.svg === '<new/>')).toBe(true)
  expect(await render()).toEqual(batch[0])
  expect(diagram).toHaveBeenCalledTimes(2)
})
