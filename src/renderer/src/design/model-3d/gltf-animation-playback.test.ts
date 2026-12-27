import { AnimationMixer, Bone, Mesh, SkinnedMesh, Vector3 } from 'three'
import { describe, expect, it } from 'vitest'
import { loadDesignModel } from './load-model'

// A single embedded buffer, with both normalized integer and floating point accessors.
function fixture() {
  const bytes: number[] = []
  const bufferViews: { buffer: number, byteOffset: number, byteLength: number }[] = []
  const accessors: Record<string, unknown>[] = []
  function add(type: string, values: Float32Array | Uint8Array, normalized = false) {
    const width = type === 'SCALAR' ? 1 : Number(type.slice(3))
    while (bytes.length % 4) bytes.push(0)
    const bufferView = bufferViews.length
    bufferViews.push({ buffer: 0, byteOffset: bytes.length, byteLength: values.byteLength })
    bytes.push(...new Uint8Array(values.buffer))
    accessors.push({ bufferView, componentType: values instanceof Float32Array ? 5126 : 5121, normalized, count: values.length / width, type })
    return accessors.length - 1
  }
  const POSITION = add('VEC3', new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]))
  Object.assign(accessors[POSITION], { min: [0, 0, 0], max: [1, 1, 0] })
  const input = add('SCALAR', new Float32Array([0, 1]))
  function load(extra: Record<string, unknown>) {
    const uri = `data:application/gltf-buffer;base64,${btoa(String.fromCharCode(...bytes))}`
    const doc = {
      asset: { version: '2.0' }, buffers: [{ uri, byteLength: bytes.length }], bufferViews, accessors,
      scenes: [{ nodes: [0] }], nodes: [{ mesh: 0 }], meshes: [{ primitives: [{ attributes: { POSITION } }] }], ...extra
    }
    return loadDesignModel(new TextEncoder().encode(JSON.stringify(doc)).buffer, 'animated.gltf')
  }
  return { add, load, POSITION, input, accessors, bufferViews }
}

describe('embedded glTF animation playback', () => {
  it('rotates a real skin joint without interpreting duplicate or path-like names as bindings', async () => {
    const { add, load, POSITION, input } = fixture()
    const JOINTS_0 = add('VEC4', new Uint8Array(12))
    const WEIGHTS_0 = add('VEC4', new Float32Array([1, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0]))
    const output = add('VEC4', new Float32Array([0, 0, 0, 1, 0, 0, 1, 0]))
    const name = 'arm.material.opacity'
    const root = await load({
      nodes: [{ children: [1, 2] }, { name, mesh: 0, skin: 0 }, { name }],
      meshes: [{ primitives: [{ attributes: { POSITION, JOINTS_0, WEIGHTS_0 } }] }],
      skins: [{ joints: [2] }],
      animations: [{ name: 'Turn', samplers: [{ input, output }], channels: [{ sampler: 0, target: { node: 2, path: 'rotation' } }] }]
    })
    const skin = root.getObjectByProperty('isSkinnedMesh', true)
    if (!(skin instanceof SkinnedMesh)) throw new Error('Expected skinned mesh')
    const joint = skin.skeleton.bones[0]
    expect(joint).toBeInstanceOf(Bone)
    const [clip] = root.animations
    expect(clip.name).toBe('Turn')
    expect(clip.tracks[0].name).toBe(`${joint.uuid}.quaternion`)
    const mixer = new AnimationMixer(root)
    mixer.clipAction(clip).play()
    mixer.update(0.5)
    root.updateMatrixWorld(true)
    const vertex = skin.getVertexPosition(1, new Vector3())
    expect(vertex.x).toBeCloseTo(0)
    expect(vertex.y).toBeCloseTo(1)
    expect(skin.quaternion.w).toBe(1)
  })

  it('fans normalized weights out only to the targeted mesh primitives, not a child instance', async () => {
    const { add, load, POSITION, input } = fixture()
    const output = add('SCALAR', new Uint8Array([0, 255, 255, 0]), true)
    const primitive = { attributes: { POSITION }, targets: [{ POSITION }, { POSITION }] }
    const root = await load({
      nodes: [{ mesh: 0, children: [1] }, { mesh: 0 }],
      meshes: [{ primitives: [primitive, primitive] }],
      animations: [{ samplers: [{ input, output }], channels: [{ sampler: 0, target: { node: 0, path: 'weights' } }] }]
    })
    const [clip] = root.animations
    expect(clip.tracks).toHaveLength(2)
    const mixer = new AnimationMixer(root)
    mixer.clipAction(clip).play()
    mixer.update(0.25)
    const meshes: Mesh[] = []
    root.traverse(o => { if (o instanceof Mesh) meshes.push(o) })
    expect(meshes.map(m => m.morphTargetInfluences)).toEqual([[0.25, 0.75], [0.25, 0.75], [0, 0], [0, 0]])
  })

  it.each([1, 2, 255])('checks sparse output indices against the key count (index %i)', async index => {
    const { add, load, input, accessors } = fixture()
    const ids = add('SCALAR', new Uint8Array([index]))
    const delta = add('VEC3', new Float32Array([4, 5, 6]))
    const output = accessors.length
    accessors.push({ type: 'VEC3', componentType: 5126, count: 2, sparse: {
      count: 1, indices: { bufferView: ids, componentType: 5121 }, values: { bufferView: delta }
    } })
    const model = load({ animations: [{ samplers: [{ input, output }], channels: [{ sampler: 0, target: { node: 0, path: 'translation' } }] }] })
    if (index === 1) {
      expect([...(await model).animations[0].tracks[0].values]).toEqual([0, 0, 0, 4, 5, 6])
    } else {
      await expect(model).rejects.toMatchObject({ code: 'invalid' })
    }
  })

  it('charges morph expansion before reading a shared sampler', async () => {
    const { load, POSITION, input, accessors } = fixture()
    // No data for either accessor: hitting time validation first would produce invalid, not complex.
    accessors[input] = { type: 'SCALAR', componentType: 5126, count: 50_000 }
    const output = accessors.length
    accessors.push({ type: 'SCALAR', componentType: 5126, count: 50_000 })
    const primitive = { attributes: { POSITION }, targets: [{ POSITION }] }
    await expect(load({
      nodes: [{ mesh: 0, children: [1] }, { mesh: 0 }],
      meshes: [{ primitives: Array(24).fill(primitive) }],
      animations: [{ samplers: [{ input, output }], channels: [0, 1].map(node => ({ sampler: 0, target: { node, path: 'weights' } })) }]
    })).rejects.toMatchObject({ code: 'complex' })
  })

  it('uses glTF cubic tangents and holds STEP values until the next key', async () => {
    const { add, load, input } = fixture()
    const translation = add('VEC3', new Float32Array([
      0, 0, 0, 0, 0, 0, 4, 0, 0,
      0, 0, 0, 2, 0, 0, 0, 0, 0
    ]))
    const scale = add('VEC3', new Float32Array([2, 2, 2, 4, 4, 4]))
    const root = await load({ animations: [{
      samplers: [{ input, output: translation, interpolation: 'CUBICSPLINE' }, { input, output: scale, interpolation: 'STEP' }],
      channels: [{ sampler: 0, target: { node: 0, path: 'translation' } }, { sampler: 1, target: { node: 0, path: 'scale' } }]
    }] })
    const mixer = new AnimationMixer(root)
    mixer.clipAction(root.animations[0]).play()
    mixer.update(0.5)
    expect(root.children[0].position.x).toBeCloseTo(1.5)
    expect(root.children[0].scale.toArray()).toEqual([2, 2, 2])
  })
})
