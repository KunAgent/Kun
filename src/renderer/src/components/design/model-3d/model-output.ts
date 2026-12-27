import * as T from 'three'
import { loadDesignModel } from '../../../design/model-3d/load-model'
import { imagePixels } from '../../../design/model-3d/embedded-gltf'
import { check, limit, MAX_BYTES } from '../../../design/model-3d/model-guards'
import { disposeModel } from './model-scene'

export async function readBaseColor(file: File, previous: T.Texture | null, remainingPixels: number) {
  limit(file.size, 8 * 1024 * 1024)
  const data = new Uint8Array(await file.arrayBuffer())
  limit(imagePixels(data, file.type, 4096), remainingPixels)
  const url = URL.createObjectURL(new Blob([data], { type: file.type }))
  try {
    const image = new Image()
    image.src = url
    await image.decode()
    limit(Math.max(image.width, image.height), 4096)
    const pixels = image.width * image.height
    limit(pixels, remainingPixels)
    const map = new T.Texture(image)
    map.colorSpace = T.SRGBColorSpace
    map.flipY = previous?.flipY ?? false
    if (previous) {
      map.channel = previous.channel
      map.wrapS = previous.wrapS
      map.wrapT = previous.wrapT
      map.offset.copy(previous.offset)
      map.repeat.copy(previous.repeat)
      map.rotation = previous.rotation
    }
    map.needsUpdate = true
    return { map, pixels }
  } finally { URL.revokeObjectURL(url) }
}

// Export just the asset, not the centering wrapper, lights, camera or selection.
// Use a scene facade: reparenting live nodes would mutate the editor during async IO.
export async function encodeModel(root: T.Object3D): Promise<ArrayBuffer> {
  const { GLTFExporter } = await import('three/addons/exporters/GLTFExporter.js')
  const scene = new T.Scene()
  if (root instanceof T.Group) {
    scene.name = root.name
    scene.children.push(...root.children)
  } else scene.children.push(root)
  const visible = new Set<string>()
  const skins: T.SkinnedMesh[] = []
  let draws = 0
  scene.traverseVisible(o => {
    visible.add(o.uuid)
    if (o instanceof T.Mesh || o instanceof T.Line || o instanceof T.Points) draws++
    if (o instanceof T.SkinnedMesh) skins.push(o)
  })
  check(draws > 0 && skins.every(mesh => mesh.skeleton.bones.every(b => visible.has(b.uuid))))
  // The guarded importer binds tracks to UUIDs (not user-defined node names).
  // A hidden subtree is omitted, including any tracks that only address it.
  const animations: T.AnimationClip[] = []
  for (const clip of root.animations) {
    const tracks = clip.tracks.filter(t => visible.has(T.PropertyBinding.parseTrackName(t.name).nodeName))
    if (tracks.length) animations.push(new T.AnimationClip(clip.name, clip.duration, tracks))
  }
  const bytes = await new GLTFExporter().parseAsync(scene, { binary: true, onlyVisible: true, trs: true, animations })
  check(bytes instanceof ArrayBuffer)
  limit(bytes.byteLength, MAX_BYTES)
  // Reopen the exact bytes with the same guardrails as import, before any write.
  const test = await loadDesignModel(bytes, 'edited.glb')
  try {
    check(test.animations.length === animations.length && test.animations.every((c, i) => c.tracks.length === animations[i].tracks.length))
    let reopenedSkins = 0
    test.traverse(o => { if (o instanceof T.SkinnedMesh) reopenedSkins++ })
    check(reopenedSkins === skins.length)
  } finally { disposeModel(test) }
  return bytes
}
