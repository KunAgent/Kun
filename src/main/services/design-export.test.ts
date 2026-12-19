import { mkdir, mkdtemp, readdir, readFile, rm, truncate, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { dialog } from 'electron'
import JSZip from 'jszip'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { DESIGN_EXPORT_MAX_BOARDS, DESIGN_EXPORT_MAX_DIMENSION } from '../../shared/design-export'
import { designExportPayloadSchema } from '../ipc/app-ipc-schemas/workspace'
import { renderDesignBoardsPdf } from './design-boards-pdf'
import { exportDesignPrototype } from './write-export-service'

vi.mock('electron', () => ({ BrowserWindow: class {}, dialog: { showSaveDialog: vi.fn() } }))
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
    vi.mocked(dialog.showSaveDialog).mockReset().mockResolvedValue({ canceled: false, filePath })
    vi.mocked(renderDesignBoardsPdf).mockReset()
  })
  afterEach(async () => { await rm(root, { recursive: true, force: true }) })

  it('keeps the original single HTML document without wrapping it in a ZIP', async () => {
    const result = await exportDesignPrototype({ workspaceRoot, path: first.path, format: 'html' })
    expect(result).toMatchObject({ ok: true, path: `${filePath}.html`, format: 'html' })
    expect(await readFile(`${filePath}.html`, 'utf8')).toBe('<p>一</p>')
  })

  it('saves one ordered ZIP with distinct safe names and the original HTML', async () => {
    const result = await exportDesignPrototype({ ...batch, workspaceRoot })
    expect(result).toMatchObject({ ok: true, path: `${filePath}.zip`, format: 'html' })
    expect(dialog.showSaveDialog).toHaveBeenCalledTimes(1)
    expect(dialog.showSaveDialog).toHaveBeenCalledWith(expect.objectContaining({ defaultPath: expect.stringMatching(/\.zip$/) }))
    const zip = await JSZip.loadAsync(await readFile(`${filePath}.zip`))
    expect(Object.keys(zip.files)).toEqual(['01-首页.html', '02-首页.html'])
    expect(await zip.file('01-首页.html')?.async('string')).toBe('<p>一</p>')
    expect(await zip.file('02-首页.html')?.async('string')).toBe('<p>二</p>')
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
