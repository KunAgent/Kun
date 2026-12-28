import { AnimationMixer } from 'three'
import { describe, expect, it } from 'vitest'
import { loadDesignModel } from './load-model'

// Bounds are tested through the public loader, including data URI decoding and scene selection.
function fixture() {
  const data = new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 1, 0, 0, 0, 4, 0, 0])
  const target = { node: 0, path: 'translation' }
  const channel = { sampler: 0, target }
  const sampler = { input: 1, output: 2, interpolation: 'LINEAR' }
  const clip = { channels: [channel], samplers: [sampler] }
  const input = { type: 'SCALAR', componentType: 5126, count: 2, bufferView: 1 }
  const output = { type: 'VEC3', componentType: 5126, count: 2, bufferView: 2 }
  const doc = {
    asset: { version: '2.0' }, scenes: [{ nodes: [1] }, { nodes: [0] }], scene: 1,
    nodes: [{ mesh: 0, name: '__proto__' }, { mesh: 0, name: '__proto__' }],
    meshes: [{ primitives: [{ attributes: { POSITION: 0 } }] }],
    bufferViews: [
      { buffer: 0, byteOffset: 0, byteLength: 36 },
      { buffer: 0, byteOffset: 36, byteLength: 8 },
      { buffer: 0, byteOffset: 44, byteLength: 24 }
    ],
    accessors: [{ bufferView: 0, componentType: 5126, count: 3, type: 'VEC3', min: [0, 0, 0], max: [1, 1, 0] }, input, output] as Record<string, unknown>[],
    animations: [clip]
  }
  function load() {
    const uri = `data:application/octet-stream;base64,${btoa(String.fromCharCode(...new Uint8Array(data.buffer)))}`
    const bytes = new TextEncoder().encode(JSON.stringify({ ...doc, buffers: [{ byteLength: data.byteLength, uri }] }))
    return loadDesignModel(bytes.buffer, 'game.gltf')
  }
  return { doc, data, clip, channel, sampler, target, input, output, load }
}

type Fixture = ReturnType<typeof fixture>
const invalid: [string, (f: Fixture) => void][] = [
  ['off-scene node with the same name', f => { f.target.node = 1 }],
  ['unresolved node', f => { f.target.node = 2 }],
  ['array property instead of node', f => Object.assign(f.target, { node: '__proto__' })],
  ['legacy sampler remapping', f => Object.assign(f.clip, { parameters: { 1: 1, 2: 2 } })],
  ['animation pointer', f => Object.assign(f.target, { extensions: { KHR_animation_pointer: { pointer: '/nodes/0/scale' } } })],
  ['duplicate target', f => f.clip.channels.push(f.channel)],
  ['empty sampler list', f => { f.clip.samplers.length = 0 }],
  ['empty channel list', f => { f.clip.channels.length = 0 }],
  ['fractional sampler', f => { f.channel.sampler = 0.5 }],
  ['missing accessor', f => { f.sampler.output = 3 }],
  ['string accessor', f => Object.assign(f.sampler, { input: '1' })],
  ['time type', f => { f.input.type = 'VEC2'; f.input.count = 1 }],
  ['normalized time', f => Object.assign(f.input, { normalized: true })],
  ['negative time', f => { f.data[9] = -1 }],
  ['repeated time', f => { f.data[10] = 0 }],
  ['descending time', f => { f.data[9] = 2 }],
  ['non-finite time', f => { f.data[10] = Infinity }],
  ['non-finite value', f => { f.data[14] = NaN }],
  ['output shape', f => { f.output.type = 'SCALAR' }],
  ['output count', f => { f.output.count = 1 }],
  ['output offset', f => Object.assign(f.output, { byteOffset: 4 })],
  ['interleaved input', f => Object.assign(f.doc.bufferViews[1], { byteStride: 8, byteLength: 12 })],
  ['non-float translation', f => Object.assign(f.output, { componentType: 5121, normalized: true })],
  ['zero quaternion', f => {
    f.target.path = 'rotation'
    Object.assign(f.output, { type: 'VEC4', bufferView: 0 })
    f.data.fill(0, 4, 8)
  }],
  ['unknown interpolation', f => { f.sampler.interpolation = 'toString' }],
  ['spline missing tangents', f => { f.sampler.interpolation = 'CUBICSPLINE' }],
  ['weights without morph targets', f => { f.target.path = 'weights'; f.output.type = 'SCALAR' }],
  ['wrong number of weights', f => {
    f.target.path = 'weights'
    f.output.type = 'SCALAR'
    Object.assign(f.doc.meshes[0].primitives[0], { targets: [{ POSITION: 0 }, { POSITION: 0 }] })
  }],
  ['oversized initial weights', f => Object.assign(f.doc.nodes[0], { weights: [0, 0] })],
  ['hidden skin joint', f => {
    Object.assign(f.doc.nodes[0], { skin: 0 })
    Object.assign(f.doc, { skins: [{ joints: [1] }] })
  }]
]

describe('embedded animation guards', () => {
  it('plays a selected-scene clip via UUID and keeps a one-key pose safe to loop', async () => {
    const { doc, output, input, data, load } = fixture()
    output.count = input.count = 1
    data[11] = 5
    doc.animations.push({ samplers: [{ input: 1, output: 2, interpolation: 'STEP' }],
      channels: [{ sampler: 0, target: { node: 0, path: 'scale' } }] })
    const root = await load()
    expect(root.animations.map(c => c.name)).toEqual(['animation_0', 'animation_1'])
    const [clip] = root.animations
    expect(clip.tracks[0].name).toBe(`${root.children[0].uuid}.position`)
    const mixer = new AnimationMixer(root)
    const action = mixer.clipAction(clip).play()
    mixer.update(0.5)
    expect(Number.isFinite(action.time)).toBe(true)
    expect(root.children[0].position.x).toBe(5)
  })

  it.each(invalid)('rejects %s', async (_, change) => {
    const f = fixture()
    change(f)
    await expect(f.load()).rejects.toMatchObject({ code: 'invalid' })
  })

  it.for(['__proto__', 'constructor', 'prototype', 'toString', 'material.opacity', 'position[x]', ['translation']])(
    'does not resolve arbitrary path %j', async path => {
      const f = fixture()
      Object.assign(f.target, { path })
      await expect(f.load()).rejects.toMatchObject({ code: 'invalid' })
    })

  it('checks extension URIs before extracting animations', async () => {
    const f = fixture()
    Object.assign(f.clip, { extensions: { unknown: { uri: 'https://example.invalid/remote' } } })
    await expect(f.load()).rejects.toMatchObject({ code: 'external' })
  })

  it('applies sparse overrides but rejects out-of-bounds indices', async () => {
    const f = fixture()
    f.doc.accessors[2] = { type: 'VEC3', componentType: 5126, count: 2,
      sparse: { count: 1, indices: { bufferView: 2, componentType: 5121 }, values: { bufferView: 2, byteOffset: 12 } }
    }
    const bytes = new Uint8Array(f.data.buffer)
    bytes[44] = 1
    expect([...(await f.load()).animations[0].tracks[0].values]).toEqual([0, 0, 0, 4, 0, 0])
    bytes[44] = 2
    await expect(f.load()).rejects.toMatchObject({ code: 'invalid' })
  })

  it('bounds clip, sampler and channel arrays before resolving entries', async () => {
    for (const list of ['animations', 'samplers', 'channels'] as const) {
      const f = fixture()
      if (list === 'animations') f.doc.animations = Array(257).fill(f.clip)
      else if (list === 'samplers') f.clip.samplers = Array(2049).fill(f.sampler)
      else f.clip.channels = Array(2049).fill(f.channel)
      await expect(f.load()).rejects.toMatchObject({ code: 'complex' })
    }
  })

  it('budgets shared keyframes before decoding or allocating implicit arrays', async () => {
    const f = fixture()
    f.doc.accessors[1] = { type: 'SCALAR', componentType: 5126, count: 100_000 }
    f.doc.accessors[2] = { type: 'VEC3', componentType: 5126, count: 100_000 }
    f.doc.animations = Array(21).fill(f.clip)
    await expect(f.load()).rejects.toMatchObject({ code: 'complex' })
  })

  it('charges each primitive of a morph mesh against the expanded track budget', async () => {
    const f = fixture()
    f.target.path = 'weights'
    f.output.type = 'SCALAR'
    f.doc.meshes[0].primitives = Array(100).fill({ attributes: { POSITION: 0 }, targets: [{ POSITION: 0 }] })
    f.doc.animations = Array(100).fill(f.clip)
    await expect(f.load()).rejects.toMatchObject({ code: 'complex' })
  })
})
