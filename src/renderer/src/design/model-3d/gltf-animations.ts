import {
  AnimationClip, InterpolateDiscrete, InterpolateLinear, Line, Mesh, NumberKeyframeTrack,
  Points, QuaternionKeyframeTrack, VectorKeyframeTrack, type KeyframeTrack, type Object3D
} from 'three'
import type { GLTF } from 'three/addons/loaders/GLTFLoader.js'
import { applyGltfSpline } from './gltf-animation-spline'
import { check, limit } from './model-guards'

type Definition = Record<string, any>
type SceneNodes = ReadonlyMap<number, { draws: number, morphs: number } | undefined>
type Path = 'translation' | 'rotation' | 'scale' | 'weights'
const properties = { translation: 'position', rotation: 'quaternion', scale: 'scale', weights: 'morphTargetInfluences' }

function index(value: unknown, length: number): number {
  check(typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 && value < length)
  return value
}

function entries(value: unknown, max: number): Definition[] {
  check(Array.isArray(value) && value.length > 0)
  limit(value.length, max)
  for (const entry of value) check(entry && typeof entry === 'object' && !Array.isArray(entry))
  return value
}

// checkGeometry already bounded the byte ranges and component alignment of each accessor.
// Animation arrays must be packed: using the backing array of an interleaved attribute would
// silently turn padding and unrelated fields into times or extra property components.
function readSamples(doc: Definition, views: Uint8Array[], a: Definition, width: number) {
  const size = a.componentType === 5126 ? 4 : a.componentType <= 5121 ? 1 : 2
  const result = new Float32Array(a.count * width)
  function source(part: Definition, stride: number) {
    const i = index(part.bufferView, views.length)
    const view = doc.bufferViews[i]
    check(view.byteStride === undefined || (part === a && view.byteStride === stride))
    const bytes = views[i]
    return new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  }
  function sample(data: DataView, offset: number) {
    switch (a.componentType) {
      case 5120: return Math.max(-1, data.getInt8(offset) / 127)
      case 5121: return data.getUint8(offset) / 255
      case 5122: return Math.max(-1, data.getInt16(offset, true) / 32767)
      case 5123: return data.getUint16(offset, true) / 65535
      default: return data.getFloat32(offset, true)
    }
  }
  if (a.bufferView !== undefined) {
    const data = source(a, width * size)
    const offset = a.byteOffset ?? 0
    for (let i = 0; i < result.length; i++) result[i] = sample(data, offset + i * size)
  } else {
    check((a.byteOffset ?? 0) === 0)
  }
  if (a.sparse !== undefined) {
    const { indices, values, count } = a.sparse
    const step = indices.componentType === 5121 ? 1 : indices.componentType === 5123 ? 2 : 4
    const ids = source(indices, step), data = source(values, width * size)
    check((indices.byteOffset ?? 0) % step === 0 && (values.byteOffset ?? 0) % size === 0)
    let previous = -1
    for (let i = 0; i < count; i++) {
      const offset = (indices.byteOffset ?? 0) + i * step
      const id = step === 1 ? ids.getUint8(offset) : step === 2 ? ids.getUint16(offset, true) : ids.getUint32(offset, true)
      check(id > previous && id < a.count)
      previous = id
      for (let j = 0; j < width; j++) {
        result[id * width + j] = sample(data, (values.byteOffset ?? 0) + (i * width + j) * size)
      }
    }
  }
  check(result.every(Number.isFinite))
  return result
}

// Resolve by glTF node association, not sanitized names (which need not be unique). Keep
// primitive ownership local to each node even when it contains other animated meshes.
function bindings({ scene, parser }: GLTF) {
  const nodes = new Map<number, Object3D>()
  const morphs = new Map<number, (Mesh | Line | Points)[]>()
  function visit(object: Object3D, owner?: number) {
    const ref = parser.associations.get(object)
    if (ref?.nodes !== undefined) {
      owner = ref.nodes
      check(!nodes.has(owner))
      nodes.set(owner, object)
    }
    if (owner !== undefined && ref?.primitives !== undefined &&
        (object instanceof Mesh || object instanceof Line || object instanceof Points) && object.morphTargetInfluences) {
      if (!morphs.has(owner)) morphs.set(owner, [])
      morphs.get(owner)!.push(object)
    }
    for (const child of object.children) visit(child, owner)
  }
  visit(scene)
  return { nodes, morphs }
}

export function prepareAnimations(doc: Definition, views: Uint8Array[], active: SceneNodes) {
  const animations = doc.animations
  if (animations === undefined || (Array.isArray(animations) && !animations.length)) return () => []
  const accessors: Definition[] = doc.accessors
  let samplerCount = 0, trackCount = 0, keyCount = 0, floatCount = 0
  const plans = entries(animations, 256).map((clip, clipIndex) => {
    check(clip.name === undefined || typeof clip.name === 'string')
    check(clip.parameters === undefined)
    const samplers = entries(clip.samplers, 2048)
    limit(samplerCount += samplers.length, 8192)
    const sources = samplers.map(({ input, output, interpolation = 'LINEAR' }) => {
      check(interpolation === 'LINEAR' || interpolation === 'STEP' || interpolation === 'CUBICSPLINE')
      const times = accessors[index(input, accessors.length)]
      const values = accessors[index(output, accessors.length)]
      check(times.type === 'SCALAR' && times.componentType === 5126 && !times.normalized)
      limit(times.count, 100_000)
      const cubic = interpolation === 'CUBICSPLINE'
      check(!cubic || times.count >= 2)
      check(values.type === 'SCALAR' || values.type === 'VEC3' || values.type === 'VEC4')
      check(values.componentType === 5126 ? !values.normalized :
        [5120, 5121, 5122, 5123].includes(values.componentType) && values.normalized === true)
      return { times, values, cubic, interpolation }
    })
    const seen = new Set<string>()
    const channels = entries(clip.channels, 2048).map(({ sampler, target }) => {
      const { times, values, cubic, interpolation } = sources[index(sampler, sources.length)]
      check(target && target.extensions?.KHR_animation_pointer === undefined)
      const node = index(target.node, doc.nodes.length)
      check(active.has(node))
      const path: Path = target.path
      check(path === 'translation' || path === 'rotation' || path === 'scale' || path === 'weights')
      const key = `${node}:${path}`
      check(!seen.has(key))
      seen.add(key)
      const mesh = active.get(node)
      const draws = path === 'weights' ? mesh?.draws : 1
      const width = path === 'weights' ? mesh?.morphs : path === 'rotation' ? 4 : 3
      check(draws && width)
      check(values.type === (path === 'weights' ? 'SCALAR' : path === 'rotation' ? 'VEC4' : 'VEC3'))
      check(path === 'weights' || path === 'rotation' || values.componentType === 5126)
      const samples = times.count * (cubic ? 3 : 1)
      check(values.count === samples * (path === 'weights' ? width : 1))
      // Charge each use of shared samplers AND each primitive before reading or making tracks.
      limit(trackCount += draws, 8192)
      limit(keyCount += times.count * draws, 2_000_000)
      limit(floatCount += samples * width * draws, 8_000_000)
      return { node, path, draws, width, times, values, cubic, interpolation }
    })
    return { name: clip.name || `animation_${clipIndex}`, channels }
  })

  const clips = plans.map(({ name, channels }) => ({
    name,
    channels: channels.map(({ node, path, draws, width, times, values, cubic, interpolation }) => {
      const input = readSamples(doc, views, times, 1)
      for (let i = 0; i < input.length; i++) check(i ? input[i] > input[i - 1] : input[i] >= 0)
      const output = readSamples(doc, views, values, path === 'weights' ? 1 : width)
      if (path === 'rotation') {
        // Allow quantization drift, but never normalize the tangent vectors.
        for (let i = cubic ? 4 : 0; i < output.length; i += cubic ? 12 : 4) {
          const length = Math.hypot(output[i], output[i + 1], output[i + 2], output[i + 3])
          check(Math.abs(length - 1) < 0.02)
          for (let j = 0; j < 4; j++) output[i + j] /= length
        }
      }
      return { node, path, draws, width, input, output, cubic, interpolation }
    })
  }))

  return (result: GLTF) => {
    const { nodes, morphs } = bindings(result)
    return clips.map(({ name, channels }) => {
      const tracks: KeyframeTrack[] = []
      for (const { node, path, draws, width, input, output, cubic, interpolation } of channels) {
        const object = nodes.get(node)
        check(object)
        const targets = path === 'weights' ? morphs.get(node) : [object]
        check(targets?.length === draws)
        const Track = path === 'weights' ? NumberKeyframeTrack : path === 'rotation' ? QuaternionKeyframeTrack : VectorKeyframeTrack
        for (const target of targets) {
          if (path === 'weights') check((target as Mesh).morphTargetInfluences?.length === width)
          const track = new Track(`${target.uuid}.${properties[path]}`, input, output,
            interpolation === 'STEP' ? InterpolateDiscrete : InterpolateLinear)
          if (cubic) applyGltfSpline(track)
          tracks.push(track)
        }
      }
      const clip = new AnimationClip(name, -1, tracks)
      // A one-key pose at t=0 is legal. LoopRepeat must not divide by zero.
      if (clip.duration === 0) clip.duration = 1 / 30
      return clip
    })
  }
}
