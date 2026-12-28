import * as T from 'three'
import type { ModelEditPlan, ModelEditRequest } from '@shared/design-model-assistant'
import { check, limit, MAX_FACES, MAX_NODES, MAX_VERTICES } from '../../../design/model-3d/model-guards'

export type Edit = ModelEditPlan['edits'][number]
export type Part = { id: number; object: T.Object3D; depth: number; name: string }
export type Change = { undo(): void; redo(): void }
export type Transform = ReturnType<typeof transform>
export function transform(o: T.Object3D) {
  return { position: o.position.clone(), quaternion: o.quaternion.clone(), scale: o.scale.clone() }
}
export function restore(o: T.Object3D, value: Transform) {
  o.position.copy(value.position)
  o.quaternion.copy(value.quaternion)
  o.scale.copy(value.scale)
  o.updateMatrix()
}
export function validTransform(value: Transform) {
  const bounded = (n: number) => Number.isFinite(n) && Math.abs(n) <= 1e6
  return value.position.toArray().every(bounded) && value.quaternion.toArray().every(bounded) &&
    value.scale.toArray().every(n => bounded(n) && Math.abs(n) >= 1e-6)
}
export function materials(o: T.Object3D): T.Material[] {
  if (!(o instanceof T.Mesh || o instanceof T.Line || o instanceof T.Points)) return []
  return Array.isArray(o.material) ? o.material : [o.material]
}
export function materialValues(mat: T.Material | undefined) {
  if (!mat) return {}
  const color = 'color' in mat && mat.color instanceof T.Color ? `#${mat.color.getHexString()}` : undefined
  const pbr = mat instanceof T.MeshStandardMaterial ? { roughness: mat.roughness, metalness: mat.metalness } : {}
  return { color, opacity: mat.opacity, ...pbr }
}
export function describe(part: Part, slot = 0): ModelEditRequest['parts'][number] {
  const { object: o, name, id } = part
  return {
    id, name, position: o.position.toArray(), scale: o.scale.toArray(), visible: o.visible,
    rotation: [o.rotation.x, o.rotation.y, o.rotation.z].map(T.MathUtils.radToDeg),
    ...materialValues(materials(o)[slot])
  }
}
export function isVisible(o: T.Object3D) {
  for (let p: T.Object3D | null = o; p; p = p.parent) if (!p.visible) return false
  return true
}
export function inspectParts(root: T.Object3D, removed?: ReadonlySet<T.Object3D>) {
  const parts: Part[] = []
  const unique = new Set<T.Material>()
  let vertices = 0, faces = 0, bones = 0
  function visit(object: T.Object3D, depth: number) {
    if (removed?.has(object)) return
    if (object instanceof T.Bone) bones++
    if (object instanceof T.Mesh || object instanceof T.Line || object instanceof T.Points) {
      const geometry = object.geometry as T.BufferGeometry
      const count = geometry.getAttribute('position').count
      vertices += count
      if (object instanceof T.Mesh) faces += (geometry.index?.count ?? count) / 3
      materials(object).forEach(m => unique.add(m))
    }
    const id = parts.length
    const name = (typeof object.name === 'string' && object.name.trim().slice(0, 80)) || `${object.type} ${id + 1}`
    parts.push({ object, id, name, depth })
    object.children.forEach(child => visit(child, depth + 1))
  }
  if (root instanceof T.Group) root.children.forEach(child => visit(child, 0))
  else visit(root, 0)
  check(parts.some(part => materials(part.object).length > 0))
  limit(parts.length + (root instanceof T.Group ? 1 : 0), MAX_NODES)
  limit(vertices, MAX_VERTICES)
  limit(faces, MAX_FACES)
  return { parts, vertices, faces, bones, materials: unique.size }
}

// Copy on write, including a single slot in a multi-material mesh. Geometry and
// existing texture sources remain shared; never recolour another instance.
function paint(source: T.Material, edit: Edit, texture?: T.Texture) {
  const mat = source.clone()
  for (const key of ['metalness', 'roughness', 'opacity'] as const) {
    const n = edit[key]
    if (n === undefined) continue
    check(Number.isFinite(n) && n >= 0 && n <= 1)
    if (key === 'opacity') {
      mat.opacity = n
      mat.transparent = n < 1 || source.transparent
      if (n < 1) mat.alphaTest = 0
    } else {
      check(mat instanceof T.MeshStandardMaterial)
      mat[key] = n
    }
  }
  if (edit.color !== undefined) {
    check('color' in mat && mat.color instanceof T.Color && /^#[a-f\d]{6}$/i.test(edit.color))
    mat.color.set(edit.color)
  }
  if (texture) {
    check('map' in mat)
    mat.map = texture
  }
  return mat
}

export function planChange(parts: Part[], edits: Edit[], slot = 0, texture?: T.Texture): Change {
  const seen = new Set<number>()
  const operations = edits.map(edit => {
    check(Number.isInteger(edit.id) && parts[edit.id] && !seen.has(edit.id))
    seen.add(edit.id)
    const o = parts[edit.id].object
    const before = transform(o), after = transform(o)
    const visible = o.visible
    check(edit.visible === undefined || typeof edit.visible === 'boolean')
    for (const vector of [edit.position, edit.rotation, edit.scale]) {
      if (vector !== undefined) check(vector.length === 3 && vector.every(Number.isFinite))
    }
    if (edit.position) after.position.fromArray(edit.position)
    if (edit.scale) after.scale.fromArray(edit.scale)
    if (edit.rotation) {
      const [x, y, z] = edit.rotation.map(T.MathUtils.degToRad)
      after.quaternion.setFromEuler(new T.Euler(x, y, z))
    }
    if (edit.position || edit.scale || edit.rotation) check(validTransform(after))
    let setMaterial: ((next: boolean) => void) | undefined
    if (texture || [edit.color, edit.opacity, edit.metalness, edit.roughness].some(v => v !== undefined)) {
      check(o instanceof T.Mesh || o instanceof T.Line || o instanceof T.Points)
      const original = o.material
      const list = materials(o).slice()
      check(list[slot])
      list[slot] = paint(list[slot], edit, texture)
      const replacement = Array.isArray(original) ? list : list[0]
      setMaterial = next => {
        // Releasing renderer programs is safe even for shared materials:
        // Three re-uploads on demand, and textures are separately owned.
        materials(o)[slot].dispose()
        o.material = next ? replacement : original
      }
    }
    return (next: boolean) => {
      restore(o, next ? after : before)
      o.visible = next ? edit.visible ?? visible : visible
      setMaterial?.(next)
    }
  })
  return { undo: () => operations.forEach(op => op(false)), redo: () => operations.forEach(op => op(true)) }
}
