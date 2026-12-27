import type { Design3dScene } from '@shared/design-3d'
import * as THREE from 'three'

export type ModelView = 'reset' | 'front' | 'top'

export function buildPrimitives(objects: NonNullable<Design3dScene['objects']>): THREE.Group {
  const root = new THREE.Group()
  const geometries = new Map<string, THREE.BufferGeometry>()
  const materials = new Map<string, THREE.MeshStandardMaterial>()
  for (const object of objects) {
    let geometry = geometries.get(object.shape)
    if (!geometry) {
      // Unit bounds on all three axes; the cylinder's longitudinal axis is Y.
      switch (object.shape) {
        case 'cylinder': geometry = new THREE.CylinderGeometry(0.5, 0.5, 1, 48); break
        case 'cone': geometry = new THREE.ConeGeometry(0.5, 1, 64); break
        case 'torus': geometry = new THREE.TorusGeometry(0.4, 0.1, 24, 64).rotateX(-Math.PI / 2).scale(1, 5, 1); break
        case 'sphere': geometry = new THREE.SphereGeometry(0.5, 48, 32); break
        default: geometry = new THREE.BoxGeometry()
      }
      geometries.set(object.shape, geometry)
    }
    const { color, roughness = 0.68, metalness = 0 } = object
    const materialKey = `${color}:${roughness}:${metalness}`
    let material = materials.get(materialKey)
    if (!material) {
      material = new THREE.MeshStandardMaterial({ color, roughness, metalness })
      materials.set(materialKey, material)
    }
    const mesh = new THREE.Mesh(geometry, material)
    mesh.name = object.name ?? ''
    mesh.scale.fromArray(object.size)
    mesh.position.fromArray(object.position)
    if (object.rotation) {
      const [x, y, z] = object.rotation.map(THREE.MathUtils.degToRad)
      mesh.rotation.set(x, y, z, 'XYZ')
    }
    root.add(mesh)
  }
  return root
}

export function disposeModel(root: THREE.Object3D): void {
  const resources = new Set<{ dispose(): void }>()
  const bitmaps = new Set<ImageBitmap>()
  root.traverse((node) => {
    if (node instanceof THREE.InstancedMesh) resources.add(node)
    if (node instanceof THREE.SkinnedMesh) resources.add(node.skeleton)
    if (!('geometry' in node && node.geometry instanceof THREE.BufferGeometry)) return
    resources.add(node.geometry)
    if (!('material' in node)) return
    for (const material of Array.isArray(node.material) ? node.material : [node.material]) {
      if (!(material instanceof THREE.Material) || resources.has(material)) continue
      resources.add(material)
      for (const texture of Object.values(material)) {
        if (!(texture instanceof THREE.Texture)) continue
        resources.add(texture)
        if (typeof ImageBitmap !== 'undefined' && texture.image instanceof ImageBitmap) {
          bitmaps.add(texture.image)
        }
      }
    }
  })
  resources.forEach((resource) => resource.dispose())
  bitmaps.forEach((bitmap) => bitmap.close())
}

// Center a wrapper, not the source object: imported nodes can have their own matrices.
export function centerModel(wrapper: THREE.Group): THREE.Vector3 {
  const bounds = new THREE.Box3().setFromObject(wrapper)
  const half = bounds.getSize(new THREE.Vector3()).multiplyScalar(0.5)
  if (!(half.lengthSq() > 0 && Number.isFinite(half.lengthSq()))) throw new Error('Invalid bounds')
  bounds.getCenter(wrapper.position).negate()
  return half
}

// Box3.setFromObject includes invisible children. Neither deleted parts nor a
// hidden accessory should affect framing or the editor's selection outline.
export function visibleModelBounds(root: THREE.Object3D, bounds = new THREE.Box3()): THREE.Box3 {
  root.updateWorldMatrix(true, true)
  bounds.makeEmpty()
  const box = new THREE.Box3()
  root.traverseVisible(object => {
    if (!(object instanceof THREE.Mesh || object instanceof THREE.Line || object instanceof THREE.Points)) return
    const source = object instanceof THREE.SkinnedMesh ? object : object.geometry
    if (object instanceof THREE.SkinnedMesh || !source.boundingBox) source.computeBoundingBox()
    if (source.boundingBox) bounds.union(box.copy(source.boundingBox).applyMatrix4(object.matrixWorld))
  })
  return bounds
}

export function frameModel(camera: THREE.PerspectiveCamera, half: THREE.Vector3, view: ModelView): number {
  // A very small +Z component keeps OrbitControls away from the Y-up singularity.
  const direction = view === 'top' ? new THREE.Vector3(0, 1, 0.00001)
    : view === 'front' ? new THREE.Vector3(0, 0, 1) : new THREE.Vector3(1, 0.75, 1.35)
  direction.normalize()
  const right = new THREE.Vector3().crossVectors(camera.up, direction).normalize()
  const up = new THREE.Vector3().crossVectors(direction, right)
  const tanY = Math.tan(THREE.MathUtils.degToRad(camera.fov / 2))
  const tanX = tanY * camera.aspect
  const radius = half.length()
  // Solve both perspective inequalities at every corner. A bounding sphere alone
  // leaves long, thin models tiny in a wide or tall preview.
  let distance = radius * 1.1
  const corner = new THREE.Vector3()
  for (let i = 0; i < 8; i++) {
    corner.set(i & 1 ? half.x : -half.x, i & 2 ? half.y : -half.y, i & 4 ? half.z : -half.z)
    const projected = Math.max(Math.abs(corner.dot(right)) / tanX, Math.abs(corner.dot(up)) / tanY)
    distance = Math.max(distance, corner.dot(direction) + 1.25 * projected)
  }
  camera.near = Math.max(radius * 0.001, distance / 10000)
  camera.far = distance * 50
  camera.position.copy(direction).multiplyScalar(distance)
  camera.lookAt(0, 0, 0)
  camera.updateProjectionMatrix()
  return distance
}
