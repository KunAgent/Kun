import { link, mkdir, mkdtemp, readdir, readFile, rm, symlink, truncate, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { createHash } from 'node:crypto'
import { buildDesign3dBoardHtml } from '../../shared/design-3d'
import { join } from 'node:path'
import { app, dialog } from 'electron'
import JSZip from 'jszip'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { DESIGN_EXPORT_MAX_BOARDS, DESIGN_EXPORT_MAX_DIMENSION } from '../../shared/design-export'
import { designExportPayloadSchema } from '../ipc/app-ipc-schemas/workspace'
import { renderDesignBoardsPdf } from './design-boards-pdf'
import { exportDesignPrototype } from './write-export-service'

vi.mock('electron', () => ({ app: { getPath: vi.fn() }, BrowserWindow: class {}, dialog: { showSaveDialog: vi.fn() } }))
vi.mock('./design-boards-pdf', () => ({ renderDesignBoardsPdf: vi.fn() }))

const first = { path: 'z.html', title: '../首页:*', width: 390, height: 844 }
const second = { path: 'a.HTML', title: '../首页:*', width: 1440, height: 900 }
const batch = { path: first.path, boards: [first, second], format: 'html' as const }

describe('design export IPC', () => {
  const valid = { ...batch, workspaceRoot: '/workspace' }

  it('accepts legacy requests and preserves ordered pixel dimensions at the limits', () => {
    const legacy = { path: first.path, format: 'pdf' }
    expect(designExportPayloadSchema.parse(legacy)).toEqual(legacy)
    const boards = Array(DESIGN_EXPORT_MAX_BOARDS).fill({ ...first, width: 1, height: DESIGN_EXPORT_MAX_DIMENSION })
    expect(designExportPayloadSchema.parse({ ...valid, boards }).boards).toEqual(boards)
    expect(designExportPayloadSchema.parse(valid)).toEqual(valid)
  })

  it.each([
    { boards: null }, { boards: [] }, { boards: Array(DESIGN_EXPORT_MAX_BOARDS + 1).fill(first) },
    { path: second.path }, { workspaceRoot: undefined }, { format: 'zip' },
    { boards: [first, { ...second, path: 'a.txt' }] },
    { boards: [first, { ...second, title: ' ' }] },
    { boards: [first, { ...second, width: 0 }] },
    { boards: [first, { ...second, height: DESIGN_EXPORT_MAX_DIMENSION + 1 }] },
    { boards: [first, { ...second, html: '<div>' }] }
  ])('rejects invalid board payload #%#', (patch) => {
    expect(designExportPayloadSchema.safeParse({ ...valid, ...patch }).success).toBe(false)
  })
})

describe('exportDesignPrototype', () => {
  let root: string
  let workspaceRoot: string
  let filePath: string
  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), 'kun-design-export-'))
    workspaceRoot = join(root, 'workspace')
    await mkdir(workspaceRoot)
    await writeFile(join(workspaceRoot, first.path), '<p>一</p>')
    await writeFile(join(workspaceRoot, second.path), '<p>二</p>')
    filePath = join(root, 'result')
    vi.mocked(app.getPath).mockReset().mockReturnValue(join(root, 'Downloads'))
    vi.mocked(dialog.showSaveDialog).mockReset().mockResolvedValue({ canceled: false, filePath })
    vi.mocked(renderDesignBoardsPdf).mockReset()
  })
  afterEach(async () => { await rm(root, { recursive: true, force: true }) })

  it('keeps the original single HTML document without wrapping it in a ZIP', async () => {
    const result = await exportDesignPrototype({ workspaceRoot, path: first.path, format: 'html' })
    expect(result).toMatchObject({ ok: true, path: `${filePath}.html`, format: 'html' })
    expect(await readFile(`${filePath}.html`, 'utf8')).toBe('<p>一</p>')
  })

  it('suggests Downloads and refuses managed boards through direct and aliased parents', async () => {
    const managed = join(workspaceRoot, '.kun-design', 'project', 'board')
    const alias = join(root, 'alias')
    await mkdir(managed, { recursive: true })
    await symlink(managed, alias, 'junction')
    await writeFile(join(managed, 'v1.html'), 'original')
    await writeFile(join(managed, 'v2.html'), 'other')
    const request = { workspaceRoot, path: '.kun-design/project/board/v1.html', format: 'html' as const, filename: 'Chair' }
    for (const target of [join(managed, 'v1.html'), join(managed, 'v2'), join(alias, 'v2.html'), join(alias, 'new')]) {
      vi.mocked(dialog.showSaveDialog).mockResolvedValueOnce({ canceled: false, filePath: target })
      expect(await exportDesignPrototype(request)).toMatchObject({ ok: false, canceled: false, message: expect.stringContaining('.kun-design') })
    }
    expect(app.getPath).toHaveBeenCalledWith('downloads')
    expect(dialog.showSaveDialog).toHaveBeenCalledWith(expect.objectContaining({ defaultPath: join(root, 'Downloads', 'Chair.html') }))
    expect(await readdir(managed).then(files => files.sort())).toEqual(['v1.html', 'v2.html'])
    expect(await readFile(join(managed, 'v2.html'), 'utf8')).toBe('other')
  })

  it('protects the original board outside managed folders but can replace a previous export', async () => {
    const source = join(workspaceRoot, first.path)
    const alias = join(root, 'alias.html')
    await link(source, alias)
    const request = { workspaceRoot, path: first.path, format: 'html' as const }
    for (const target of [source, alias]) {
      vi.mocked(dialog.showSaveDialog).mockResolvedValueOnce({ canceled: false, filePath: target })
      expect(await exportDesignPrototype(request)).toMatchObject({ ok: false, canceled: false })
    }
    await writeFile(`${filePath}.html`, 'previous')
    expect(await exportDesignPrototype(request)).toMatchObject({ ok: true })
    expect(await readFile(`${filePath}.html`, 'utf8')).toBe('<p>一</p>')
  })

  it('saves one ordered ZIP with distinct safe names and the original HTML', async () => {
    const result = await exportDesignPrototype({ ...batch, workspaceRoot })
    expect(result).toMatchObject({ ok: true, path: `${filePath}.zip`, format: 'html' })
    expect(dialog.showSaveDialog).toHaveBeenCalledTimes(1)
    expect(dialog.showSaveDialog).toHaveBeenCalledWith(expect.objectContaining({ defaultPath: join(root, 'Downloads', 'workspace.zip') }))
    const zip = await JSZip.loadAsync(await readFile(`${filePath}.zip`))
    expect(Object.keys(zip.files)).toEqual(['01-首页.html', '02-首页.html'])
    expect(await zip.file('01-首页.html')?.async('string')).toBe('<p>一</p>')
    expect(await zip.file('02-首页.html')?.async('string')).toBe('<p>二</p>')
  })

  const model = `.kun/design-models/${'a'.repeat(32)}.obj`
  const triangle = Buffer.from('v 0 0 0\nv 1 0 0\nv 0 1 0\nf 1 2 3\n')

  it('embeds the model and a hash-authorized offline viewer in single HTML and mixed ZIP', async () => {
    await mkdir(join(workspaceRoot, '.kun/design-models'), { recursive: true })
    await writeFile(join(workspaceRoot, model), triangle)
    const source = buildDesign3dBoardHtml({ version: 1, model }, 'Chair')
    await writeFile(join(workspaceRoot, first.path), source)
    const single = await exportDesignPrototype({ workspaceRoot, path: first.path, format: 'html', filename: first.title })
    expect(single.ok).toBe(true)
    const html = await readFile(`${filePath}.html`, 'utf8')
    expect(html).toContain(`id="model">${triangle.toString('base64')}</script>`)
    expect(html).not.toContain(model)
    expect(html).not.toContain(workspaceRoot)
    expect(html).not.toContain('kunGui')
    expect(html).not.toContain('Open in Kun Design')
    expect(html).not.toMatch(/<script\s+src=/i)
    const viewer = html.match(/<script>([\s\S]+?)<\/script>/)?.[1]
    expect(viewer).toContain('three.js authors')
    expect(html).toContain(`script-src 'sha256-${createHash('sha256').update(viewer!).digest('base64')}'`)
    expect((await exportDesignPrototype({ ...batch, workspaceRoot })).ok).toBe(true)
    const zip = await JSZip.loadAsync(await readFile(`${filePath}.zip`))
    expect(await zip.file('01-首页.html')?.async('string')).toBe(html)
    expect(await zip.file('02-首页.html')?.async('string')).toBe('<p>二</p>')
    expect(await readFile(join(workspaceRoot, first.path), 'utf8')).toBe(source)
  })

  it('exports a primitive scene as data, not executable board markup', async () => {
    const name = '</script><img src=x>'
    const source = buildDesign3dBoardHtml({ version: 1, objects: [
      { shape: 'box', size: [2, 1, 1], position: [0, 0, 0], color: '#765432', name }
    ] }, 'Shelf')
    await writeFile(join(workspaceRoot, first.path), source)
    expect((await exportDesignPrototype({ workspaceRoot, path: first.path, format: 'html', filename: name })).ok).toBe(true)
    const html = await readFile(`${filePath}.html`, 'utf8')
    expect(html).not.toContain(name)
    expect(JSON.parse(html.match(/id="scene">(.*?)<\/script>/)![1]).objects[0].name).toBe(name)
    expect(html).toContain('<title>&lt;/script&gt;&lt;img src=x&gt;</title>')
  })

  it('rejects missing or remote-only model reads and PDF placeholders without touching the destination', async () => {
    await writeFile(join(workspaceRoot, second.path), buildDesign3dBoardHtml({ version: 1, model }, 'Chair'))
    await writeFile(`${filePath}.zip`, 'previous')
    expect((await exportDesignPrototype({ ...batch, workspaceRoot })).ok).toBe(false)
    await mkdir(join(workspaceRoot, '.kun/design-models'), { recursive: true })
    await writeFile(join(workspaceRoot, model), triangle)
    expect((await exportDesignPrototype({ ...batch, workspaceRoot }, { allowLocalModels: false })).ok).toBe(false)
    expect(await exportDesignPrototype({ ...batch, workspaceRoot, format: 'pdf' })).toMatchObject({
      ok: false, code: '3d_pdf_unsupported', message: expect.stringContaining('HTML')
    })
    expect(await readFile(`${filePath}.zip`, 'utf8')).toBe('previous')
    expect(dialog.showSaveDialog).not.toHaveBeenCalled()
    expect(renderDesignBoardsPdf).not.toHaveBeenCalled()
  })

  it('renders the entire PDF once in selection order with actual pixel sizes', async () => {
    const pdf = Buffer.from('%PDF-test')
    vi.mocked(renderDesignBoardsPdf).mockResolvedValue(pdf)
    const result = await exportDesignPrototype({ ...batch, workspaceRoot, format: 'pdf' })
    expect(result).toMatchObject({ ok: true, path: `${filePath}.pdf`, format: 'pdf' })
    expect(dialog.showSaveDialog).toHaveBeenCalledTimes(1)
    expect(renderDesignBoardsPdf).toHaveBeenCalledTimes(1)
    expect(renderDesignBoardsPdf).toHaveBeenCalledWith([
      { title: first.title, width: 390, height: 844, html: '<p>一</p>' },
      { title: second.title, width: 1440, height: 900, html: '<p>二</p>' }
    ])
    expect(await readFile(`${filePath}.pdf`)).toEqual(pdf)
  })

  it('does not render or write after cancellation', async () => {
    vi.mocked(dialog.showSaveDialog).mockResolvedValue({ canceled: true, filePath })
    expect(await exportDesignPrototype({ ...batch, workspaceRoot, format: 'pdf' })).toEqual({ ok: false, canceled: true })
    expect(dialog.showSaveDialog).toHaveBeenCalledTimes(1)
    expect(renderDesignBoardsPdf).not.toHaveBeenCalled()
    expect(await readdir(root)).toEqual(['workspace'])
  })

  it.each(['../outside.html', 'secret.txt', 'missing.html'])('aborts before saving when the second path is %s', async (path) => {
    await writeFile(join(root, 'outside.html'), 'outside')
    await writeFile(join(workspaceRoot, 'secret.txt'), 'private')
    const boards = [first, { ...second, path }]
    expect(await exportDesignPrototype({ ...batch, workspaceRoot, boards })).toMatchObject({ ok: false, canceled: false })
    expect(dialog.showSaveDialog).not.toHaveBeenCalled()
  })

  it('limits cumulative input size before opening a save dialog', async () => {
    await truncate(join(workspaceRoot, second.path), 64 * 1024 * 1024)
    expect(await exportDesignPrototype({ ...batch, workspaceRoot })).toMatchObject({ ok: false, message: expect.stringContaining('64 MiB') })
    expect(dialog.showSaveDialog).not.toHaveBeenCalled()
  })

  it('preserves a previous export on renderer failure', async () => {
    await writeFile(`${filePath}.pdf`, 'previous')
    vi.mocked(renderDesignBoardsPdf).mockRejectedValue(new Error('timeout'))
    expect(await exportDesignPrototype({ ...batch, workspaceRoot, format: 'pdf' })).toEqual({ ok: false, canceled: false, message: 'timeout' })
    expect(await readFile(`${filePath}.pdf`, 'utf8')).toBe('previous')
  })

  it('cleans staged files if the destination cannot be replaced', async () => {
    await mkdir(`${filePath}.zip`)
    expect(await exportDesignPrototype({ ...batch, workspaceRoot })).toMatchObject({ ok: false, canceled: false })
    expect((await readdir(root)).sort()).toEqual(['result.zip', 'workspace'])
    expect(await readdir(`${filePath}.zip`)).toEqual([])
  })
})
