import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  link, mkdir, mkdtemp, readFile, readdir, rename, rm, stat, symlink, truncate, writeFile
} from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'
import { pickDesignModel, readDesignModel } from './design-model-file'

const showOpenDialog = vi.hoisted(() => vi.fn())
vi.mock('electron', () => ({ dialog: { showOpenDialog } }))

const obj = Buffer.from('# triangle\no A\nv 0 0 0\nv 1 0 0\nv 0 1 0\nf 1 2 3\n')
const gltf = Buffer.from(JSON.stringify({
  asset: { version: '2.0' },
  buffers: [{ byteLength: 3, uri: 'data:application/octet-stream;base64,AAAA' }]
}))
const asciiStl = Buffer.from('solid A\n facet normal 0 0 1\n outer loop\n vertex 0 0 0\n vertex 1 0 0\n vertex 0 1 0\n endloop\n endfacet\nendsolid A')
const binaryStl = Buffer.alloc(134)
binaryStl.write('solid')
binaryStl.writeUInt32LE(1, 80)

function glb(uri?: string): Buffer {
  const text = JSON.stringify({ asset: { version: '2.0' }, buffers: [{ byteLength: 4, uri }] })
  const length = Math.ceil(text.length / 4) * 4
  const bytes = Buffer.alloc(20 + length + 12)
  bytes.write('glTF')
  bytes.writeUInt32LE(2, 4)
  bytes.writeUInt32LE(bytes.length, 8)
  bytes.writeUInt32LE(length, 12)
  bytes.write('JSON', 16)
  bytes.write(text.padEnd(length), 20)
  bytes.writeUInt32LE(4, 20 + length)
  bytes.write('BIN', 24 + length)
  return bytes
}

const relative = `.kun/design-models/${'a'.repeat(32)}.obj`
let temp: string
let workspaceRoot: string
let directory: string

beforeEach(async () => {
  showOpenDialog.mockReset()
  temp = await mkdtemp(join(tmpdir(), 'kun-model-'))
  workspaceRoot = join(temp, 'project')
  directory = join(workspaceRoot, '.kun', 'design-models')
  await mkdir(workspaceRoot)
})

afterEach(async () => {
  await rm(temp, { recursive: true, force: true })
})

function select(source: string) {
  showOpenDialog.mockResolvedValueOnce({ canceled: false, filePaths: [source] })
  return pickDesignModel({ workspaceRoot })
}

describe('design model files', () => {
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
