import { LoadingManager, TextureLoader, type Object3D } from 'three'
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js'
import { prepareAnimations } from './gltf-animations'
import { check, decode, limit, MAX_BYTES, MAX_FACES, MAX_NODES, MAX_VERTICES, ModelError } from './model-guards'

// JSON is untrusted. Check allocation sizes, indices and resource references before GLTFLoader
// sees it; leave interpretation of materials, transforms, etc. to the format loader.
type Definition = Record<string, any>

function definitions(value: unknown, max = MAX_NODES): Definition[] {
  if (value === undefined) return []
  check(Array.isArray(value))
  limit(value.length, max)
  for (const entry of value) check(entry && typeof entry === 'object' && !Array.isArray(entry))
  return value
}

function integer(n: unknown, min = 0): number {
  check(typeof n === 'number' && Number.isSafeInteger(n) && n >= min)
  return n
}

function readContainer(bytes: ArrayBuffer, binary: boolean) {
  let json = new Uint8Array(bytes)
  let bin: Uint8Array | undefined
  if (binary) {
    const view = new DataView(bytes)
    const u32 = (offset: number) => view.getUint32(offset, true)
    check(bytes.byteLength >= 20 && u32(0) === 0x46546c67 && u32(4) === 2 && u32(8) === bytes.byteLength)
    const size = u32(12)
    const end = 20 + size
    check(u32(16) === 0x4e4f534a && size % 4 === 0 && end <= bytes.byteLength)
    json = json.subarray(20, end)
    if (end !== bytes.byteLength) {
      check(end + 8 <= bytes.byteLength && u32(end + 4) === 0x004e4942)
      check(u32(end) % 4 === 0 && end + 8 + u32(end) === bytes.byteLength)
      bin = new Uint8Array(bytes, end + 8)
    }
  }
  const text = decode(json)
  // Bound even arrays of tiny JSON scalars before JSON.parse, without penalizing base64 payloads.
  let tokens = 0
  for (const _ of text.matchAll(/[[{},:]/g)) limit(++tokens, 1_000_000)
  const doc: Definition = JSON.parse(text)
  return { doc, bin }
}

function inspectJson(value: unknown, sources: Set<Definition>, depth = 0): void {
  if (!value || typeof value !== 'object') return
  limit(depth, 64)
  for (const [key, child] of Object.entries(value)) {
    // Drop user metadata before applying structural checks. A furniture part may
    // legitimately have extras.length; no extras are passed on to GLTFLoader.
    if (key === 'extras') {
      delete (value as Definition).extras
      continue
    }
    check(key !== '__proto__' && key !== 'length')
    if (key === 'name' && typeof child === 'string') limit(child.length, 4096)
    if (typeof child === 'number') check(Number.isFinite(child))
    if (key.toLowerCase() === 'uri') {
      if (!sources.has(value as Definition) || typeof child !== 'string' || !child.startsWith('data:')) {
        throw new ModelError('external')
      }
    }
    if (key === 'EXT_mesh_gpu_instancing') throw new ModelError('complex')
    inspectJson(child, sources, depth + 1)
  }
}

function embedded(uri: string, image: boolean) {
  const comma = uri.indexOf(',')
  if (comma < 0 || comma > 48) throw new ModelError('external')
  const header = uri.slice(0, comma).toLowerCase()
  const allowed = image ? /^data:image\/(png|jpeg|webp);base64$/ : /^data:application\/(octet-stream|gltf-buffer);base64$/
  if (!allowed.test(header)) throw new ModelError('external')
  const raw = atob(uri.slice(comma + 1))
  const data = new Uint8Array(raw.length)
  for (let i = 0; i < raw.length; i++) data[i] = raw.charCodeAt(i)
  return { data, mime: header.slice(5, -7) }
}

// MIME alone is not a boundary. Check the image signature and dimensions before decoding.
export function imagePixels(bytes: Uint8Array, mime: string, maxSide = 8192): number {
  const v = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  let width = 0, height = 0
  if (mime === 'image/png') {
    check(v.getUint32(0) === 0x89504e47 && v.getUint32(4) === 0x0d0a1a0a && v.getUint32(12) === 0x49484452)
    width = v.getUint32(16)
    height = v.getUint32(20)
  } else if (mime === 'image/jpeg') {
    check(v.getUint16(0) === 0xffd8)
    let offset = 2
    while (offset < bytes.length) {
      check(bytes[offset++] === 0xff)
      while (bytes[offset] === 0xff) offset++
      const marker = bytes[offset++]
      const size = v.getUint16(offset)
      check(size >= 2 && offset + size <= bytes.length)
      if (marker >= 0xc0 && marker <= 0xc2) {
        height = v.getUint16(offset + 3)
        width = v.getUint16(offset + 5)
        break
      }
      offset += size
    }
  } else if (mime === 'image/webp') {
    check(v.getUint32(0) === 0x52494646 && v.getUint32(8) === 0x57454250)
    const kind = v.getUint32(12)
    if (kind === 0x56503858) { // VP8X
      check(!(bytes[20] & 2)) // no animation
      width = 1 + (v.getUint32(24, true) & 0xffffff)
      height = 1 + (v.getUint32(26, true) >>> 8)
    } else if (kind === 0x5650384c) { // VP8L
      width = 1 + (v.getUint16(21, true) & 0x3fff)
      height = 1 + ((v.getUint32(21, true) >>> 14) & 0x3fff)
    } else {
      check(kind === 0x56503820)
      width = v.getUint16(26, true) & 0x3fff
      height = v.getUint16(28, true) & 0x3fff
    }
  } else {
    throw new ModelError('external')
  }
  check(width > 0 && height > 0)
  limit(Math.max(width, height), maxSide)
  return width * height
}

function checkWeights(weights: unknown, width: number) {
  if (weights === undefined) return
  check(Array.isArray(weights) && weights.length === width && weights.every(Number.isFinite))
}

function checkGeometry(doc: Definition, views: Uint8Array[]) {
  const accessors = definitions(doc.accessors, 32_768)
  const components: Record<string, number> = { SCALAR: 1, VEC2: 2, VEC3: 3, VEC4: 4, MAT2: 4, MAT3: 9, MAT4: 16 }
  let allocation = 0
  for (const a of accessors) {
    const count = integer(a.count, 1)
    limit(count, MAX_VERTICES)
    const size = [1, 1, 2, 2, 0, 4, 4][integer(a.componentType) - 5120]
    check(typeof a.type === 'string')
    const item = components[a.type] * size
    check(item > 0)
    limit(allocation += item * count, MAX_BYTES * 2)
    const offset = integer(a.byteOffset ?? 0)
    if (a.bufferView !== undefined) {
      const i = integer(a.bufferView)
      const stride = integer(doc.bufferViews[i].byteStride ?? item, item)
      check(stride <= 252 && stride % size === 0 && offset % size === 0)
      if (a.sparse) limit(allocation += (stride - item) * count, MAX_BYTES * 2)
      check(offset + (count - 1) * stride + item <= views[i].length)
    }
    if (a.sparse !== undefined) {
      const sparse = integer(a.sparse.count, 1)
      check(sparse <= count)
      for (const part of [a.sparse.indices, a.sparse.values]) {
        const width = part === a.sparse.values ? item : ({ 5121: 1, 5123: 2, 5125: 4 } as Record<number, number>)[integer(part.componentType)]
        const start = integer(part.byteOffset ?? 0)
        check(start + sparse * width <= views[integer(part.bufferView)].length)
        check(start % (part === a.sparse.values ? size : width) === 0)
      }
    }
  }

  const nodes = definitions(doc.nodes)
  const skins = definitions(doc.skins)
  for (const skin of skins) {
    check(Array.isArray(skin.joints) && skin.joints.length > 0)
    limit(skin.joints.length, 1024)
    if (skin.skeleton !== undefined) check(integer(skin.skeleton) < nodes.length)
    // GLTFLoader marks nodes[joint].isBone even for unused skins. Never allow a property key.
    for (const joint of skin.joints) check(integer(joint) < nodes.length)
    if (skin.inverseBindMatrices !== undefined) {
      const matrices = accessors[integer(skin.inverseBindMatrices)]
      check(matrices.type === 'MAT4' && matrices.componentType === 5126 && !matrices.normalized && matrices.count >= skin.joints.length)
      // Three reads inverse bind matrices as a packed array, not through interleaved accessors.
      const stride = doc.bufferViews?.[matrices.bufferView]?.byteStride
      check(stride === undefined || stride === 64)
    }
  }
  definitions(doc.materials, 4096)
  definitions(doc.textures, 1024)
  definitions(doc.cameras, 256)
  let primitives = 0
  const meshes = definitions(doc.meshes).map((mesh) => {
    const parts = definitions(mesh.primitives)
    limit(primitives += parts.length, MAX_NODES)
    let vertices = 0, faces = 0, elements = 0, morphs = 0
    for (const p of parts) {
      const position = accessors[integer(p.attributes.POSITION)]
      check(position.type === 'VEC3')
      const targets = definitions(p.targets, 64)
      if (p === parts[0]) morphs = targets.length
      check(morphs === targets.length)
      for (const attrs of [p.attributes, ...targets]) {
        limit(Object.keys(attrs).length, 32)
        for (const index of Object.values(attrs)) check(accessors[integer(index)].count === position.count)
      }
      const indices = p.indices === undefined ? undefined : accessors[integer(p.indices)]
      if (p.indices !== undefined) check(indices?.type === 'SCALAR' && [5121, 5123, 5125].includes(indices.componentType))
      const count = indices?.count ?? position.count
      elements += count
      const mode = integer(p.mode ?? 4)
      check(mode <= 6 && (mode !== 4 || count % 3 === 0))
      vertices += position.count * (1 + targets.length)
      faces += mode === 4 ? count / 3 : mode >= 5 ? count - 2 : 0
      check(mode < 5 || count >= 3)
    }
    checkWeights(mesh.weights, morphs)
    return { vertices, faces, elements, draws: parts.length, morphs }
  })
  const parents = new Map<number, number>()
  let draws = 0, vertices = 0, faces = 0, elements = 0, joints = 0
  for (const [index, node] of nodes.entries()) {
    if (node.skin !== undefined) check(node.mesh !== undefined && integer(node.skin) < skins.length)
    if (node.mesh !== undefined) {
      const mesh = meshes[integer(node.mesh)]
      checkWeights(node.weights, mesh.morphs)
      if (node.skin !== undefined) {
        check(mesh.draws > 0)
        limit(joints += skins[node.skin].joints.length * mesh.draws, 100_000)
      }
      limit(draws += mesh.draws, MAX_NODES)
      limit(elements += mesh.elements, MAX_FACES * 3)
      limit(vertices += mesh.vertices, MAX_VERTICES)
      limit(faces += mesh.faces, MAX_FACES)
    }
    if (node.children === undefined) continue
    check(Array.isArray(node.children))
    for (const child of node.children) {
      check(integer(child) < nodes.length && !parents.has(child))
      parents.set(child, index)
    }
  }
  // GLTFLoader recursively resolves child promises. Cycles can leave parseAsync pending forever.
  for (let i = 0; i < nodes.length; i++) {
    let depth = 0
    for (let j = i; parents.has(j); j = parents.get(j)!) {
      check(parents.get(j) !== i)
      limit(++depth, 128)
    }
  }
  const scene = definitions(doc.scenes)[integer(doc.scene ?? 0)]
  check(Array.isArray(scene.nodes) && scene.nodes.length <= nodes.length && new Set(scene.nodes).size === scene.nodes.length)
  for (const root of scene.nodes) check(integer(root) < nodes.length && !parents.has(root))
  // Only roots of the selected scene and their descendants can be animated.
  const active = new Map<number, { draws: number, morphs: number } | undefined>()
  const pending: number[] = scene.nodes.slice()
  while (pending.length) {
    const index = pending.pop()!
    const node = nodes[index]
    active.set(index, node.mesh === undefined ? undefined : meshes[node.mesh])
    for (const child of node.children ?? []) pending.push(child)
  }
  for (const index of active.keys()) {
    const skin = nodes[index].skin
    if (skin !== undefined) {
      for (const joint of skins[integer(skin)].joints) check(active.has(joint))
    }
  }
  doc.scenes = [scene]
  doc.scene = 0
  return active
}

export async function loadEmbeddedGltf(bytes: ArrayBuffer, binary: boolean): Promise<Object3D> {
  const { doc, bin } = readContainer(bytes, binary)
  const buffers = definitions(doc.buffers, 256)
  const images = definitions(doc.images, 128)
  inspectJson(doc, new Set([...buffers, ...images]))
  check(doc.asset?.version === '2.0')
  const data = buffers.map((buffer, index) => {
    const size = integer(buffer.byteLength, 1)
    limit(size, MAX_BYTES)
    if (buffer.uri === undefined) {
      check(index === 0 && bin && size <= bin.length && bin.length - size < 4)
      return bin.subarray(0, size)
    }
    const { data } = embedded(buffer.uri, false)
    check(data.length === size)
    delete buffer.uri
    return data
  })
  let total = 0
  const views = definitions(doc.bufferViews, 32_768).map((view) => {
    const buffer = data[integer(view.buffer)]
    const start = integer(view.byteOffset ?? 0)
    const size = integer(view.byteLength, 1)
    limit(total += size, MAX_BYTES * 2)
    check(start + size <= buffer.length)
    return buffer.subarray(start, start + size)
  })
  const active = checkGeometry(doc, views)
  const bindAnimations = prepareAnimations(doc, views, active)
  // Never let the generic loader resolve user-supplied animation paths or legacy parameters.
  delete doc.animations

  const manager = new LoadingManager()
  // Embedded images use img-src. ImageBitmapLoader would fetch each blob URL,
  // which is forbidden by the desktop connect-src policy. Keep the URL allowlist.
  manager.addHandler(/^blob:/, new TextureLoader(manager))
  const allowed = new Set<string>()
  let blocked = false
  let failed = false
  manager.setURLModifier((url) => {
    if (allowed.has(url)) return url
    blocked = true
    throw new ModelError('external')
  })
  manager.onError = () => { failed = true }
  try {
    // Materialize images ourselves: even blob: URLs are untrusted unless created here.
    let pixels = 0
    for (const image of images) {
      check((image.uri === undefined) !== (image.bufferView === undefined))
      const source = image.uri === undefined
        ? { data: views[integer(image.bufferView)], mime: image.mimeType }
        : embedded(image.uri, true)
      check(image.mimeType === undefined || image.mimeType === source.mime)
      limit(total += source.data.length, MAX_BYTES * 2)
      limit(pixels += imagePixels(source.data, source.mime), 32 * 1024 * 1024)
      const url = URL.createObjectURL(new Blob([source.data.slice()], { type: source.mime }))
      allowed.add(url)
      delete image.bufferView
      image.mimeType = source.mime
      image.uri = url
    }
    const loader = new GLTFLoader(manager)
    loader.register(() => ({
      name: 'DESIGN_embedded_views',
      loadBufferView: async (index) => views[integer(index)].slice().buffer
    }))
    const result = await loader.parseAsync(JSON.stringify(doc), '')
    check(!blocked && !failed && result.scene)
    result.scene.animations = bindAnimations(result)
    return result.scene
  } catch (error) {
    if (blocked) throw new ModelError('external')
    throw error
  } finally {
    for (const url of allowed) URL.revokeObjectURL(url)
  }
}
