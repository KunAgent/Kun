import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { requestThumbnail } from './work-document-thumbnail'
import { renderPdfThumbnail } from '../../lib/render-pdf-thumbnail'

vi.mock('../../lib/render-pdf-thumbnail', () => ({ renderPdfThumbnail: vi.fn(async () => 'data:image/webp,preview') }))
const readWorkspacePdf = vi.fn(async () => ({ ok: true, dataBase64: 'AQID' }))
const readWorkspaceFile = vi.fn(async () => ({ ok: true, content: '# First\n' + 'a'.repeat(5000) + '\nLast paragraph' }))
const input = { workspaceRoot: '/work', path: '/work/a.pdf' }
const position = { page: 3, pages: 5, ratio: 0.5, offset: 0 }
const maxBytes = 24 * 1024 * 1024
beforeEach(() => {
  vi.clearAllMocks()
  vi.stubGlobal('window', { kunGui: { readWorkspacePdf, readWorkspaceFile } })
})
afterEach(() => vi.unstubAllGlobals())

it('shares a bounded read across cover consumers and a later bookmark page', async () => {
  const first = requestThumbnail(input), second = requestThumbnail(input)
  first.release()
  expect((await second.result)?.kind).toEqual('pdf')
  const resume = requestThumbnail({ ...input, position })
  await resume.result
  expect(readWorkspacePdf).toHaveBeenCalledExactlyOnceWith({ ...input, maxBytes })
  expect(renderPdfThumbnail).toHaveBeenCalledWith('AQID', 1, 400, expect.any(AbortSignal))
  expect(renderPdfThumbnail).toHaveBeenCalledWith('AQID', 3, 400, expect.any(AbortSignal))
  second.release()
  resume.release()
})

it('uses metadata to reject oversized files and never retries a capped read without the limit', async () => {
  const large = requestThumbnail({ ...input, size: maxBytes + 1 })
  expect(await large.result).toBeNull()
  large.release()
  expect(readWorkspacePdf).not.toHaveBeenCalled()
  readWorkspacePdf.mockResolvedValueOnce({ ok: false, dataBase64: '' })
  const unknown = requestThumbnail(input)
  expect(await unknown.result).toBeNull()
  unknown.release()
  expect(readWorkspacePdf).toHaveBeenCalledExactlyOnceWith({ ...input, maxBytes })
  expect(renderPdfThumbnail).not.toHaveBeenCalled()
})

it('caches only versioned rasters per page, bypassing disk and cache for drafts', async () => {
  const version = { ...input, mtimeMs: 10, size: 3 }
  for (const item of [version, version, { ...version, position }, { ...version, size: 4 }, { ...version, mtimeMs: 11 }, input, input]) {
    const request = requestThumbnail(item)
    expect((await request.result)?.kind).toBe('pdf')
    request.release()
  }
  expect(readWorkspacePdf).toHaveBeenCalledTimes(6)
  expect(renderPdfThumbnail).toHaveBeenCalledTimes(6)
  const draft = requestThumbnail(version, 'BAUG')
  await draft.result
  draft.release()
  expect(renderPdfThumbnail).toHaveBeenLastCalledWith('BAUG', 1, 400, expect.any(AbortSignal))
  expect(readWorkspacePdf).toHaveBeenCalledTimes(6)
})

it('does not cache a read under a stale listing version or render a released page', async () => {
  const version = { ...input, mtimeMs: 30 }
  const changed = { ok: true, dataBase64: 'AQID', mtimeMs: 31 }
  readWorkspacePdf.mockResolvedValueOnce(changed)
  const first = requestThumbnail(version)
  await first.result
  first.release()
  let finish!: (value: typeof changed) => void
  readWorkspacePdf.mockImplementationOnce(() => new Promise((resolve) => { finish = resolve }))
  const next = requestThumbnail(version)
  const resume = requestThumbnail({ ...version, position })
  await vi.waitFor(() => expect(readWorkspacePdf).toHaveBeenCalledTimes(2))
  next.release()
  finish(changed)
  expect(await next.result).toBeNull()
  expect((await resume.result)?.kind).toBe('pdf')
  expect(renderPdfThumbnail).toHaveBeenCalledTimes(2)
  expect(renderPdfThumbnail).toHaveBeenLastCalledWith('AQID', 3, 400, expect.any(AbortSignal))
  resume.release()
})

it('cancels only the last lease and discards late raster results', async () => {
  const version = { ...input, mtimeMs: 23 }
  let finish!: (url: string) => void
  vi.mocked(renderPdfThumbnail).mockImplementationOnce(() => new Promise((resolve) => { finish = resolve }))
  const first = requestThumbnail(version), second = requestThumbnail(version)
  await vi.waitFor(() => expect(renderPdfThumbnail).toHaveBeenCalledOnce())
  const signal = vi.mocked(renderPdfThumbnail).mock.calls[0][3]!
  first.release()
  first.release()
  expect(signal.aborted).toBe(false)
  second.release()
  expect(signal.aborted).toBe(true)
  finish('late')
  expect(await second.result).toBeNull()
  const fresh = requestThumbnail(version)
  expect(await fresh.result).toEqual({ kind: 'pdf', url: 'data:image/webp,preview' })
  fresh.release()
})

it('prefers an open draft and loads a bounded excerpt near the saved scroll fraction', async () => {
  const md = { ...input, path: '/work/notes.md' }
  const draft = requestThumbnail(md, 'Not saved')
  expect(await draft.result).toEqual({ kind: 'text', text: 'Not saved' })
  draft.release()
  expect(readWorkspaceFile).not.toHaveBeenCalled()
  const resume = requestThumbnail({ ...md, position: { ratio: 1 } })
  expect(await resume.result).toEqual({ kind: 'text', chapter: 'First', text: expect.stringMatching(/^a+\nLast paragraph$/) })
  resume.release()
})

it('finds the chapter at a bookmark, ignoring fenced examples and later headings', async () => {
  const md = { ...input, path: '/work/notes.md', position: { ratio: 0.75 } }
  const draft = requestThumbnail(md, '# Title\n## **Methods**\n```md\n# example\n```\n' + 'a'.repeat(200) + '\n## Next')
  expect(await draft.result).toMatchObject({ chapter: 'Methods' })
  draft.release()
})

it('does not load cancelled, unrelated, or out-of-workspace paths', async () => {
  const cancelled = requestThumbnail(input)
  cancelled.release()
  expect(await cancelled.result).toBeNull()
  for (const path of ['/work2/file.pdf', '/work/../a.md', '/work/private.txt']) {
    const request = requestThumbnail({ ...input, path })
    expect(await request.result).toBeNull()
    request.release()
  }
  expect(readWorkspaceFile).not.toHaveBeenCalled()
  expect(readWorkspacePdf).not.toHaveBeenCalled()
})
