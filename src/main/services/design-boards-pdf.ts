import { BrowserWindow } from 'electron'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { loadPdfJs } from './write-pdf-text-service'

type Board = { html: string; title: string; width?: number; height?: number }

function attribute(value: string): string {
  return value.replaceAll('&', '&amp;').replaceAll('"', '&quot;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')
}

function printDocument(boards: Required<Board>[]): string {
  const rules = boards.map(({ width, height }, i) =>
    `@page board${i} { size: ${width}px ${height}px; margin: 0 }`
  )
  // Only the short anchors participate in pagination. A full-height in-flow
  // iframe can spill onto another sheet due to Chromium's print rounding.
  const pages = boards.map(({ html, title, width, height }, i) =>
    `<section style="page:board${i}"><iframe sandbox="allow-same-origin" title="${attribute(title)}" width="${width}" height="${height}" srcdoc="${attribute(html)}"></iframe></section>`
  )
  return `<!doctype html><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; frame-src 'self'; style-src 'unsafe-inline' data:; img-src data:; font-src data:; base-uri 'none'; form-action 'none'">
<style>
html,body { margin:0; padding:0 }
section { position:relative; height:1px; break-inside:avoid }
section + section { break-before:page }
iframe { position:absolute; top:0; left:0; display:block; border:0 }
${rules.join('\n')}
</style><body>${pages.join('')}</body>`
}

// The parent can await frame resources, but the sandbox never allows scripts.
const ready = `Promise.all(Array.from(document.querySelectorAll('iframe'), async frame => {
  const doc = frame.contentDocument
  if (!doc || doc.URL !== 'about:srcdoc' || doc.readyState !== 'complete') throw Error('Board failed to load')
  await Promise.all(Array.from(doc.images, image => {
    image.loading = 'eager'
    return image.decode().catch(() => undefined)
  }))
  await doc.fonts.ready
})).then(results => results.length)`

async function verifyPages(pdf: Buffer, boards: Required<Board>[]): Promise<void> {
  const pdfjs = await loadPdfJs()
  const task = pdfjs.getDocument({ data: new Uint8Array(pdf), disableFontFace: true, useSystemFonts: false })
  try {
    const doc = await task.promise
    if (doc.numPages !== boards.length) throw new Error(`Expected ${boards.length} PDF pages, got ${doc.numPages}`)
    for (const [i, board] of boards.entries()) {
      const page = await doc.getPage(i + 1)
      const size = page.getViewport({ scale: 96 / 72 })
      // CSS pixels are converted to integral printer units and back.
      if (Math.abs(size.width - board.width) > 2 || Math.abs(size.height - board.height) > 2) {
        throw new Error(`Unexpected PDF page size for board ${i + 1}`)
      }
    }
  } finally {
    await task.destroy()
  }
}

export async function renderDesignBoardsPdf(boards: Board[]): Promise<Buffer> {
  if (!Array.isArray(boards) || !boards.length) throw new Error('No design boards to export')
  const pages = Array.from(boards, board => {
    if (!board || typeof board.html !== 'string' || !board.html.trim()) throw new Error('Empty design board')
    const { width = 1200, height = 900 } = board
    if (![width, height].every(n => Number.isFinite(n) && n >= 1)) throw new Error('Invalid board size')
    return { ...board, width: Math.round(width), height: Math.round(height) }
  })
  const html = printDocument(pages)
  let pdf: Buffer
  const dir = await mkdtemp(join(tmpdir(), 'kun-design-pdf-'))
  try {
    const file = join(dir, 'boards.html')
    await writeFile(file, html, 'utf8')
    const win = new BrowserWindow({
      show: false, backgroundColor: '#ffffff', width: 1200, height: 900,
      webPreferences: { sandbox: true, nodeIntegration: false, contextIsolation: true }
    })
    let timer: ReturnType<typeof setTimeout> | undefined
    try {
      win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
      win.webContents.on('will-frame-navigate', event => {
        if (event.url !== 'about:srcdoc') event.preventDefault()
      })
      const print = async () => {
        await win.loadFile(file)
        const loaded = await win.webContents.executeJavaScript(ready)
        if (loaded !== pages.length) throw new Error('Incomplete design board document')
        return win.webContents.printToPDF({ printBackground: true, preferCSSPageSize: true })
      }
      pdf = await Promise.race([print(), new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error('Design PDF rendering timed out')), 60_000)
      })])
    } finally {
      clearTimeout(timer)
      if (!win.isDestroyed()) win.destroy()
    }
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
  await verifyPages(pdf, pages)
  return pdf
}
