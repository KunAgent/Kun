import { chmod, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { buildDesign3dBoardHtml, readDesign3dBoard, validateDesign3dScene } from '../../shared/design-3d'
import { BLENDER_STARTER } from '../../shared/design-blender'
import { blenderStatus, inspectBlenderInstallation } from './blender-installation'
import { buildBlender, previewBlender } from './design-blender'

const binary = process.env.KUN_BLENDER_TEST_BINARY

describe('native presentation adapter', () => {
  it('keeps presentation data inert and does not extend ordinary primitives or other board types', () => {
    const part = BLENDER_STARTER.objects![0]
    const scene = { ...BLENDER_STARTER, objects: [{ ...part, name: '</script> & <b>' }] }
    expect(readDesign3dBoard(buildDesign3dBoardHtml(scene, 'Studio'))).toEqual(scene)
    for (const invalid of [
      { blender: { script: 'print(1)' } }, { blender: { view: 'user' } }, { blender: { floor: 1 } },
      { blender: { lighting: 'unknown' } }, { blender: null }, { objects: Array(129).fill(part) },
      { objects: undefined, sculta: 'part = box(1,1,1)' }, { objects: undefined, model: `.kun/design-models/${'a'.repeat(32)}.obj` },
      ...[{ bevel: 0.5 }, { roughness: NaN }, { metalness: -1 }, { shape: 'cone' }, { path: '../part' }]
        .map(change => ({ objects: [{ ...part, ...change }] }))
    ]) expect(() => validateDesign3dScene({ ...scene, ...invalid })).toThrow()
    expect(() => validateDesign3dScene({ version: 1, objects: [part] })).toThrow()
  })

  it('only detects an absolute Blender-compatible installation with 4.2+ package metadata, without running it', async () => {
    const root = await mkdtemp(join(tmpdir(), 'kun-installation-test-'))
    const dir = process.platform === 'darwin' ? join(root, 'MacOS') : root
    const resources = process.platform === 'darwin' ? join(root, 'Resources') : root
    try {
      await mkdir(dir, { recursive: true })
      const exe = join(dir, process.platform === 'win32' ? 'bforartists.exe' : 'bforartists')
      await writeFile(exe, 'not an executable')
      await chmod(exe, 0o700)
      for (const version of ['4.1', '4.5']) {
        const bpy = join(resources, version, 'scripts', 'modules', 'bpy')
        await mkdir(bpy, { recursive: true })
        await writeFile(join(bpy, '__init__.py'), '')
        vi.stubEnv('KUN_BLENDER_BINARY', exe)
        expect(await blenderStatus(true)).toEqual(version === '4.1' ? null : { engine: 'Bforartists', version })
      }
      expect(await inspectBlenderInstallation('./blender', true)).toBeNull()
      expect(await inspectBlenderInstallation(join(dir, 'other'), true)).toBeNull()
      vi.stubEnv('KUN_BLENDER_BINARY', './blender')
      expect(await blenderStatus(true)).toBeNull()
      expect(await previewBlender(BLENDER_STARTER)).toEqual({ ok: false, code: 'missing' })
    } finally {
      vi.unstubAllEnvs()
      await rm(root, { recursive: true, force: true })
    }
  })

  it.runIf(binary)('renders a real PNG and editable Blender file, sharing the in-flight job and cache', async () => {
    vi.stubEnv('KUN_BLENDER_BINARY', binary)
    try {
      expect(await blenderStatus(true)).toMatchObject({ engine: 'Blender' })
      const [one, two] = await Promise.all([buildBlender(BLENDER_STARTER), buildBlender(BLENDER_STARTER)])
      expect(one.ok).toBe(true)
      if (!one.ok || !two.ok) throw new Error('Render failed')
      expect(one.data).toBe(two.data)
      expect(one.data.png.length).toBeGreaterThan(10_000)
      expect(one.data.blend.includes(Buffer.from('Opal globe'))).toBe(true)
      for (const bytes of [one.data.png, one.data.blend]) {
        expect(bytes.includes(Buffer.from('kun-blender-'))).toBe(false)
      }
      expect(await previewBlender(BLENDER_STARTER)).toEqual({
        ok: true, engine: 'Blender', image: `data:image/png;base64,${one.data.png.toString('base64')}`
      })
    } finally { vi.unstubAllEnvs() }
  }, 100_000)
})
