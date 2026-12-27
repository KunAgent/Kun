import { plateCheck } from '../../shared/sculta-print-check'
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { SCULTA_STARTER, SCULTA_VERSION } from '../../shared/design-sculta'
import { buildSculta, enableSculta, installScultaArchive } from './design-sculta'
import { standaloneDesignHtml } from './design-3d-export'
import { loadDesignModel } from '../../renderer/src/design/model-3d/load-model'

const { userData, confirm } = vi.hoisted(() => ({ userData: vi.fn(), confirm: vi.fn() }))
vi.mock('electron', () => ({ app: { getPath: userData } }))
vi.mock('../protected-room-dialog', () => ({ showProtectedRoomDialog: confirm }))
let temp: string
let dir: string
beforeEach(async () => {
  temp = await mkdtemp(join(tmpdir(), 'kun-sculta-test-'))
  dir = join(temp, 'toolchains', 'sculta', SCULTA_VERSION)
  userData.mockReturnValue(temp)
})
afterEach(async () => {
  vi.unstubAllGlobals()
  await rm(temp, { recursive: true, force: true })
})

it('never installs from a preview, an untrusted asset call, a cancelled dialog or an obsolete window', async () => {
  const fetcher = vi.fn()
  vi.stubGlobal('fetch', fetcher)
  expect(await buildSculta(SCULTA_STARTER)).toMatchObject({ ok: false, code: 'missing' })
  expect(await buildSculta('a=load("/tmp/object.obj")')).toMatchObject({ ok: false, code: 'invalid' })
  const parent = {} as Electron.BrowserWindow
  const settings = { locale: 'zh', theme: 'dark' } as const
  let live = true
  confirm.mockResolvedValueOnce(false).mockImplementationOnce(async () => { live = false; return true })
  for (const _ of [1, 2]) {
    expect(await enableSculta(parent, () => live, settings)).toMatchObject({ ok: false, canceled: true })
  }
  expect(confirm).toHaveBeenCalledWith(parent, expect.objectContaining({
    language: 'zh', dark: true, kind: 'package', confirmLabel: '下载并启用', details: expect.stringContaining('SHA-512:')
  }), expect.any(Function))
  expect(fetcher).not.toHaveBeenCalled()
  expect(await readdir(temp)).toEqual([])
})

it('rejects a corrupt, truncated or oversized package before extraction', async () => {
  for (const length of [1, 1_338_864, 1_338_865]) {
    await expect(installScultaArchive(dir, async () => new Response(new Uint8Array(length)))).rejects.toThrow(/checksum|Oversized/)
  }
  expect(await readdir(temp)).toEqual([])
})

// No implicit network in CI. Supply the official npm archive for the live round trip.
it.skipIf(!process.env.KUN_SCULTA_TEST_ARCHIVE)('verifies the upstream package, generates real meshes, and fails closed on tampering', async () => {
  const data = new Uint8Array(await readFile(process.env.KUN_SCULTA_TEST_ARCHIVE!))
  const fetcher = vi.fn(async () => new Response(data))
  await installScultaArchive(dir, fetcher)
  expect(fetcher).toHaveBeenCalledWith(`https://registry.npmjs.org/sculta-3d/-/sculta-3d-${SCULTA_VERSION}.tgz`, expect.objectContaining({ redirect: 'error' }))
  const result = await buildSculta(SCULTA_STARTER)
  if (!result.ok) throw new Error(result.message)
  expect(result.report).toMatchObject({ unit: 'mm', parts: [{ name: 'plate', size: [80, 48, 8], watertight: true, genus: 5 }] })
  expect(plateCheck(SCULTA_STARTER, result.report)?.issue).toBeNull()
  for (const width of [20, 22]) {
    const source = SCULTA_STARTER.replace('width = 80', `width = ${width}`)
    const mesh = await buildSculta(source, '3mf')
    if (!mesh.ok) throw new Error(mesh.message)
    expect(mesh.report.parts[0]).toMatchObject({ watertight: true, genus: 3 })
    expect(plateCheck(source, mesh.report)?.issue).toBe('scultaHoleOverlap')
  }
  const model = await loadDesignModel(result.bytes, 'plate.glb')
  expect(model.getObjectByName('plate')).toBeDefined()
  const multi = 'units("cm")\nbase=box(10,5,1)\ncap=cyl(1,3) | move(0,0,2)'
  for (const format of ['glb', '3mf', 'stl', 'step'] as const) {
    const output = await buildSculta(multi, format)
    if (!output.ok) throw new Error(`${format}: ${output.message}`)
    expect(output.report.parts.map(p => p.name).sort()).toEqual(['base', 'cap'])
    const bytes = Buffer.from(output.bytes)
    if (format === 'glb') {
      const scene = await loadDesignModel(output.bytes, 'multi.glb')
      expect(scene.getObjectByName('base')).toBeDefined()
      expect(scene.getObjectByName('cap')).toBeDefined()
    } else if (format === '3mf') expect(bytes.toString('ascii', 0, 2)).toBe('PK')
    else if (format === 'step') expect(bytes.toString()).toContain('ISO-10303-21;')
    else {
      let xmax = 0
      for (let i = 96; i < bytes.length; i += 50) xmax = Math.max(xmax, bytes.readFloatLE(i))
      expect(xmax).toBeCloseTo(50)
    }
  }
  const page = await standaloneDesignHtml({ version: 1, sculta: SCULTA_STARTER }, 'Plate', temp, 1_000_000)
  expect(page.html).toContain('"model":"model.glb"')
  expect(page.html).not.toContain('bolt = 5')
  expect(page.modelBytes).toBe(result.bytes.byteLength)
  expect(await buildSculta('plate=box(5,5,5) | invalid(4)')).toMatchObject({ ok: false, code: 'invalid', message: expect.stringContaining('line 1') })
  const file = join(dir, 'bin/sculta.mjs')
  const tampered = await readFile(file)
  tampered[0] ^= 1
  await writeFile(file, tampered)
  expect(await buildSculta(SCULTA_STARTER)).toMatchObject({ ok: false, code: 'missing' })
  await installScultaArchive(dir, fetcher)
  expect((await buildSculta(SCULTA_STARTER)).ok).toBe(true)
}, 45_000)
