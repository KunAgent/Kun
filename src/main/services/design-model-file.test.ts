import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { existsSync, renameSync, statSync, writeFileSync } from 'node:fs'
import {
  link, mkdir, mkdtemp, readFile, readdir, rename, rm, stat, symlink, truncate, writeFile
} from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'
import { buildDesign3dBoardHtml, readDesign3dBoard } from '../../shared/design-3d'
import {
  exportDesignModel, finishDesignModelImport, pickDesignModel, readDesignModel, stageDesignModelVersion
} from './design-model-file'

const { showOpenDialog, showSaveDialog } = vi.hoisted(() => ({ showOpenDialog: vi.fn(), showSaveDialog: vi.fn() }))
vi.mock('electron', () => ({ dialog: { showOpenDialog, showSaveDialog } }))

const obj = Buffer.from('# triangle\no A\nv 0 0 0\nv 1 0 0\nv 0 1 0\nf 1 2 3\n')
const gltf = Buffer.from(JSON.stringify({
  asset: { version: '2.0' },
  buffers: [{ byteLength: 3, uri: 'data:application/octet-stream;base64,AAAA' }]
}))
const asciiStl = Buffer.from('solid A\n facet normal 0 0 1\n outer loop\n vertex 0 0 0\n vertex 1 0 0\n vertex 0 1 0\n endloop\n endfacet\nendsolid A')
const binaryStl = Buffer.alloc(134)
binaryStl.write('solid')
binaryStl.writeUInt32LE(1, 80)

function glb(uri?: string, totalLength?: number): Buffer<ArrayBuffer> {
  const length = 128
  const byteLength = totalLength === undefined ? 4 : totalLength - 28 - length
  const text = JSON.stringify({ asset: { version: '2.0' }, buffers: [{ byteLength, uri }] })
  const bytes = Buffer.alloc(28 + length + byteLength)
  bytes.write('glTF')
  bytes.writeUInt32LE(2, 4)
  bytes.writeUInt32LE(bytes.length, 8)
  bytes.writeUInt32LE(length, 12)
  bytes.write('JSON', 16)
  bytes.write(text.padEnd(length), 20)
  bytes.writeUInt32LE(byteLength, 20 + length)
  bytes.write('BIN', 24 + length)
  return bytes
}

const relative = `.kun/design-models/${'a'.repeat(32)}.obj`
let temp: string
let workspaceRoot: string
let directory: string

beforeEach(async () => {
  showOpenDialog.mockReset()
  showSaveDialog.mockReset()
  temp = await mkdtemp(join(tmpdir(), 'kun-model-'))
  workspaceRoot = join(temp, 'project')
  directory = join(workspaceRoot, '.kun', 'design-models')
  await mkdir(workspaceRoot)
})

afterEach(async () => {
  await rm(temp, { recursive: true, force: true })
})

async function select(source: string) {
  showOpenDialog.mockResolvedValueOnce({ canceled: false, filePaths: [source] })
  const result = await pickDesignModel({ workspaceRoot })
  if ('sculta' in result) throw new Error('Expected an imported mesh')
  return result
}

describe('design model version staging', () => {
  const dir = '.kun-design/drawing/board'
  const relativePath = `${dir}/v1.html`
  const source = buildDesign3dBoardHtml({ version: 1, background: '#112233', model: relative }, 'Original')
  const meta = { kind: 'html', relativePath, versions: [{ relativePath }] }
  const stage = (bytes = new Uint8Array(glb()).buffer, current = () => true) => stageDesignModelVersion({
    workspaceRoot, relativePath, title: '<Chair>', bytes, nextVersion: 2
  }, current, 42)
  beforeEach(async () => {
    await mkdir(directory, { recursive: true })
    await mkdir(join(workspaceRoot, dir), { recursive: true })
    await writeFile(join(workspaceRoot, relative), obj)
    await writeFile(join(workspaceRoot, relativePath), source)
    await writeFile(join(workspaceRoot, dir, 'meta.json'), JSON.stringify(meta))
  })

  it('rejects pending copies and a model replaced during the save dialog', async () => {
    const sculta = 'plate=box(80,48,8)'
    const file = join(workspaceRoot, relativePath)
    const html = buildDesign3dBoardHtml({ version: 1, sculta }, 'Plate')
    await writeFile(file, html)
    const metadata = join(workspaceRoot, dir, 'meta.json')
    await writeFile(metadata, JSON.stringify({ ...meta, previewStatus: 'pending' }))
    const save = () => exportDesignModel({ source: sculta, format: 'sculta', filename: 'Plate',
      revision: { workspaceRoot, relativePath } }, {} as never, () => true)
    const changed = { ok: false, message: expect.stringContaining('Model changed') }
    expect(await save()).toMatchObject(changed)
    expect(showSaveDialog).not.toHaveBeenCalled()
    await writeFile(metadata, JSON.stringify({ ...meta, previewStatus: 'ready' }))
    const filePath = join(temp, 'Plate.sculta')
    showSaveDialog.mockImplementationOnce(async () => {
      await writeFile(file, html.replace('80,48', '96,48'))
      return { canceled: false, filePath }
    })
    expect(await save()).toMatchObject(changed)
    expect(showSaveDialog).toHaveBeenCalledOnce()
    expect(existsSync(filePath)).toBe(false)
  })

  it('preserves original files and occupied snapshots, writes only a fresh GLB and inert HTML', async () => {
    await writeFile(join(workspaceRoot, dir, 'v2.html'), 'other revision')
    const result = await stage()
    if (!result.ok) throw new Error(result.message)
    expect(result.version).toBe(3)
    const html = await readFile(join(workspaceRoot, dir, 'v3.html'), 'utf8')
    const scene = readDesign3dBoard(html)!
    expect(scene.background).toBe('#112233')
    expect(scene.model).toMatch(/^\.kun\/design-models\/[0-9a-f]{32}\.glb$/)
    expect(html).toContain('&lt;Chair&gt;')
    expect(await readFile(join(workspaceRoot, scene.model!))).toEqual(glb())
    expect(await finishDesignModelImport({ importToken: result.importToken, committed: true }, 42)).toBe(true)
    expect(await finishDesignModelImport({ importToken: result.importToken, committed: false }, 42)).toBe(false)
    expect(await readFile(join(workspaceRoot, relativePath), 'utf8')).toBe(source)
    expect(await readFile(join(workspaceRoot, dir, 'v2.html'), 'utf8')).toBe('other revision')
    expect(await readFile(join(workspaceRoot, relative))).toEqual(obj)
  })

  it('branches a Sculta source without a mesh copy and rolls back only its own HTML', async () => {
    const sculta = 'plate=box(8,4,1)'
    const payload = { workspaceRoot, relativePath, title: 'Plate', sculta, nextVersion: 2 }
    expect((await stageDesignModelVersion(payload, () => true, 42)).ok).toBe(false)
    const original = buildDesign3dBoardHtml({ version: 1, sculta: 'plate=box(6,4,1)', background: '#111111' }, 'A')
    await writeFile(join(workspaceRoot, relativePath), original)
    await rm(directory, { recursive: true })
    const result = await stageDesignModelVersion(payload, () => true, 42)
    if (!result.ok) throw new Error(result.message)
    const path = join(workspaceRoot, dir, 'v2.html')
    expect(readDesign3dBoard(await readFile(path, 'utf8'))).toEqual({ version: 1, sculta, background: '#111111' })
    const rollback = { importToken: result.importToken, committed: false }
    expect(await finishDesignModelImport(rollback, 7)).toBe(false)
    expect(await finishDesignModelImport(rollback, 42)).toBe(true)
    expect(existsSync(path)).toBe(false)
    expect(existsSync(directory)).toBe(false)
    expect(await readFile(join(workspaceRoot, relativePath), 'utf8')).toBe(original)
  })

  it('rolls back only the owner’s unpublished pair', async () => {
    const result = await stage()
    if (!result.ok) throw new Error(result.message)
    const rollback = { importToken: result.importToken, committed: false }
    expect(await finishDesignModelImport(rollback, 1)).toBe(false)
    expect(await finishDesignModelImport(rollback, 42)).toBe(true)
    expect(await readdir(directory)).toEqual([basename(relative)])
    expect(await readdir(join(workspaceRoot, dir))).toEqual(['meta.json', 'v1.html'])
  })

  it.each(['published', 'replaced'])('does not delete a %s board on rollback', async mode => {
    const result = await stage()
    if (!result.ok) throw new Error(result.message)
    const path = `${dir}/v2.html`
    if (mode === 'published') {
      await writeFile(join(workspaceRoot, dir, 'meta.json'), JSON.stringify({ ...meta, versions: [{ relativePath: path }] }))
    } else await writeFile(join(workspaceRoot, path), 'replacement')
    expect(await finishDesignModelImport({ importToken: result.importToken, committed: false }, 42)).toBe(false)
    expect(existsSync(join(workspaceRoot, path))).toBe(true)
    expect(await readdir(directory)).toHaveLength(2)
  })

  it('rejects external GLBs, stale windows, non-model sources and linked board files', async () => {
    expect(await stage(new Uint8Array(glb('https://example.org/file')).buffer)).toMatchObject({ ok: false })
    expect(await stage(undefined, () => false)).toMatchObject({ ok: false })
    const file = join(workspaceRoot, relativePath)
    await writeFile(file, '<html>not a model</html>')
    expect(await stage()).toMatchObject({ ok: false })
    await writeFile(file, source)
    await link(file, join(temp, 'linked'))
    expect(await stage()).toMatchObject({ ok: false })
    expect(await readdir(directory)).toEqual([basename(relative)])
  })
})

describe('design model export', () => {
  const parent = {} as Electron.BrowserWindow
  const request = { filename: '座椅.GLB', bytes: new Uint8Array(glb()).buffer }
  function save(filePath: string, current = () => true) {
    showSaveDialog.mockResolvedValueOnce({ canceled: false, filePath })
    return exportDesignModel(request, parent, current)
  }

  it('writes exact GLB bytes to the native choice, adding only a missing extension', async () => {
    for (const name of ['other', 'other2.GLB']) {
      const path = join(temp, name === 'other' ? 'other.glb' : name)
      expect(await save(join(temp, name))).toEqual({ ok: true, path })
      expect(await readFile(path)).toEqual(glb())
      if (process.platform !== 'win32') expect((await stat(path)).mode & 0o077).toBe(0)
    }
    expect(showSaveDialog).toHaveBeenCalledWith(parent, expect.objectContaining({
      defaultPath: '座椅.glb', filters: [{ name: 'GLB', extensions: ['glb'] }]
    }))
  })

  it('uses safe basename suggestions, and writes nothing on cancel or loss of the window', async () => {
    const filePath = join(workspaceRoot, 'cancel.glb')
    for (const filename of ['NUL.glb', '../a\\file\u202e.exe', '椅'.repeat(250)]) {
      showSaveDialog.mockResolvedValueOnce({ canceled: true, filePath })
      expect(await exportDesignModel({ ...request, filename }, parent, () => true)).toEqual({ ok: false, canceled: true })
      const { defaultPath } = showSaveDialog.mock.calls.at(-1)![1]
      expect(defaultPath).toMatch(/^[\p{L}\p{N} _()-]{1,60}\.glb$/u)
      expect(defaultPath).not.toMatch(/^nul\./i)
    }
    let current = true
    showSaveDialog.mockImplementationOnce(() => {
      current = false
      return { canceled: false, filePath }
    })
    expect(await exportDesignModel(request, parent, () => current)).toEqual({ ok: false, canceled: true })
    expect(await readdir(workspaceRoot)).toEqual([])
  })

  it('rolls back its own newly written file if the window closes during I/O', async () => {
    const path = join(workspaceRoot, 'partial.glb')
    let closed = false
    expect(await save(path, () => {
      if (existsSync(path) && statSync(path).size > 0) closed = true
      return !closed
    })).toEqual({ ok: false, canceled: true })
    expect(closed).toBe(true)
    expect(await readdir(workspaceRoot)).toEqual([])
  })

  it('leaves a replacement untouched when rolling back an interrupted save', async () => {
    const path = join(temp, 'interrupted.glb')
    let closed = false
    expect(await save(path, () => {
      if (!closed && existsSync(path) && statSync(path).size > 0) {
        renameSync(path, join(temp, 'moved.glb'))
        writeFileSync(path, 'replacement')
        closed = true
      }
      return !closed
    })).toEqual({ ok: false, canceled: true })
    expect(await readFile(path, 'utf8')).toBe('replacement')
  })

  it('accepts a GLB of exactly 64 MiB', async () => {
    const path = join(temp, 'limit.glb')
    const bytes = glb(undefined, 64 * 1024 * 1024).buffer
    showSaveDialog.mockResolvedValueOnce({ canceled: false, filePath: path })
    expect(await exportDesignModel({ ...request, bytes }, parent, () => true)).toEqual({ ok: true, path })
    expect((await stat(path)).size).toBe(bytes.byteLength)
  })

  it('never overwrites an existing original, even after confirmation or extension completion', async () => {
    const path = join(temp, 'original.glb')
    await writeFile(path, 'original')
    for (const name of [path, join(temp, 'original')]) {
      expect(await save(name)).toMatchObject({ ok: false, message: expect.stringContaining('already exists') })
    }
    expect(await readFile(path, 'utf8')).toBe('original')
  })

  it('refuses managed folders and aliases, nonlocal targets and unsafe filenames', async () => {
    await mkdir(directory, { recursive: true })
    const alias = join(temp, 'alias')
    await symlink(directory, alias, 'junction')
    for (const target of [join(directory, 'new.glb'), join(alias, 'new.glb'), 'relative.glb', '//server/share/a.glb',
      ...['a.glb.exe', 'b.gltf', 'con.glb', 'bad:stream.glb', 'a\u202e.glb', '.glb'].map(name => join(temp, name))]) {
      expect(await save(target)).toMatchObject({ ok: false, message: expect.any(String) })
    }
    expect(await readdir(directory)).toEqual([])
    expect((await readdir(temp)).sort()).toEqual(['alias', 'project'])
  })

  it('rejects invalid sizes, malformed GLBs and external resources before showing a dialog', async () => {
    for (const bytes of [new ArrayBuffer(0), new ArrayBuffer(64 * 1024 * 1024 + 1),
      ...[gltf, glb().subarray(0, -1), glb('mesh.bin'), glb('https://bad.invalid/x'), glb('file:///secret')]
        .map(data => new Uint8Array(data).buffer)]) {
      expect(await exportDesignModel({ ...request, bytes }, parent, () => true)).toMatchObject({ ok: false })
    }
    expect(showSaveDialog).not.toHaveBeenCalled()
  })
})

describe('design model files', () => {
  it('round trips self-contained Sculta text with native selection and no engine or managed asset', async () => {
    const source = 'units("mm")\nplate = box(80,48,8) | cut(cyl(6,12))'
    const file = join(temp, 'plate.sculta')
    const request = { filename: 'plate', format: 'sculta' as const, source }
    const save = () => exportDesignModel(request, {} as Electron.BrowserWindow, () => true)
    showSaveDialog.mockResolvedValue({ canceled: false, filePath: join(temp, 'plate') })
    expect(await save()).toEqual({ ok: true, path: file })
    expect(await save()).toMatchObject({ ok: false, message: expect.stringMatching(/exists/) })
    showOpenDialog.mockResolvedValue({ canceled: false, filePaths: [file] })
    expect(await pickDesignModel({ workspaceRoot })).toEqual({ ok: true, sculta: source, name: 'plate.sculta' })
    for (const bad of ['include("a")', 'x'.repeat(32_769), Buffer.from([0xc0, 0x80])]) {
      await writeFile(file, bad)
      expect((await pickDesignModel({ workspaceRoot })).ok).toBe(false)
    }
    expect(existsSync(directory)).toBe(false)
  })

  it.each([
    { name: '三角形.OBJ', bytes: obj },
    { name: 'a.glTF', bytes: gltf },
    { name: 'mesh.GLB', bytes: glb() },
    { name: 'ascii.stl', bytes: asciiStl },
    { name: 'binary.STL', bytes: binaryStl }
  ])('copies and returns exactly the selected bytes for $name', async ({ name, bytes }) => {
    const source = join(temp, name)
    await writeFile(source, bytes)
    const result = await select(source)
    if (!result.ok) throw new Error(result.message)
    expect(result.name).toBe(name)
    expect(result.path).toMatch(/^\.kun\/design-models\/[a-f0-9]{32}\.(glb|gltf|obj|stl)$/)
    expect(result.path.split('.').at(-1)).toBe(name.split('.').at(-1)?.toLowerCase())
    const second = await select(source)
    if (!second.ok) throw new Error(second.message)
    expect(second.path).not.toBe(result.path)
    await rm(source)
    const saved = join(workspaceRoot, result.path)
    expect(await readFile(saved)).toEqual(bytes)
    if (process.platform !== 'win32') expect((await stat(saved)).mode & 0o077).toBe(0)
    const loaded = await readDesignModel({ workspaceRoot, path: result.path })
    if (!loaded.ok) throw new Error(loaded.message)
    expect(loaded.bytes).toBeInstanceOf(ArrayBuffer)
    expect(Buffer.from(loaded.bytes)).toEqual(bytes)
  })

  it('only rolls back the picking window’s new copy, once, and never the original or committed file', async () => {
    const source = join(temp, 'chair.obj')
    await writeFile(source, obj)
    const kept = await select(source)
    if (!kept.ok) throw new Error(kept.message)
    const commit = { importToken: kept.importToken, committed: true }
    expect(await finishDesignModelImport(commit)).toBe(true)
    expect(await finishDesignModelImport({ ...commit, committed: false })).toBe(false)
    showOpenDialog.mockResolvedValueOnce({ canceled: false, filePaths: [source] })
    const picked = await pickDesignModel({ workspaceRoot }, null, () => true, 7)
    if (!picked.ok) throw new Error(picked.message)
    if ('sculta' in picked) throw new Error('Expected a mesh receipt')
    const rollback = { importToken: picked.importToken, committed: false }
    expect(await finishDesignModelImport(rollback, 8)).toBe(false)
    expect(await finishDesignModelImport(rollback, 7)).toBe(true)
    expect(await finishDesignModelImport(rollback, 7)).toBe(false)
    expect(await readdir(directory)).toEqual([basename(kept.path)])
    expect(await readFile(source)).toEqual(obj)
  })

  it('keeps shared models referenced by historical boards and refuses to remove replacements', async () => {
    const source = join(temp, 'chair.obj')
    await writeFile(source, obj)
    const stage = async () => {
      const picked = await select(source)
      if (!picked.ok) throw new Error(picked.message)
      return { path: picked.path, rollback: { importToken: picked.importToken, committed: false } }
    }
    const shared = await stage()
    const dir = join(workspaceRoot, '.kun-design', 'another-drawing', 'chair')
    await mkdir(dir, { recursive: true })
    const html = buildDesign3dBoardHtml({ version: 1, model: shared.path }, 'Chair')
    await writeFile(join(dir, 'v1.html'), html.replace(shared.path, shared.path.replaceAll('/', '\\/')))
    expect(await finishDesignModelImport(shared.rollback)).toBe(false)
    expect(await readFile(join(workspaceRoot, shared.path))).toEqual(obj)
    const replaced = await stage()
    const target = join(workspaceRoot, replaced.path)
    await rename(target, join(temp, 'old.obj'))
    await writeFile(target, 'replacement')
    expect(await finishDesignModelImport(replaced.rollback)).toBe(false)
    expect(await readFile(target, 'utf8')).toBe('replacement')
  })

  it('does not create any directories when the user cancels', async () => {
    showOpenDialog.mockResolvedValueOnce({ canceled: true, filePaths: [] })
    expect(await pickDesignModel({ workspaceRoot })).toMatchObject({
      ok: false, cancelled: true, message: expect.any(String)
    })
    expect(await readdir(workspaceRoot)).toEqual([])
  })

  it('refuses forged signatures and external glTF references on both import and read', async () => {
    await mkdir(directory, { recursive: true })
    const files: [string, string | Buffer][] = [
      ['obj', 'v not coordinates'], ['obj', binaryStl], ['obj', ''],
      ['glb', 'glTF'], ['glb', glb().subarray(0, -1)], ['glb', glb('file:///secret.bin')],
      ['gltf', '{}'], ['gltf', '{"asset":{"version":"2.0"},"buffers":[{"uri":"mesh.bin"}]}'],
      ['gltf', '{"asset":{"version":"2.0"},"images":[{"u\\u0072i":"https://bad.invalid/a"}]}'],
      ['gltf', '{"asset":{"version":"2.0"},"buffers":[{"byteLength":12}]}'],
      ['stl', 'solid not an STL'], ['stl', binaryStl.subarray(1)], ['txt', obj]
    ]
    for (const [ext, bytes] of files) {
      const path = relative.replace(/obj$/, ext)
      const file = join(workspaceRoot, path)
      await writeFile(file, bytes)
      expect(await select(file)).toMatchObject({ ok: false })
      expect(await readDesignModel({ workspaceRoot, path })).toMatchObject({ ok: false })
    }
  })

  it('accepts exactly 64 MiB and revalidates a replaced copy', async () => {
    const source = join(temp, 'limit.obj')
    const limit = 64 * 1024 * 1024
    const data = Buffer.alloc(limit, 0x20)
    obj.copy(data)
    await writeFile(source, data)
    const picked = await select(source)
    if (!picked.ok) throw new Error(picked.message)
    const request = { workspaceRoot, path: picked.path }
    const result = await readDesignModel(request)
    if (!result.ok) throw new Error(result.message)
    expect(result.bytes.byteLength).toBe(limit)
    await writeFile(join(workspaceRoot, picked.path), 'not a model')
    expect(await readDesignModel(request)).toMatchObject({ ok: false })
  })

  it('rejects directories and oversized sparse files', async () => {
    await mkdir(directory, { recursive: true })
    const file = join(workspaceRoot, relative)
    await mkdir(file)
    expect(await select(file)).toMatchObject({ ok: false })
    expect(await readDesignModel({ workspaceRoot, path: relative })).toMatchObject({ ok: false })
    await rm(file, { recursive: true })
    await writeFile(file, obj)
    await truncate(file, 64 * 1024 * 1024 + 1)
    const tooLarge = { ok: false, message: expect.stringContaining('64 MiB') }
    expect(await select(file)).toMatchObject(tooLarge)
    expect(await readDesignModel({ workspaceRoot, path: relative })).toMatchObject(tooLarge)
    expect(await readdir(directory)).toEqual([basename(relative)])
  })

  it('requires an exact lowercase relative path and local workspace', async () => {
    await mkdir(directory, { recursive: true })
    await writeFile(join(workspaceRoot, relative), obj)
    for (const path of [
      join(workspaceRoot, relative), `./${relative}`, `../project/${relative}`, ` ${relative}`,
      `${relative}\n`, relative.replaceAll('/', '\\'), relative.toUpperCase(),
      relative.replace('models/', 'models/../design-models/'), relative.replace('aa', 'a'),
      relative.replace('aa', 'zz'), `${relative}.exe`, basename(relative)
    ]) expect(await readDesignModel({ workspaceRoot, path })).toMatchObject({ ok: false })
    for (const root of ['.', '//server/share', '\\\\server\\share', `${workspaceRoot}/../project`]) {
      expect(await readDesignModel({ workspaceRoot: root, path: relative })).toMatchObject({ ok: false })
      expect(await pickDesignModel({ workspaceRoot: root })).toMatchObject({ ok: false })
    }
    expect(showOpenDialog).not.toHaveBeenCalled()
  })

  it.runIf(process.platform !== 'win32')('rejects linked files even inside the workspace', async () => {
    await mkdir(directory, { recursive: true })
    const target = join(workspaceRoot, relative)
    const other = join(workspaceRoot, 'other.obj')
    await writeFile(other, obj)
    for (const create of [() => symlink(other, target), () => link(other, target)]) {
      await create()
      expect(await readDesignModel({ workspaceRoot, path: relative })).toMatchObject({ ok: false })
      expect(await select(target)).toMatchObject({ ok: false })
      await rm(target)
    }
    expect(await readFile(other)).toEqual(obj)
  })

  it('rejects directory redirects for either component, inside and outside the workspace', async () => {
    const source = join(temp, 'source.obj')
    await writeFile(source, obj)
    for (const parent of [workspaceRoot, temp]) {
      const other = join(parent, 'redirect')
      await mkdir(other)
      for (const component of ['.kun', '.kun/design-models']) {
        const alias = join(workspaceRoot, component)
        const redirected = component === '.kun' ? join(other, 'design-models') : other
        if (component === '.kun') await mkdir(redirected)
        else await mkdir(join(workspaceRoot, '.kun'))
        await writeFile(join(redirected, basename(relative)), obj)
        await symlink(other, alias, 'junction')
        expect(await select(source)).toMatchObject({ ok: false })
        expect(await readDesignModel({ workspaceRoot, path: relative })).toMatchObject({ ok: false })
        expect(await readdir(redirected)).toEqual([basename(relative)])
        await rm(join(workspaceRoot, '.kun'), { recursive: true, force: true })
        if (component === '.kun') await rm(redirected, { recursive: true })
      }
    }
  })

  it('does not follow a workspace swapped during the dialog', async () => {
    const source = join(temp, 'a.obj')
    await writeFile(source, obj)
    showOpenDialog.mockImplementationOnce(async () => {
      await rename(workspaceRoot, join(temp, 'old'))
      await mkdir(workspaceRoot)
      return { canceled: false, filePaths: [source] }
    })
    expect(await pickDesignModel({ workspaceRoot })).toMatchObject({ ok: false })
    expect(await readdir(workspaceRoot)).toEqual([])
  })
})
