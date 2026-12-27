import * as THREE from 'three'
import { describe, expect, it, vi } from 'vitest'
import { buildPrimitives, centerModel, disposeModel, frameModel } from './model-scene'

describe('design model primitives', () => {
  it.each(['box', 'cylinder', 'sphere', 'cone', 'torus'] as const)('uses full XYZ extents and center for %s', (shape) => {
    const root = buildPrimitives([{
      shape, size: [2, 5, 3], position: [10, -2, 4], name: 'part', color: '#3471ea'
    }])
    const bounds = new THREE.Box3().setFromObject(root)
    expect(bounds.getCenter(new THREE.Vector3()).toArray()).toEqual([10, -2, 4])
    expect(bounds.getSize(new THREE.Vector3()).toArray()).toEqual([2, 5, 3])
    const mesh = root.children[0] as THREE.Mesh<THREE.BufferGeometry, THREE.MeshStandardMaterial>
    expect(mesh.name).toBe('part')
    expect(mesh.material.color.getHexString()).toBe('3471ea')
    if (shape === 'cylinder') expect(mesh.geometry).toBeInstanceOf(THREE.CylinderGeometry)
    if (shape === 'sphere') expect(mesh.geometry).toBeInstanceOf(THREE.SphereGeometry)
    if (shape === 'cone') expect(mesh.geometry).toBeInstanceOf(THREE.ConeGeometry)
    if (shape === 'torus') expect(mesh.geometry).toBeInstanceOf(THREE.TorusGeometry)
    disposeModel(root)
  })

  it('rotates locally in XYZ degrees and centers without altering source coordinates', () => {
    const source = buildPrimitives([{
      shape: 'box', size: [1, 2, 3], position: [5, 7, 9], color: '#ff00ff', rotation: [90, 30, -60]
    }])
    const wrapper = new THREE.Group().add(source)
    centerModel(wrapper)
    expect(new THREE.Box3().setFromObject(wrapper).getCenter(new THREE.Vector3()).length()).toBeCloseTo(0)
    expect(source.children[0].position.toArray()).toEqual([5, 7, 9])
    const rotation = source.children[0].rotation
    expect(rotation.order).toBe('XYZ')
    expect(rotation.x).toBeCloseTo(Math.PI / 2)
    expect(rotation.y).toBeCloseTo(Math.PI / 6)
    expect(rotation.z).toBeCloseTo(-Math.PI / 3)
    disposeModel(wrapper)
  })

  it('rejects empty or nonfinite imported bounds', () => {
    expect(() => centerModel(new THREE.Group())).toThrow()
    const root = new THREE.Group().add(new THREE.Mesh(new THREE.BoxGeometry()))
    root.children[0].position.x = NaN
    expect(() => centerModel(root)).toThrow()
    disposeModel(root)
  })
})

describe('perspective framing', () => {
  it.each(['reset', 'front', 'top'] as const)('fits all corners in %s with room at the edges', (view) => {
    for (const aspect of [0.15, 1, 4.5]) {
      const camera = new THREE.PerspectiveCamera(38, aspect)
      for (const size of [0.0001, 1, 1e5]) {
        const half = new THREE.Vector3(9, 0.4, 2).multiplyScalar(size)
        frameModel(camera, half, view)
        camera.updateMatrixWorld()
        for (const x of [-half.x, half.x]) {
          for (const y of [-half.y, half.y]) {
            for (const z of [-half.z, half.z]) {
              const point = new THREE.Vector3(x, y, z).project(camera)
              expect(Math.abs(point.x)).toBeLessThan(0.81)
              expect(Math.abs(point.y)).toBeLessThan(0.81)
              expect(Math.abs(point.z)).toBeLessThan(1)
            }
          }
        }
        if (view === 'front') expect(camera.position.clone().normalize().z).toBeCloseTo(1)
        if (view === 'top') expect(camera.position.clone().normalize().y).toBeCloseTo(1)
      }
    }
  })
})

it('releases shared geometry, materials, maps and instance buffers once', () => {
  const geometry = new THREE.BoxGeometry()
  const map = new THREE.Texture()
  const a = new THREE.MeshStandardMaterial({ map, roughnessMap: map })
  const b = new THREE.MeshBasicMaterial({ map })
  const instances = new THREE.InstancedMesh(geometry, a, 2)
  const root = new THREE.Group().add(instances, new THREE.Mesh(geometry, [a, b]))
  const disposals = [geometry, map, a, b, instances].map((resource) => vi.spyOn(resource, 'dispose'))
  disposeModel(root)
  for (const dispose of disposals) expect(dispose).toHaveBeenCalledTimes(1)
})
