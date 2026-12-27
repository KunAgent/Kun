import * as THREE from 'three'
import { OBJLoader } from 'three/addons/loaders/OBJLoader.js'
import { STLLoader } from 'three/addons/loaders/STLLoader.js'
import { loadEmbeddedGltf } from './embedded-gltf'
import { check, decode, limit, MAX_BYTES, MAX_FACES, MAX_NODES, MAX_VERTICES, ModelError } from './model-guards'

function parseObj(bytes: ArrayBuffer): THREE.Group {
  // Don't pass material directives (or line continuations that can synthesize them) to OBJLoader.
  const text = decode(bytes).replace(/\\\r?\n/g, '')
  const lines: string[] = []
  let positions = 0
  let objects = 0
  let expanded = 0
  for (const [raw] of text.matchAll(/[^\r\n]+/g)) {
    const line = raw.split('#', 1)[0].trim()
    if (!line) continue
    limit(line.length, 64 * 1024)
    const [tag, ...args] = line.split(/\s+/)
    if (tag === 'v' || tag === 'vn' || tag === 'vt') {
      if (tag === 'v') limit(++positions, MAX_VERTICES)
      check(args.length >= (tag === 'vt' ? 2 : 3) && args.every((s) => Number.isFinite(Math.fround(Number(s)))))
    } else if (tag === 'f' || tag === 'l' || tag === 'p') {
      check(args.length >= (tag === 'f' ? 3 : tag === 'l' ? 2 : 1))
      for (const arg of args) {
        check(/^-?\d+(?:\/(?:-?\d+)?(?:\/-?\d+)?)?$/.test(arg))
        const index = Number(arg.split('/', 1)[0])
        check(Number.isInteger(index) && index !== 0 && Math.abs(index) <= positions)
      }
      expanded += tag === 'f' ? (args.length - 2) * 3 : args.length
      // OBJLoader expands polygons into several JS number arrays before conversion to Float32.
      limit(expanded, 1_500_000)
    } else if (tag === 'g' || tag === 'o') {
      limit(++objects, MAX_NODES)
    } else if (tag !== 's') {
      continue
    }
    lines.push([tag, ...args].join(' '))
    limit(lines.length, MAX_VERTICES)
  }
  check(expanded > 0)
  return new OBJLoader().parse(lines.join('\n'))
}

function parseStl(bytes: ArrayBuffer): THREE.Mesh {
  check(bytes.byteLength >= 84)
  const count = new DataView(bytes).getUint32(80, true)
  let faces = 0
  if (84 + count * 50 === bytes.byteLength) {
    limit(count, MAX_FACES)
    faces = count
  } else {
    // STLLoader falls back to binary for *any* unrecognized prefix and allocates from count.
    const prefix = new Uint8Array(bytes, 0, 8)
    check(decode(prefix.subarray(0, prefix[0] === 0xef ? 8 : 5)) === 'solid')
    const text = decode(bytes)
    let solids = 0
    let inSolid = false
    let vertices = -1
    for (const [raw] of text.matchAll(/[^\r\n]+/g)) {
      limit(raw.length, 4096)
      const line = raw.trim()
      if (!line) continue
      const [tag, ...args] = line.split(/\s+/)
      if (tag === 'solid' || tag === 'endsolid') {
        check(vertices === -1 && inSolid === (tag === 'endsolid'))
        inSolid = !inSolid
        if (inSolid) limit(++solids, MAX_NODES)
      } else if (tag === 'facet') {
        check(inSolid && vertices === -1 && args[0] === 'normal' && args.length === 4)
        check(args.slice(1).every((s) => Number.isFinite(Math.fround(Number(s)))))
        limit(++faces, MAX_FACES)
        vertices = 0
      } else if (tag === 'vertex') {
        check(vertices >= 0 && ++vertices <= 3 && args.length === 3)
        check(args.every((s) => Number.isFinite(Math.fround(Number(s)))))
      } else if (tag === 'endfacet') {
        check(vertices === 3)
        vertices = -1
      } else {
        check(/^outer\s+loop$/.test(line) || line === 'endloop')
      }
    }
    check(!inSolid && faces > 0 && vertices === -1)
  }
  const geometry = new STLLoader().parse(bytes)
  check(geometry.getAttribute('position').count === faces * 3)
  return new THREE.Mesh(geometry, new THREE.MeshStandardMaterial({ side: THREE.DoubleSide }))
}

function validateScene(root: THREE.Object3D): void {
  root.updateMatrixWorld(true)
  let vertices = 0
  let faces = 0
  let nodes = 0
  let drawable = false
  const a = new THREE.Vector3(), b = new THREE.Vector3(), c = new THREE.Vector3()
  root.traverse((object) => {
    limit(++nodes, MAX_NODES)
    check(object.matrixWorld.elements.every(Number.isFinite))
    if (!(object instanceof THREE.Mesh || object instanceof THREE.Line || object instanceof THREE.Points)) return
    const geometry: THREE.BufferGeometry = object.geometry
    const position = geometry.getAttribute('position')
    check(position?.itemSize === 3 && position.count > 0)
    limit(vertices += position.count, MAX_VERTICES)
    const index = geometry.index
    const count = index?.count ?? position.count
    check(count > 0)
    if (index) {
      check(index.itemSize === 1 && !index.normalized)
      for (let i = 0; i < count; i++) {
        const value = index.getX(i)
        check(Number.isInteger(value) && value >= 0 && value < position.count)
      }
    }
    for (const attribute of Object.values(geometry.attributes)) {
      if (!(attribute.array instanceof Float32Array)) continue
      for (let i = 0; i < attribute.array.length; i++) check(Number.isFinite(attribute.array[i]))
    }
    // Recompute instead of trusting accessor min/max from an untrusted glTF.
    geometry.computeBoundingBox()
    geometry.computeBoundingSphere()
    check(Number.isFinite(geometry.boundingSphere?.radius))
    if (object instanceof THREE.Mesh) {
      check(count % 3 === 0)
      limit(faces += count / 3, MAX_FACES)
      for (let i = 0; !drawable && i < count; i += 3) {
        a.fromBufferAttribute(position, index ? index.getX(i) : i).applyMatrix4(object.matrixWorld)
        b.fromBufferAttribute(position, index ? index.getX(i + 1) : i + 1).applyMatrix4(object.matrixWorld)
        c.fromBufferAttribute(position, index ? index.getX(i + 2) : i + 2).applyMatrix4(object.matrixWorld)
        const area = b.sub(a).cross(c.sub(a)).lengthSq()
        drawable = Number.isFinite(area) && area > 0
      }
    } else {
      drawable ||= object instanceof THREE.Points || (count > 1 && geometry.boundingSphere!.radius > 0)
    }
  })
  check(drawable)
}

export async function loadDesignModel(bytes: ArrayBuffer, path: string): Promise<THREE.Object3D> {
  try {
    limit(bytes.byteLength, MAX_BYTES)
    check(bytes.byteLength > 0)
    const format = /\.(glb|gltf|obj|stl)$/i.exec(path)?.[1].toLowerCase()
    check(format)
    const root = format === 'obj' ? parseObj(bytes)
      : format === 'stl' ? parseStl(bytes)
        : await loadEmbeddedGltf(bytes, format === 'glb')
    validateScene(root)
    return root
  } catch (error) {
    if (error instanceof ModelError) throw error
    throw new ModelError('invalid')
  }
}
