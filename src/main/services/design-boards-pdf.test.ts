import { execFile } from 'node:child_process'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { renderDesignBoardsPdf } from './design-boards-pdf'

const mock = vi.hoisted(() => ({
  open: vi.fn(), load: vi.fn(), ready: vi.fn(), print: vi.fn(), destroy: vi.fn(),
  getDocument: vi.fn(), release: vi.fn()
}))
vi.mock('electron', () => ({
  BrowserWindow: class {
    constructor(options: unknown) { mock.open(options) }
    loadFile = mock.load
    webContents = {
      setWindowOpenHandler: vi.fn(), on: vi.fn(), executeJavaScript: mock.ready, printToPDF: mock.print
    }
    isDestroyed = () => false
    destroy = mock.destroy
  }
}))
vi.mock('./write-pdf-text-service', () => ({ loadPdfJs: async () => ({ getDocument: mock.getDocument }) }))

const boards = [
  { title: '"</iframe>', html: '<style>body{color:red}</style>A &amp; B', width: 390, height: 844 },
  { title: 'second', html: '<style>body{color:blue}</style>C' }
]

describe('renderDesignBoardsPdf', () => {
  let html: string
  beforeEach(() => {
    vi.resetAllMocks()
    mock.load.mockImplementation(async file => { html = await readFile(file, 'utf8') })
    mock.ready.mockResolvedValue(2)
    mock.print.mockResolvedValue(Buffer.from('PDF'))
    mock.getDocument.mockReturnValue({
      promise: Promise.resolve({
        numPages: 2,
        getPage: async (i: number) => ({
          getViewport: () => i === 1 ? { width: 390, height: 844 } : { width: 1200, height: 900 }
        })
      }),
      destroy: mock.release
    })
  })
  afterEach(() => { vi.useRealTimers() })

  it('prints ordered, scriptless frames with independent paper sizes and backgrounds', async () => {
    await expect(renderDesignBoardsPdf(boards)).resolves.toEqual(Buffer.from('PDF'))
    expect(mock.open).toHaveBeenCalledWith(expect.objectContaining({
      show: false, webPreferences: expect.objectContaining({ sandbox: true, nodeIntegration: false, contextIsolation: true })
    }))
    expect(html.match(/<iframe sandbox="allow-same-origin"/g)).toHaveLength(2)
    expect(html).toContain('title="&quot;&lt;/iframe&gt;"')
    expect(html).not.toContain('<style>body')
    expect(html).toContain('A &amp;amp; B')
    expect(html).toMatch(/page:board0.*color:red.*page:board1.*color:blue/s)
    expect(html).toContain('@page board0 { size: 390px 844px')
    expect(html).toContain('@page board1 { size: 1200px 900px')
    expect(mock.print).toHaveBeenCalledWith(expect.objectContaining({ printBackground: true, preferCSSPageSize: true }))
    expect(mock.release).toHaveBeenCalledOnce()
    expect(mock.destroy).toHaveBeenCalledOnce()
    await expect(readFile(mock.load.mock.calls[0][0])).rejects.toMatchObject({ code: 'ENOENT' })
  })

  it('rejects missing content and invalid dimensions before opening a window', async () => {
    for (const input of [[], [{ title: '', html: ' ' }], ...[NaN, Infinity, 0, -1].map(width => [{ ...boards[0], width }])]) {
      await expect(renderDesignBoardsPdf(input)).rejects.toThrow()
    }
    expect(mock.open).not.toHaveBeenCalled()
  })

  it('does not print an incomplete frame set', async () => {
    mock.ready.mockResolvedValue(1)
    await expect(renderDesignBoardsPdf(boards)).rejects.toThrow('Incomplete')
    expect(mock.print).not.toHaveBeenCalled()
    expect(mock.destroy).toHaveBeenCalledOnce()
  })

  it.each([1, 3])('rejects a partial or extra-page PDF (%i pages)', async numPages => {
    mock.getDocument.mockReturnValue({ promise: Promise.resolve({ numPages }), destroy: mock.release })
    await expect(renderDesignBoardsPdf(boards)).rejects.toThrow(`Expected 2 PDF pages, got ${numPages}`)
    expect(mock.release).toHaveBeenCalledOnce()
    expect(mock.destroy).toHaveBeenCalledOnce()
  })

  it('rejects sheets in the wrong size order', async () => {
    await expect(renderDesignBoardsPdf([...boards].reverse())).rejects.toThrow('Unexpected PDF page size')
    expect(mock.release).toHaveBeenCalledOnce()
  })

  it.each(['load', 'print'] as const)('cleans up after %s failure', async step => {
    mock[step].mockRejectedValue(new Error('failed'))
    await expect(renderDesignBoardsPdf(boards)).rejects.toThrow('failed')
    expect(mock.destroy).toHaveBeenCalledOnce()
    await expect(readFile(mock.load.mock.calls[0][0])).rejects.toMatchObject({ code: 'ENOENT' })
  })

  it('destroys a stalled render on timeout', async () => {
    vi.useFakeTimers()
    mock.ready.mockImplementation(() => new Promise(() => {}))
    const result = expect(renderDesignBoardsPdf(boards)).rejects.toThrow('timed out')
    await vi.waitFor(() => expect(mock.ready).toHaveBeenCalled())
    await vi.advanceTimersByTimeAsync(60_000)
    await result
    expect(mock.destroy).toHaveBeenCalledOnce()
  })
})

// Opt in on a desktop: KUN_TEST_ELECTRON=1 npx vitest run src/main/services/design-boards-pdf.test.ts
it.runIf(process.env.KUN_TEST_ELECTRON === '1')('prints mixed sizes and ordered text in real Electron', async () => {
  const { build } = await import('esbuild')
  const electron = createRequire(import.meta.url)('electron') as string
  const dir = await mkdtemp(join(process.cwd(), '.boards-pdf-test-'))
  try {
    const outfile = join(dir, 'smoke.mjs')
    await build({
      bundle: true, format: 'esm', platform: 'node', packages: 'external', outfile,
      stdin: { resolveDir: process.cwd(), contents: `
        import { app } from 'electron'
        import assert from 'node:assert/strict'
        import { renderDesignBoardsPdf } from './src/main/services/design-boards-pdf.ts'
        import { loadPdfJs } from './src/main/services/write-pdf-text-service.ts'
        app.on('window-all-closed', () => {})
        app.whenReady().then(async () => {
          const labels = ['Alpha', 'Beta', 'Gamma']
          const bytes = await renderDesignBoardsPdf(labels.map((title, i) => ({
            title, width: i ? 1280 : 390, height: i ? 720 : 844,
            html: '<style>body{background:#ff0000} .other' + i + '{display:none}</style>' +
              '<p class="other' + ((i + 1) % 3) + '">' + title + '</p><script>document.body.remove()</script>'
          })))
          const { getDocument, OPS } = await loadPdfJs()
          const task = getDocument({ data: new Uint8Array(bytes) })
          const doc = await task.promise
          assert.equal(doc.numPages, 3)
          for (const [i, label] of labels.entries()) {
            const page = await doc.getPage(i + 1)
            const text = (await page.getTextContent()).items.map(item => item.str).join('')
            assert.equal(text.trim(), label)
            const ops = await page.getOperatorList()
            assert.ok(ops.fnArray.some((op, n) => op === OPS.setFillRGBColor &&
              ops.argsArray[n][0] === '#ff0000'), 'Missing red board background')
          }
          await task.destroy()
          console.log('Verified 3 boards')
          app.quit()
        }).catch(error => { console.error(error); app.exit(1) })
      ` }
    })
    const { stdout } = await promisify(execFile)(electron, [`--user-data-dir=${dir}`, outfile], { timeout: 80_000 })
    expect(stdout).toContain('Verified 3 boards')
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
}, 90_000)
