import { beforeEach, describe, expect, it, vi } from 'vitest'
import { lstat, mkdir, mkdtemp, readFile, realpath, readdir, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, dirname, join } from 'node:path'

vi.mock('electron', () => ({
  app: {
    getFileIcon: vi.fn()
  },
  ClipboardItem: class MockClipboardItem {
    readonly items: Record<string, unknown>
    readonly types: string[]

    constructor(items: Record<string, unknown>) {
      this.items = items
      this.types = Object.keys(items)
    }

    async getType(type: string) {
      return this.items[type]
    }
  },
  clipboard: {
    read: vi.fn(),
    write: vi.fn()
  },
  nativeImage: {
    createEmpty: vi.fn(() => ({ isEmpty: () => true })),
    createFromPath: vi.fn(),
    createFromBuffer: vi.fn(),
    createFromDataURL: vi.fn()
  },
  dialog: {
    showOpenDialog: vi.fn()
  },
  shell: {
    openPath: vi.fn(),
    showItemInFolder: vi.fn()
  }
}))

import { ClipboardItem, clipboard, dialog, nativeImage } from 'electron'
import { WorkspaceEncodingHints } from './workspace-encoding-hints'

import {
  createWorkspaceDirectory,
  createWorkspaceFile,
  deleteWorkspaceEntry,
  listWorkspaceDirectory,
  readClipboardImage,
  readWorkspaceImage,
  readWorkspaceFile,
  readWorkspacePdf,
  renameWorkspaceEntry,
  resolveWorkspaceFile,
  pickAndSaveWorkspaceImage,
  saveWorkspaceClipboardImage,
  saveWorkspaceImageBytes,
  writeClipboardImage,
  writeWorkspaceFile
} from './workspace-service'

describe('workspace-service boundary checks', () => {
  let rootDir = ''
  let workspaceRoot = ''
  let outsideFile = ''

  beforeEach(async () => {
    vi.mocked(clipboard.read).mockReset()
    vi.mocked(clipboard.write).mockReset()
    vi.mocked(clipboard.write).mockResolvedValue(undefined)
    vi.mocked(nativeImage.createEmpty).mockClear()
    vi.mocked(nativeImage.createFromPath).mockReset()
    vi.mocked(nativeImage.createFromBuffer).mockReset()
    vi.mocked(nativeImage.createFromDataURL).mockReset()
    vi.mocked(dialog.showOpenDialog).mockReset()
    rootDir = await mkdtemp(join(tmpdir(), 'ds-gui-workspace-'))
    workspaceRoot = join(rootDir, 'workspace')
    outsideFile = join(rootDir, 'outside.txt')
    await mkdir(workspaceRoot, { recursive: true })
    await writeFile(join(workspaceRoot, 'inside.txt'), 'inside', 'utf8')
    await writeFile(outsideFile, 'outside', 'utf8')
    await rm(join(tmpdir(), 'kun'), { recursive: true, force: true })
  })

  it('allows files inside the selected workspace', async () => {
    const result = await resolveWorkspaceFile({
      path: 'inside.txt',
      workspaceRoot
    })

    expect(result.ok).toBe(true)
    if (result.ok) {
      expect(result.path).toBe(await realpath(join(workspaceRoot, 'inside.txt')))
    }
  })

  it('does not resolve a presentation-looking directory as a file', async () => {
    await mkdir(join(workspaceRoot, 'not-a-deck.pptx'))

    const result = await resolveWorkspaceFile({
      path: 'not-a-deck.pptx',
      workspaceRoot
    })

    expect(result).toEqual({
      ok: false,
      message: 'Path must point to a regular workspace file.'
    })
  })

  it('returns a presentation symlink canonical target for main-process type policy checks', async () => {
    if (process.platform === 'win32') return
    const payloadPath = join(workspaceRoot, 'payload.exe')
    await writeFile(payloadPath, 'payload', 'utf8')
    await symlink('payload.exe', join(workspaceRoot, 'deck.pptx'))

    const result = await resolveWorkspaceFile({
      path: 'deck.pptx',
      workspaceRoot
    })

    expect(result).toEqual({ ok: true, path: await realpath(payloadPath) })
  })

  it('rejects relative paths that escape the selected workspace', async () => {
    const result = await readWorkspaceFile({
      path: '../outside.txt',
      workspaceRoot
    })

    expect(result.ok).toBe(false)
    if (!result.ok) {
      expect(result.message).toContain('within the selected workspace')
    }
  })

  it('rejects absolute paths outside the selected workspace', async () => {
    const result = await resolveWorkspaceFile({
      path: outsideFile,
      workspaceRoot
    })

    expect(result.ok).toBe(false)
    if (!result.ok) {
      expect(result.message).toContain('within the selected workspace')
    }
  })

  it('lists directories and files inside the selected workspace', async () => {
    await mkdir(join(workspaceRoot, 'notes'), { recursive: true })
    await writeFile(join(workspaceRoot, 'notes', 'draft.md'), '# draft', 'utf8')
    const result = await listWorkspaceDirectory({ workspaceRoot, path: workspaceRoot })

    expect(result.ok).toBe(true)
    if (result.ok) {
      expect(result.entries.map((entry) => entry.name)).toEqual(['notes', 'inside.txt'])
      expect(result.entries[0].type).toBe('directory')
      expect(result.entries[0].mtimeMs).toBeTypeOf('number')
      expect(result.entries[1]).toMatchObject({
        type: 'file',
        size: 6
      })
      expect(result.entries[1].mtimeMs).toBeTypeOf('number')
    }
  })

  it.each([
    ['utf-8', '中文', '中文稿', 'efbbbfe4b8ade69687', 'efbbbfe4b8ade69687e7a8bf'],
    ['utf-16le', '中文', '中文稿', 'fffe2d4e8765', 'fffe2d4e87653f7a'],
    ['utf-16be', '中文', '中文稿', 'feff4e2d6587', 'feff4e2d65877a3f'],
    ['utf-16le', 'test', 'test!', '7400650073007400', '74006500730074002100'],
    ['utf-16be', 'test', 'test!', '0074006500730074', '00740065007300740021'],
    ['gb18030', '中文', '中文😀', 'd6d0cec4', 'd6d0cec49439fc36'],
    ['windows-1252', 'café\n', 'café €\n', '636166e90a', '636166e920800a']
  ])('checks and saves %s with the original byte order and BOM (%s)', async (encoding, text, content, before, after) => {
    const path = join(workspaceRoot, 'encoded.md')
    await writeFile(path, Buffer.from(before, 'hex'))
    const read = await readWorkspaceFile({ workspaceRoot, path })
    expect(read).toMatchObject({ ok: true, encoding, content: text, truncated: false })
    if (!read.ok) return
    const request = { workspaceRoot, path, expectedContent: read.content, expectedEncoding: read.encoding, content }
    expect(await writeWorkspaceFile(request)).toMatchObject({ ok: true })
    expect((await readFile(path)).toString('hex')).toBe(after)
    expect(await readWorkspaceFile({ workspaceRoot, path })).toMatchObject({ ok: true, encoding, content })
    expect(await writeWorkspaceFile(request)).toMatchObject({ ok: false, code: 'modified_on_disk' })
    expect((await readFile(path)).toString('hex')).toBe(after)
  })

  it.each([
    ['utf-16le', '7400650073007400', 'Hi', '48006900'],
    ['utf-16le', '7400650073007400', '中文', '2d4e8765'],
    ['utf-16be', '0074006500730074', '中文', '4e2d6587'],
    ['windows-1252', '636166e90a', 'éé', 'e9e9'],
    ['gb18030', 'd6d0cec4', 'abc', '616263']
  ])('reopens an ambiguous %s revision after a restart (%s → %s)', async (encoding, before, content, after) => {
    const path = join(workspaceRoot, 'short.md')
    const cache = join(rootDir, 'profile', 'hints.json')
    const hints = new WorkspaceEncodingHints(cache)
    const file = { workspaceRoot, path }
    await writeFile(path, Buffer.from(before, 'hex'))
    const read = await readWorkspaceFile(file, hints)
    if (!read.ok) throw new Error(read.message)
    expect(read.encoding).toBe(encoding)
    expect(await writeWorkspaceFile({ ...file, expectedContent: read.content, expectedEncoding: read.encoding, content }, hints)).toMatchObject({ ok: true })
    expect((await readFile(path)).toString('hex')).toBe(after)
    const restarted = new WorkspaceEncodingHints(cache)
    expect(await readWorkspaceFile(file, restarted)).toMatchObject({ ok: true, encoding, content })
    expect(await readFile(cache, 'utf8')).not.toContain(path)
    expect(await writeWorkspaceFile({ ...file, expectedContent: content, content: '', convertToUtf8: true }, restarted)).toMatchObject({ ok: true })
    expect(await readWorkspaceFile(file, new WorkspaceEncodingHints(cache))).toMatchObject({ ok: true, encoding: 'utf-8', content: '' })
    await writeFile(path, '外部更新')
    expect(await readWorkspaceFile(file, restarted)).toMatchObject({ ok: true, encoding: 'utf-8', content: '外部更新' })
    await writeFile(path, Buffer.from([0, 0, 0, 0]))
    expect(await readWorkspaceFile(file, restarted)).toMatchObject({ ok: false, code: 'binary' })
  })

  it('reopens only a lossless complete revision and checks the baseline before converting it to UTF-8', async () => {
    const file = { workspaceRoot, path: join(workspaceRoot, 'legacy.md') }
    await writeFile(file.path, Buffer.from([0xe9, 0xe9]))
    expect(await readWorkspaceFile({ ...file, encoding: 'windows-1252', rememberEncoding: true })).toMatchObject({ ok: true, content: 'éé' })
    expect(await readWorkspaceFile({ ...file, encoding: 'utf-8', rememberEncoding: true })).toMatchObject({ ok: false })
    expect(await readWorkspaceFile(file)).toMatchObject({ ok: true, content: 'éé', encoding: 'windows-1252' })
    const convert = { ...file, convertToUtf8: true, content: 'éé 草稿' }
    expect(await writeWorkspaceFile(convert)).toMatchObject({ ok: false })
    expect(await writeWorkspaceFile({ ...convert, expectedContent: 'wrong' })).toMatchObject({ ok: false, code: 'modified_on_disk' })
    expect(await readFile(file.path)).toEqual(Buffer.from([0xe9, 0xe9]))
    expect(await writeWorkspaceFile({ ...convert, expectedContent: 'éé' })).toMatchObject({ ok: true })
    expect(await readFile(file.path, 'utf8')).toBe(convert.content)
    expect(await readWorkspaceFile(file)).toMatchObject({ ok: true, content: convert.content, encoding: 'utf-8' })
  })

  it('keeps the original bytes for unencodable edits and lossy previews', async () => {
    const path = join(workspaceRoot, 'lossy.md')
    for (const bytes of [Buffer.from('636166e90a', 'hex'), Buffer.from('fffe4100ab', 'hex')]) {
      await writeFile(path, bytes)
      const read = await readWorkspaceFile({ workspaceRoot, path })
      if (!read.ok) throw new Error(read.message)
      const result = await writeWorkspaceFile({ workspaceRoot, path, expectedContent: read.content, content: '中文' })
      expect(result).toMatchObject({ ok: false, code: 'encoding_error' })
      expect(await readFile(path)).toEqual(bytes)
    }
  })

  it('detects a checked legacy baseline without a hint and preserves the encoding across ASCII edits', async () => {
    const path = join(workspaceRoot, 'legacy.md')
    await writeFile(path, Buffer.from('d6d0cec4', 'hex'))
    expect(await writeWorkspaceFile({ workspaceRoot, path, expectedContent: '中文', content: 'abc' })).toMatchObject({ ok: true })
    expect(await writeWorkspaceFile({ workspaceRoot, path, expectedContent: 'abc', expectedEncoding: 'gb18030', content: '中文' })).toMatchObject({ ok: true })
    expect((await readFile(path)).toString('hex')).toBe('d6d0cec4')
  })

  it('protects a Markdown baseline against external changes, concurrent writers and deletion', async () => {
    const path = join(workspaceRoot, 'chapter.md')
    const save = (content: string) => writeWorkspaceFile({ path, workspaceRoot, expectedContent: 'first', content })
    await writeFile(path, 'other')
    expect(await save('local')).toMatchObject({ ok: false, code: 'modified_on_disk' })
    expect(await readFile(path, 'utf8')).toBe('other')
    await writeFile(path, '\ufefffirst')
    const results = await Promise.all([save('second'), save('third')])
    expect(results.filter((r) => r.ok)).toHaveLength(1)
    expect(await readFile(path, 'utf8')).toMatch(/^\ufeff(second|third)$/)
    await rm(path)
    expect(await save('local')).toMatchObject({ ok: false, code: 'modified_on_disk' })
    await expect(lstat(path)).rejects.toMatchObject({ code: 'ENOENT' })
  })

  it('creates and saves files within the selected workspace', async () => {
    const createResult = await createWorkspaceFile({
      path: 'notes/new.md',
      workspaceRoot,
      content: '# first draft'
    })

    expect(createResult.ok).toBe(true)
    if (!createResult.ok) return

    const saveResult = await writeWorkspaceFile({
      path: createResult.path,
      workspaceRoot,
      content: '# revised draft'
    })
    expect(saveResult.ok).toBe(true)

    const readResult = await readWorkspaceFile({
      path: createResult.path,
      workspaceRoot
    })
    expect(readResult.ok).toBe(true)
    if (readResult.ok) {
      expect(readResult.content).toBe('# revised draft')
    }
  })

  it('marks oversized files as truncated when loading preview content', async () => {
    const largePath = join(workspaceRoot, 'large.md')
    await writeFile(largePath, 'a'.repeat(1_500_001), 'utf8')

    const result = await readWorkspaceFile({
      path: largePath,
      workspaceRoot
    })

    expect(result.ok).toBe(true)
    if (!result.ok) return

    expect(result.truncated).toBe(true)
    expect(result.size).toBe(1_500_001)
    expect(result.content.length).toBeLessThan(result.size)
  })

  it('creates directories inside the selected workspace', async () => {
    const result = await createWorkspaceDirectory({
      path: 'notes',
      workspaceRoot
    })

    expect(result.ok).toBe(true)
    if (!result.ok) return

    const listResult = await listWorkspaceDirectory({ workspaceRoot })
    expect(listResult.ok).toBe(true)
    if (listResult.ok) {
      expect(listResult.entries.some((entry) => entry.name === 'notes' && entry.type === 'directory')).toBe(true)
    }
  })

  it('saves pasted clipboard images into the workspace img directory and returns a markdown path', async () => {
    const currentFilePath = join(workspaceRoot, 'notes', 'draft.md')
    await mkdir(join(workspaceRoot, 'notes'), { recursive: true })
    await writeFile(currentFilePath, '# draft', 'utf8')

    vi.mocked(clipboard.read).mockResolvedValue([
      new ClipboardItem({
        'image/png': new Blob([Buffer.from('fake-png-bytes')], { type: 'image/png' })
      })
    ])
    vi.mocked(nativeImage.createFromBuffer).mockReturnValue({
      isEmpty: () => false,
      toPNG: () => Buffer.from('fake-png-bytes')
    } as Electron.NativeImage)

    const result = await saveWorkspaceClipboardImage({
      workspaceRoot,
      currentFilePath
    })

    expect(result.ok).toBe(true)
    if (!result.ok) return

    expect(await realpath(dirname(result.path))).toBe(await realpath(join(workspaceRoot, 'img')))
    expect(result.markdownPath.startsWith('../img/pasted-image-')).toBe(true)
    await expect(readFile(result.path)).resolves.toEqual(Buffer.from('fake-png-bytes'))
  })

  it('reads clipboard images as PNG base64 and saves a temp file', async () => {
    vi.mocked(clipboard.read).mockResolvedValue([
      new ClipboardItem({
        'image/png': new Blob([Buffer.from('clipboard-png-bytes')], { type: 'image/png' })
      })
    ])
    vi.mocked(nativeImage.createFromBuffer).mockReturnValue({
      isEmpty: () => false,
      toPNG: () => Buffer.from('clipboard-png-bytes'),
      getSize: () => ({ width: 12, height: 8 })
    } as Electron.NativeImage)

    const result = await readClipboardImage()

    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.name).toMatch(/^pasted-image-.+\.png$/)
    expect(dirname(result.localFilePath)).toBe(join(tmpdir(), 'kun'))
    expect(basename(result.localFilePath)).toMatch(/^\d+\.png$/)
    expect(result.mimeType).toBe('image/png')
    expect(result.dataBase64).toBe(Buffer.from('clipboard-png-bytes').toString('base64'))
    expect(result.byteSize).toBe(Buffer.byteLength('clipboard-png-bytes'))
    expect(result.width).toBe(12)
    expect(result.height).toBe(8)
    await expect(readFile(result.localFilePath)).resolves.toEqual(Buffer.from('clipboard-png-bytes'))
  })

  it('writes a workspace image path onto the system clipboard', async () => {
    const imagePath = join(workspaceRoot, 'photo.png')
    await writeFile(imagePath, Buffer.from('workspace-png-bytes'))
    const image = {
      isEmpty: () => false,
      toPNG: () => Buffer.from('workspace-png-bytes')
    } as Electron.NativeImage
    vi.mocked(nativeImage.createFromPath).mockReturnValue(image)

    const result = await writeClipboardImage({
      path: imagePath,
      workspaceRoot
    })

    expect(result).toEqual({ ok: true })
    expect(nativeImage.createFromPath).toHaveBeenCalledWith(await realpath(imagePath))
    expect(clipboard.write).toHaveBeenCalledOnce()
    const [written] = vi.mocked(clipboard.write).mock.calls[0] ?? []
    expect(written?.[0]?.types).toEqual(['image/png'])
    const blob = await written?.[0]?.getType('image/png')
    expect(Buffer.from(await blob!.arrayBuffer())).toEqual(Buffer.from('workspace-png-bytes'))
  })

  it('writes clipboard images from base64 bytes', async () => {
    const image = {
      isEmpty: () => false,
      toPNG: () => Buffer.from('png-bytes')
    } as Electron.NativeImage
    vi.mocked(nativeImage.createFromBuffer).mockReturnValue(image)

    const result = await writeClipboardImage({
      dataBase64: Buffer.from('png-bytes').toString('base64'),
      mimeType: 'image/png'
    })

    expect(result).toEqual({ ok: true })
    expect(nativeImage.createFromBuffer).toHaveBeenCalledWith(Buffer.from('png-bytes'))
    expect(clipboard.write).toHaveBeenCalledOnce()
    const [written] = vi.mocked(clipboard.write).mock.calls[0] ?? []
    expect(written?.[0]?.types).toEqual(['image/png'])
    const blob = await written?.[0]?.getType('image/png')
    expect(Buffer.from(await blob!.arrayBuffer())).toEqual(Buffer.from('png-bytes'))
  })

  it('rejects empty bitmap encodings', async () => {
    vi.mocked(nativeImage.createFromBuffer).mockReturnValue({ isEmpty: () => true } as Electron.NativeImage)
    vi.mocked(nativeImage.createFromDataURL).mockReturnValue({ isEmpty: () => true } as Electron.NativeImage)

    const result = await writeClipboardImage({
      dataBase64: Buffer.from('not-an-image').toString('base64')
    })

    expect(result).toEqual({
      ok: false,
      message: 'This image could not be copied as a bitmap.'
    })
    expect(clipboard.write).not.toHaveBeenCalled()
  })

  it('does not copy images outside the selected workspace', async () => {
    const outsideImage = join(rootDir, 'secret.png')
    await writeFile(outsideImage, Buffer.from('outside-png'))

    const result = await writeClipboardImage({
      path: outsideImage,
      workspaceRoot
    })

    expect(result).toEqual({
      ok: false,
      message: 'Path must stay within the selected workspace.'
    })
    expect(clipboard.write).not.toHaveBeenCalled()
  })

  it('saves SDD pasted clipboard images into .kunsdd/img with draft-relative markdown', async () => {
    const currentFilePath = join(workspaceRoot, '.kunsdd', 'draft', 'draft-1', 'requirement.md')
    await mkdir(join(workspaceRoot, '.kunsdd', 'draft', 'draft-1'), { recursive: true })
    await writeFile(currentFilePath, '# requirement', 'utf8')

    vi.mocked(clipboard.read).mockResolvedValue([
      new ClipboardItem({
        'image/png': new Blob([Buffer.from('sdd-png-bytes')], { type: 'image/png' })
      })
    ])
    vi.mocked(nativeImage.createFromBuffer).mockReturnValue({
      isEmpty: () => false,
      toPNG: () => Buffer.from('sdd-png-bytes')
    } as Electron.NativeImage)

    const result = await saveWorkspaceClipboardImage({
      workspaceRoot,
      currentFilePath,
      imageDirectory: '.kunsdd/img'
    })

    expect(result.ok).toBe(true)
    if (!result.ok) return

    expect(await realpath(dirname(result.path))).toBe(await realpath(join(workspaceRoot, '.kunsdd', 'img')))
    expect(result.markdownPath.startsWith('../../img/pasted-image-')).toBe(true)
    await expect(readFile(result.path)).resolves.toEqual(Buffer.from('sdd-png-bytes'))
  })

  it('reads supported workspace images as data URLs', async () => {
    const imagePath = join(workspaceRoot, 'img', 'sample.png')
    await mkdir(join(workspaceRoot, 'img'), { recursive: true })
    await writeFile(imagePath, Buffer.from([0x89, 0x50, 0x4e, 0x47]))

    const result = await readWorkspaceImage({
      path: 'img/sample.png',
      workspaceRoot
    })

    expect(result.ok).toBe(true)
    if (!result.ok) return

    expect(result.path).toBe(await realpath(imagePath))
    expect(result.mimeType).toBe('image/png')
    expect(result.dataUrl).toBe('data:image/png;base64,iVBORw==')
  })

  it('rejects missing workspaceRoot, outside paths, and UNC network paths when reading workspace images', async () => {
    const outsideImage = join(rootDir, 'outside.png')
    await writeFile(outsideImage, Buffer.from([0x89, 0x50, 0x4e, 0x47]))

    for (const root of [undefined, '', '   ']) {
      await expect(readWorkspaceImage({ path: outsideImage, workspaceRoot: root })).resolves.toMatchObject({
        ok: false,
        message: expect.stringMatching(/Workspace root is required/i)
      })
    }

    await expect(readWorkspaceImage({ path: outsideImage, workspaceRoot })).resolves.toMatchObject({
      ok: false,
      message: expect.stringMatching(/within the selected workspace/i)
    })

    for (const unc of ['\\\\evil\\share\\secret.png', '//evil/share/secret.png', '"\\\\evil\\share\\secret.png"']) {
      await expect(readWorkspaceImage({ path: unc, workspaceRoot })).resolves.toMatchObject({
        ok: false,
        message: expect.stringMatching(/UNC network paths/i)
      })
    }

    await expect(readWorkspaceImage({
      path: 'sample.png',
      workspaceRoot: '\\\\evil\\share'
    })).resolves.toMatchObject({
      ok: false,
      message: expect.stringMatching(/UNC network paths/i)
    })
  })

  it('saves renderer image bytes under an exact safe workspace filename', async () => {
    const bytes = Buffer.from('whiteboard-png')
    const result = await saveWorkspaceImageBytes({
      workspaceRoot,
      fileName: 'architecture-a1b2c3.png',
      mimeType: 'image/png',
      dataBase64: bytes.toString('base64')
    })

    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.workspaceRelativePath).toBe('.kun/images/architecture-a1b2c3.png')
    await expect(readFile(result.path)).resolves.toEqual(bytes)
  })

  it('rejects unsafe exact filenames for renderer image bytes', async () => {
    const result = await saveWorkspaceImageBytes({
      workspaceRoot,
      fileName: '../escaped.png',
      dataBase64: Buffer.from('not-written').toString('base64')
    })

    expect(result).toEqual({
      ok: false,
      message: 'Image fileName must be a safe PNG or SVG basename.'
    })
    await expect(readFile(join(rootDir, 'escaped.png'))).rejects.toThrow()
  })

  it('saves exact SVG image bytes and rejects mismatched MIME metadata', async () => {
    const svg = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><rect width="10" height="10"/></svg>')
    const result = await saveWorkspaceImageBytes({
      workspaceRoot,
      fileName: 'architecture.svg',
      mimeType: 'image/svg+xml',
      dataBase64: svg.toString('base64')
    })

    expect(result.ok).toBe(true)
    if (result.ok) await expect(readFile(result.path)).resolves.toEqual(svg)
    await expect(saveWorkspaceImageBytes({
      workspaceRoot,
      fileName: 'architecture.svg',
      mimeType: 'image/png',
      dataBase64: svg.toString('base64')
    })).resolves.toEqual({
      ok: false,
      message: 'Image mimeType must match the .svg file extension.'
    })
  })

  it('picks workspace images with both html-relative and workspace-relative paths', async () => {
    const sourceImage = join(rootDir, 'source.png')
    const currentFilePath = join(workspaceRoot, '.kun-design', 'screen-a', 'v1.html')
    await mkdir(dirname(currentFilePath), { recursive: true })
    await writeFile(currentFilePath, '<!doctype html>', 'utf8')
    await writeFile(
      sourceImage,
      Buffer.from([
        0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
        0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
        0x00, 0x00, 0x02, 0x80, 0x00, 0x00, 0x01, 0xe0
      ])
    )
    vi.mocked(dialog.showOpenDialog).mockResolvedValue({
      canceled: false,
      filePaths: [sourceImage]
    })

    const result = await pickAndSaveWorkspaceImage({
      workspaceRoot,
      currentFilePath,
      imageDirectory: 'img'
    })

    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.workspaceRelativePath).toMatch(/^img\/image-.+\.png$/)
    expect(result.relativePath).toMatch(/^..\/..\/img\/image-.+\.png$/)
    expect(result.width).toBe(640)
    expect(result.height).toBe(480)
  })

  it('picks workspace images without a current file path for canvas use', async () => {
    const sourceImage = join(rootDir, 'source.gif')
    await writeFile(
      sourceImage,
      Buffer.from([
        0x47, 0x49, 0x46, 0x38, 0x39, 0x61,
        0x40, 0x01, 0xf0, 0x00
      ])
    )
    vi.mocked(dialog.showOpenDialog).mockResolvedValue({
      canceled: false,
      filePaths: [sourceImage]
    })

    const result = await pickAndSaveWorkspaceImage({
      workspaceRoot,
      imageDirectory: 'img'
    })

    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.workspaceRelativePath).toMatch(/^img\/image-.+\.gif$/)
    expect(result.relativePath).toBe(result.workspaceRelativePath)
    expect(result.width).toBe(320)
    expect(result.height).toBe(240)
  })

  it('reads supported workspace PDFs as base64 metadata without exposing raw paths', async () => {
    const pdfPath = join(workspaceRoot, 'papers', 'study.pdf')
    const pdfBytes = Buffer.from('%PDF-1.4\n%%EOF')
    await mkdir(join(workspaceRoot, 'papers'), { recursive: true })
    await writeFile(pdfPath, pdfBytes)

    const result = await readWorkspacePdf({
      path: 'papers/study.pdf',
      workspaceRoot
    })

    expect(result.ok).toBe(true)
    if (!result.ok) return

    expect(result.path).toBe(await realpath(pdfPath))
    expect(result.mimeType).toBe('application/pdf')
    expect(result.dataBase64).toBe(pdfBytes.toString('base64'))
    expect(result.size).toBe(pdfBytes.length)
    expect(result.mtimeMs).toBeGreaterThan(0)
  })

  it('refuses a PDF above the thumbnail budget but still allows an explicit open', async () => {
    const path = join(workspaceRoot, 'thumb.pdf')
    await writeFile(path, '%PDF-1.4\n%%EOF')
    const preview = await readWorkspacePdf({ path, workspaceRoot, maxBytes: 4 })
    expect(preview).toMatchObject({ ok: false, message: expect.stringContaining('too large') })
    expect(preview).not.toHaveProperty('dataBase64')
    expect((await readWorkspacePdf({ path, workspaceRoot })).ok).toBe(true)
  })

  it('rejects non-PDF files from the PDF reader', async () => {
    const result = await readWorkspacePdf({
      path: 'inside.txt',
      workspaceRoot
    })

    expect(result.ok).toBe(false)
    if (!result.ok) {
      expect(result.message).toContain('not a PDF')
    }
  })

  it('renames files within the selected workspace', async () => {
    const result = await renameWorkspaceEntry({
      path: 'inside.txt',
      workspaceRoot,
      newName: 'renamed.txt'
    })

    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(await readFile(join(workspaceRoot, 'renamed.txt'), 'utf8')).toBe('inside')
  })

  it('rejects rename names that escape the selected workspace', async () => {
    const result = await renameWorkspaceEntry({
      path: 'inside.txt',
      workspaceRoot,
      newName: '../outside.txt'
    })

    expect(result.ok).toBe(false)
    if (!result.ok) {
      expect(result.message).toContain('path separators')
    }
  })

  it('rejects rename conflicts', async () => {
    await writeFile(join(workspaceRoot, 'existing.txt'), 'existing', 'utf8')
    const result = await renameWorkspaceEntry({
      path: 'inside.txt',
      workspaceRoot,
      newName: 'existing.txt'
    })

    expect(result.ok).toBe(false)
    if (!result.ok) {
      expect(result.message).toContain('already exists')
    }
  })

  it('deletes files within the selected workspace', async () => {
    const result = await deleteWorkspaceEntry({
      path: 'inside.txt',
      workspaceRoot
    })

    expect(result.ok).toBe(true)
    const readResult = await readWorkspaceFile({ path: 'inside.txt', workspaceRoot })
    expect(readResult.ok).toBe(false)
  })

  it('deletes directories within the selected workspace', async () => {
    await mkdir(join(workspaceRoot, 'notes', 'nested'), { recursive: true })
    await writeFile(join(workspaceRoot, 'notes', 'nested', 'draft.md'), '# draft', 'utf8')

    const result = await deleteWorkspaceEntry({
      path: 'notes',
      workspaceRoot
    })

    expect(result.ok).toBe(true)
    await expect(readdir(join(workspaceRoot, 'notes'))).rejects.toThrow()
  })

  it('rejects deleting the workspace root', async () => {
    const result = await deleteWorkspaceEntry({
      path: workspaceRoot,
      workspaceRoot
    })

    expect(result.ok).toBe(false)
    if (!result.ok) {
      expect(result.message).toContain('workspace root')
    }
  })

  it('rejects delete paths that escape the selected workspace', async () => {
    const result = await deleteWorkspaceEntry({
      path: '../outside.txt',
      workspaceRoot
    })

    expect(result.ok).toBe(false)
    if (!result.ok) {
      expect(result.message).toContain('within the selected workspace')
    }
  })

  it('rejects write/create/rename/delete through a parent symlink outside the workspace', async () => {
    if (process.platform === 'win32') return
    const outsideDir = join(rootDir, 'outside-dir')
    await mkdir(outsideDir)
    await writeFile(join(outsideDir, 'victim.txt'), 'outside', 'utf8')
    await symlink(outsideDir, join(workspaceRoot, 'linked-outside'), 'dir')

    const createResult = await createWorkspaceFile({
      path: 'linked-outside/new.txt', workspaceRoot, content: 'escaped'
    })
    const writeResult = await writeWorkspaceFile({
      path: 'linked-outside/victim.txt', workspaceRoot, content: 'overwritten'
    })
    const renameResult = await renameWorkspaceEntry({
      path: 'linked-outside/victim.txt', workspaceRoot, newName: 'renamed.txt'
    })
    const deleteResult = await deleteWorkspaceEntry({
      path: 'linked-outside/victim.txt', workspaceRoot
    })

    expect(createResult.ok).toBe(false)
    expect(writeResult.ok).toBe(false)
    expect(renameResult.ok).toBe(false)
    expect(deleteResult.ok).toBe(false)
    expect(await readFile(join(outsideDir, 'victim.txt'), 'utf8')).toBe('outside')
    await expect(readFile(join(outsideDir, 'new.txt'), 'utf8')).rejects.toThrow()
  })

  it('unlinks symlinks without deleting their target directories or files', async () => {
    if (process.platform === 'win32') return
    const outsideDir = join(rootDir, 'outside-target-dir')
    await mkdir(outsideDir)
    await writeFile(join(outsideDir, 'keep.txt'), 'keep-outside', 'utf8')
    const outsideLink = join(workspaceRoot, 'link-outside-dir')
    await symlink(outsideDir, outsideLink, 'dir')

    const insideDir = join(workspaceRoot, 'real-inside-dir')
    await mkdir(insideDir)
    await writeFile(join(insideDir, 'keep.txt'), 'keep-inside', 'utf8')
    const insideLink = join(workspaceRoot, 'link-inside-dir')
    await symlink(insideDir, insideLink, 'dir')

    const danglingLink = join(workspaceRoot, 'dangling-link')
    await symlink(join(rootDir, 'missing-target.txt'), danglingLink)

    expect(await deleteWorkspaceEntry({ path: 'link-outside-dir', workspaceRoot })).toMatchObject({ ok: true })
    await expect(lstat(outsideLink)).rejects.toThrow()
    expect(await readFile(join(outsideDir, 'keep.txt'), 'utf8')).toBe('keep-outside')

    expect(await deleteWorkspaceEntry({ path: 'link-inside-dir', workspaceRoot })).toMatchObject({ ok: true })
    await expect(lstat(insideLink)).rejects.toThrow()
    expect(await readFile(join(insideDir, 'keep.txt'), 'utf8')).toBe('keep-inside')

    expect(await deleteWorkspaceEntry({ path: 'dangling-link', workspaceRoot })).toMatchObject({ ok: true })
    await expect(lstat(danglingLink)).rejects.toThrow()
  })

  it('rejects writing or creating through dangling symlinks pointing outside the workspace', async () => {
    if (process.platform === 'win32') return
    const outsideMissingFile = join(rootDir, 'created-via-dangling.txt')
    await symlink(outsideMissingFile, join(workspaceRoot, 'dangling-file.txt'))

    const outsideMissingDir = join(rootDir, 'created-via-dangling-dir')
    await symlink(outsideMissingDir, join(workspaceRoot, 'dangling-dir'), 'dir')

    const writeLeaf = await writeWorkspaceFile({
      path: 'dangling-file.txt', workspaceRoot, content: 'escaped'
    })
    const createLeaf = await createWorkspaceFile({
      path: 'dangling-file.txt', workspaceRoot, content: 'escaped'
    })
    const createUnderDir = await createWorkspaceFile({
      path: 'dangling-dir/sub/escape.txt', workspaceRoot, content: 'escaped'
    })

    expect(writeLeaf).toMatchObject({ ok: false, message: expect.stringContaining('within the selected workspace') })
    expect(createLeaf).toMatchObject({ ok: false, message: expect.stringContaining('within the selected workspace') })
    expect(createUnderDir).toMatchObject({ ok: false, message: expect.stringContaining('within the selected workspace') })
    await expect(lstat(outsideMissingFile)).rejects.toThrow()
    await expect(lstat(outsideMissingDir)).rejects.toThrow()
  })
})
