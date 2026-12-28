import { Mesh, MeshStandardMaterial, Texture, TextureLoader, type Object3D } from 'three'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { loadDesignModel } from './load-model'

const text = (value: string) => new TextEncoder().encode(value).buffer
const json = (value: unknown) => text(JSON.stringify(value))
const positions = new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0])
const triangle = new Uint8Array(positions.buffer)
const base64 = btoa(String.fromCharCode(...triangle))
const obj = 'v 0 0 0\nv 1 0 0\nv 0 1 0\nf 1 2 3\n'
const stl = `solid triangle
facet normal 0 0 1
outer loop
vertex 0 0 0
vertex 1 0 0
vertex 0 1 0
endloop
endfacet
endsolid triangle`

function gltf() {
  return {
    asset: { version: '2.0' },
    scene: 0,
    scenes: [{ nodes: [0] }],
    nodes: [{ mesh: 0 }],
    meshes: [{ primitives: [{ attributes: { POSITION: 0 } }] }],
    buffers: [{ byteLength: triangle.length, uri: `data:application/octet-stream;base64,${base64}` }],
    bufferViews: [{ buffer: 0, byteLength: triangle.length }],
    accessors: [{ bufferView: 0, componentType: 5126, count: 3, type: 'VEC3', min: [0, 0, 0], max: [1, 1, 0] }]
  }
}

function glb(extra = {}, bin = triangle) {
  const source = new Uint8Array(json({ ...gltf(), buffers: [{ byteLength: bin.length }], ...extra }))
  const size = (source.length + 3) & ~3
  const binSize = (bin.length + 3) & ~3
  const bytes = new Uint8Array(28 + size + binSize)
  const header = new DataView(bytes.buffer)
  const put = (offset: number, value: number) => header.setUint32(offset, value, true)
  put(0, 0x46546c67)
  put(4, 2)
  put(8, bytes.length)
  put(12, size)
  put(16, 0x4e4f534a)
  bytes.fill(32, 20, 20 + size)
  bytes.set(source, 20)
  put(20 + size, binSize)
  put(24 + size, 0x004e4942)
  bytes.set(bin, 28 + size)
  return bytes.buffer
}

function binaryStl() {
  const bytes = new ArrayBuffer(134)
  new DataView(bytes).setUint32(80, 1, true)
  new Float32Array(bytes, 84, 12).set([0, 0, 1, ...positions])
  return bytes
}

function mesh(root: Object3D): Mesh {
  const object = root.getObjectByProperty('isMesh', true)
  if (!(object instanceof Mesh)) throw new Error('Expected a mesh')
  return object
}

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

describe('loadDesignModel', () => {
  it.each([
    ['triangle.gltf', json(gltf())],
    ['triangle.GLB', glb()],
    ['triangle.obj', text(`mtllib https://example.invalid/a.mtl\nusemtl paint\n${obj}`)],
    ['ascii.stl', text(stl)],
    ['binary.stl', binaryStl()]
  ] as const)('loads %s entirely from memory', async (path, bytes) => {
    const fetch = vi.fn()
    vi.stubGlobal('fetch', fetch)
    const object = mesh(await loadDesignModel(bytes, path))
    expect(Array.from(object.geometry.getAttribute('position').array)).toEqual([...positions])
    if (path.endsWith('.stl')) expect(object.material).toBeInstanceOf(MeshStandardMaterial)
    expect(fetch).not.toHaveBeenCalled()
  })

  it('reads packed animation accessors at nonzero offsets in a GLB without time min/max', async () => {
    const bin = new Uint8Array(new Float32Array([...positions, 0, 2, 0, 0, 0, 3, 4, 5]).buffer)
    const root = await loadDesignModel(glb({
      bufferViews: [{ buffer: 0, byteLength: bin.length }],
      accessors: [
        ...gltf().accessors,
        { bufferView: 0, byteOffset: 36, componentType: 5126, count: 2, type: 'SCALAR' },
        { bufferView: 0, byteOffset: 44, componentType: 5126, count: 2, type: 'VEC3' }
      ],
      animations: [{ samplers: [{ input: 1, output: 2 }], channels: [{ sampler: 0, target: { node: 0, path: 'translation' } }] }]
    }, bin), 'offsets.glb')
    expect(root.animations).toHaveLength(1)
    const [clip] = root.animations
    expect(clip.duration).toBe(2)
    expect(clip.tracks[0].name).toBe(`${mesh(root).uuid}.position`)
    expect([...clip.tracks[0].values]).toEqual([0, 0, 0, 3, 4, 5])
  })

  it.each(['__proto__', 'constructor', '0', 1, -1])('rejects an invalid skin joint %s before marking bones', async joint => {
    const bytes = glb({ skins: [{ joints: [joint] }] })
    await expect(loadDesignModel(bytes, 'skin.glb')).rejects.toMatchObject({ code: 'invalid' })
  })

  it('allows a PNG bufferView only via a scoped blob URL and revokes it after load', async () => {
    const png = Uint8Array.from(atob('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII='), c => c.charCodeAt(0))
    const bin = new Uint8Array([...triangle, ...png])
    const bytes = glb({
      bufferViews: [...gltf().bufferViews, { buffer: 0, byteOffset: triangle.length, byteLength: png.length }],
      images: [{ bufferView: 1, mimeType: 'image/png' }],
      textures: [{ source: 0 }],
      materials: [{ pbrMetallicRoughness: { baseColorTexture: { index: 0 } } }],
      meshes: [{ primitives: [{ attributes: { POSITION: 0 }, material: 0 }] }]
    }, bin)
    vi.stubGlobal('self', globalThis)
    vi.stubGlobal('createImageBitmap', undefined)
    const revoke = vi.spyOn(URL, 'revokeObjectURL')
    const texture = new Texture<HTMLImageElement>()
    let resolved = ''
    // No DOM decoder in node. Exercise GLTFLoader's texture path and real manager resolution.
    vi.spyOn(TextureLoader.prototype, 'load').mockImplementation(function (this: TextureLoader, url, onLoad) {
      resolved = this.manager.resolveURL(url)
      onLoad?.(texture)
      return texture
    })
    const object = mesh(await loadDesignModel(bytes, 'textured.glb'))
    expect((object.material as MeshStandardMaterial).map).toBe(texture)
    expect(resolved).toMatch(/^blob:/)
    expect(revoke).toHaveBeenCalledWith(resolved)
  })

  it.each(['https://example.invalid/file', '//host/a', '../file', 'file:///tmp/a', 'blob:null/a', 'data:image/svg+xml;base64,PHN2Zy8+'])('blocks %s before requesting any resource', async (uri) => {
    const fetch = vi.fn()
    vi.stubGlobal('fetch', fetch)
    const doc = gltf()
    doc.buffers[0].uri = uri
    await expect(loadDesignModel(json(doc), 'x.gltf')).rejects.toMatchObject({ code: 'external' })
    await expect(loadDesignModel(glb({ images: [{ uri }] }), 'x.glb')).rejects.toMatchObject({ code: 'external' })
    expect(fetch).not.toHaveBeenCalled()
  })

  it('drops length metadata before checking structure in both GLB and glTF', async () => {
    const nodes = [{ mesh: 0, extras: { length: 1.25, dimensions: { length: 2.5 } } }]
    for (const [bytes, name] of [[glb({ nodes }), 'room.glb'], [json({ ...gltf(), nodes }), 'room.gltf']] as const) {
      const object = mesh(await loadDesignModel(bytes, name))
      expect(object.userData).not.toHaveProperty('length')
      expect(object.geometry.getAttribute('position').count).toBe(3)
    }
    await expect(loadDesignModel(glb({ nodes: [{ mesh: 0, length: 1 }] }), 'x.glb'))
      .rejects.toMatchObject({ code: 'invalid' })
  })

  it('checks nested extension URIs even on unused resources', async () => {
    const bytes = glb({ extensions: { unknown: { nested: [{ uri: 'a.jpg' }] } } })
    await expect(loadDesignModel(bytes, 'x.glb')).rejects.toMatchObject({ code: 'external' })
  })

  it.each([
    ['x.gltf', text('{not JSON')], ['x.obj', text('')], ['x.obj', text('v 0 0 0')],
    ['x.obj', text(obj.replace('1 2 3', '1 2 99'))], ['x.obj', text(obj.replace('1 2 3', '1 1 1'))],
    ['x.stl', text(stl.replace('endfacet', ''))], ['x.glb', glb({ nodes: [{ children: [0] }] })],
    ['x.glb', glb({ scenes: [{ nodes: [] }] })], ['x.glb', glb().slice(0, -1)],
    ['x.glb', glb({ bufferViews: [{ buffer: 0, byteOffset: 4, byteLength: 36 }] })],
    ['x.obj.png', text(obj)]
  ] as const)('rejects empty, broken or non-renderable %s', async (path, bytes) => {
    await expect(loadDesignModel(bytes, path)).rejects.toMatchObject({ code: 'invalid' })
  })

  it('rejects a forged binary STL face count before allocation', async () => {
    const bytes = binaryStl()
    new DataView(bytes).setUint32(80, 0xffffffff, true)
    await expect(loadDesignModel(bytes, 'x.stl')).rejects.toMatchObject({ code: 'invalid' })
  })

  it('bounds total indexed triangles across mesh instances', async () => {
    const bytes = glb({
      accessors: [...gltf().accessors, { componentType: 5123, type: 'SCALAR', count: 1_500_003 }],
      meshes: [{ primitives: [{ attributes: { POSITION: 0 }, indices: 1 }] }],
      nodes: [{ mesh: 0 }, { mesh: 0 }],
      scenes: [{ nodes: [0, 1] }]
    })
    await expect(loadDesignModel(bytes, 'x.glb')).rejects.toMatchObject({ code: 'complex' })
  })

  it('bounds texture dimensions before image decoding', async () => {
    const bytes = glb({ images: [{ uri: 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAIAEAAAAB' }] })
    await expect(loadDesignModel(bytes, 'x.glb')).rejects.toMatchObject({ code: 'complex' })
  })

  it('bounds file size, accessor allocation and node expansion', async () => {
    const failure = { code: 'complex' }
    await expect(loadDesignModel(new ArrayBuffer(64 * 1024 * 1024 + 1), 'x.obj')).rejects.toMatchObject(failure)
    const doc = gltf()
    doc.accessors[0].count = 0xffffffff
    await expect(loadDesignModel(json(doc), 'x.gltf')).rejects.toMatchObject(failure)
    const bytes = glb({ nodes: Array.from({ length: 10_001 }, () => ({ mesh: 0 })) })
    await expect(loadDesignModel(bytes, 'x.glb')).rejects.toMatchObject(failure)
  })
})
