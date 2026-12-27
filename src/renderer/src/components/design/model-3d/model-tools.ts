import { Box3, Box3Helper, Raycaster, SkeletonHelper, Vector2 } from 'three'
import { TransformControls, type TransformControlsMode } from 'three/addons/controls/TransformControls.js'
import { isVisible, materials, restore, transform, type Transform } from './model-edits'
import { visibleModelBounds } from './model-scene'
import type { ModelRuntime } from './model-viewer'
import type { ModelSession } from './model-session'

export type Tool = 'select' | TransformControlsMode

// Only the editor installs these handlers. Neither picking nor a gizmo should
// ever affect passive board previews or the exported model hierarchy.
export function attachModelTools(runtime: ModelRuntime, session: ModelSession) {
  const { camera, controls, canvas, requestRender, scene, root } = runtime
  const gizmo = new TransformControls(camera, canvas)
  const outline = new Box3Helper(new Box3(), 0x2684ff)
  for (const mat of materials(outline)) mat.depthTest = false
  outline.renderOrder = 1000
  const bones = session.info.bones ? new SkeletonHelper(root) : null
  if (bones) { bones.visible = false; scene.add(bones) }
  scene.add(gizmo.getHelper(), outline)
  // Solid and wireframe override only the asset, not the handles or skeleton.
  for (const helper of [gizmo.getHelper(), outline, bones]) {
    helper?.traverse(node => {
      for (const mat of materials(node)) mat.allowOverride = false
    })
  }
  gizmo.setSize(0.78)
  // Let the gizmo claim a handle before OrbitControls tests its enabled flag.
  controls.connect(canvas)
  controls.listenToKeyEvents(canvas)
  let mode: Tool = 'select'
  let enabled = true
  let down: PointerEvent | undefined
  let before: Transform | undefined
  function updateOutline() {
    const object = session.part.object
    outline.visible = enabled && isVisible(object) && !visibleModelBounds(object, outline.box).isEmpty()
  }
  function sync() {
    const object = session.part.object
    updateOutline()
    gizmo.enabled = enabled && mode !== 'select' && isVisible(object)
    if (gizmo.enabled && mode !== 'select') {
      gizmo.setMode(mode)
      gizmo.attach(object)
    } else gizmo.detach()
    requestRender()
  }
  function cancel() {
    down = undefined
    if (before && gizmo.object) restore(gizmo.object, before)
    before = undefined
    gizmo.pointerUp(null)
    controls.enabled = true
    sync()
  }
  function start(e: PointerEvent) {
    down = enabled && !gizmo.dragging && e.button === 0 && e.isPrimary ? e : undefined
  }
  function pick(e: PointerEvent) {
    const initial = down
    down = undefined
    if (!initial || e.pointerId !== initial.pointerId || !enabled ||
      Math.hypot(e.clientX - initial.clientX, e.clientY - initial.clientY) > 4) return
    const rect = canvas.getBoundingClientRect()
    const ray = new Raycaster()
    ray.setFromCamera(new Vector2((e.clientX - rect.left) / rect.width * 2 - 1,
      1 - (e.clientY - rect.top) / rect.height * 2), camera)
    const hit = ray.intersectObject(root, true).find(result => isVisible(result.object))
    if (!hit) return
    const part = session.info.parts.find(item => item.object === hit.object)
    if (part) session.select(part.id, hit.face?.materialIndex ?? 0)
  }
  gizmo.addEventListener('change', requestRender)
  gizmo.addEventListener('mouseDown', () => {
    before = transform(session.part.object)
    controls.enabled = false
  })
  gizmo.addEventListener('objectChange', updateOutline)
  gizmo.addEventListener('mouseUp', () => {
    controls.enabled = true
    if (before) session.recordDrag(before)
    before = undefined
  })
  canvas.addEventListener('pointerdown', start)
  canvas.addEventListener('pointerup', pick)
  canvas.addEventListener('pointercancel', cancel)
  const unsubscribe = session.subscribe(sync)
  sync()
  return {
    configure(next: Tool, active: boolean, showBones: boolean) {
      if (before) cancel()
      mode = next
      enabled = active
      if (bones) bones.visible = showBones
      sync()
    },
    dispose() {
      unsubscribe()
      controls.enabled = true
      canvas.removeEventListener('pointerdown', start)
      canvas.removeEventListener('pointerup', pick)
      canvas.removeEventListener('pointercancel', cancel)
      scene.remove(gizmo.getHelper(), outline)
      gizmo.dispose()
      canvas.style.touchAction = 'none'
      outline.dispose()
      if (bones) { scene.remove(bones); bones.dispose() }
      requestRender()
    }
  }
}
