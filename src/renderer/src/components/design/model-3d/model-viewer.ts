import type { Design3dScene } from '@shared/design-3d'
import type { DesignModelReadResult } from '@shared/design-model-file'
import * as THREE from 'three'
import { OrbitControls } from 'three/addons/controls/OrbitControls.js'
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js'
import { loadDesignModel } from '../../../design/model-3d/load-model'
import { ModelPlayback } from './model-playback'
import { buildPrimitives, centerModel, disposeModel, frameModel, visibleModelBounds, type ModelView } from './model-scene'

export type ViewerStatus = 'loading' | 'ready' | 'webgl' | 'read' | 'invalid' | 'complex' | 'external'

export function bufferSize(width: number, height: number, dpr: number, maxEdge = 3072): [number, number] {
  const scale = Math.min(dpr, 2, maxEdge / Math.max(width, height), Math.sqrt(4_194_304 / (width * height)))
  // Correct sub-pixel floating point drift (e.g. 10000 * 0.3072 = 3071.999…).
  const pixels = (length: number) => Math.max(1, Math.floor(length * scale + 1e-9))
  return [pixels(width), pixels(height)]
}

// Called synchronously after render, before the browser clears the WebGL back buffer.
export function captureThumbnail(source: HTMLCanvasElement | HTMLImageElement): string | null {
  try {
    const copy = document.createElement('canvas')
    const context = copy.getContext('2d')
    if (!context) return null
    for (const edge of [768, 512, 384]) {
      const [width, height] = 'naturalWidth' in source
        ? bufferSize(source.naturalWidth, source.naturalHeight, 1, edge)
        : bufferSize(source.width, source.height, 1, edge)
      copy.width = width
      copy.height = height
      context.drawImage(source, 0, 0, width, height)
      const url = copy.toDataURL('image/png')
      if (url.startsWith('data:image/png;base64,') && url.length <= 1_048_576) return url
    }
  } catch {
    // A failed readback must not break the live preview.
  }
  return null
}

function studioLighting(scene: THREE.Scene, renderer: THREE.WebGLRenderer, imported: boolean) {
  const key = new THREE.DirectionalLight(0xfff4e5, 2.1)
  key.position.set(4, 7, 5)
  const rim = new THREE.DirectionalLight(0xd9e8ff, 1.3)
  rim.position.set(-4, 3, -5)
  scene.add(key, rim, new THREE.HemisphereLight(0xffffff, 0xd7deed, imported ? 0.9 : 1.8))
  if (!imported) return
  // Metallic glTF surfaces need broad reflections, not just punctual lights.
  const room = new RoomEnvironment()
  const pmrem = new THREE.PMREMGenerator(renderer)
  try {
    const environment = pmrem.fromScene(room, 0.04)
    scene.environment = environment.texture
    scene.environmentIntensity = 0.75
    return environment
  } finally {
    pmrem.dispose()
    room.dispose()
  }
}

export function mountViewer(
  host: HTMLDivElement,
  source: Design3dScene,
  workspaceRoot: string,
  setStatus: (status: ViewerStatus) => void,
  firstFrame: (canvas: HTMLCanvasElement | null) => void,
  previewBytes?: ArrayBuffer
) {
  // Generated GLB stays in memory and passes the same guarded loader as imports.
  if (previewBytes) return mountViewerWithReader(host,
    { version: 1, background: source.background, model: 'preview.glb' },
    async () => ({ ok: true, bytes: previewBytes }), setStatus, firstFrame)
  return mountViewerWithReader(host, source,
    path => window.kunGui?.readDesignModel?.({ workspaceRoot, path }), setStatus, firstFrame)
}

// Offline exports use this same renderer, with their embedded bytes as the
// only possible source. The standalone bundle never needs a preload bridge.
export function mountViewerWithReader(
  host: HTMLDivElement,
  source: Design3dScene,
  read: (path: string) => Promise<DesignModelReadResult> | undefined,
  setStatus: (status: ViewerStatus) => void,
  firstFrame: (canvas: HTMLCanvasElement | null) => void
) {
  const scene = new THREE.Scene()
  const model = new THREE.Group()
  const camera = new THREE.PerspectiveCamera(38)
  const target = new THREE.Vector3()
  let playback: ModelPlayback | undefined
  let renderer: THREE.WebGLRenderer | undefined
  let environment: ReturnType<typeof studioLighting>
  let observer: ResizeObserver | undefined
  let controls: OrbitControls | undefined
  let half: THREE.Vector3 | undefined
  let preset: ModelView | null = 'reset'
  let interactive = false
  let closed = false
  let rendered = false
  let pending: number | undefined

  function requestRender(): void {
    if (!closed && pending === undefined && half) pending = requestAnimationFrame(render)
  }

  function fit(next: ModelView): void {
    if (!half) return
    const distance = frameModel(camera, half, next)
    camera.position.add(target)
    if (controls) {
      controls.target.copy(target)
      controls.minDistance = half.length() * 0.05
      controls.maxDistance = distance * 20
      controls.update()
    }
    preset = next
  }

  function view(next: ModelView): void {
    // Refit to edited, visible geometry without changing any exported transform.
    const bounds = visibleModelBounds(model)
    const size = bounds.getSize(new THREE.Vector3())
    if (size.lengthSq() > 0 && Number.isFinite(size.lengthSq())) {
      half = size.multiplyScalar(0.5)
      bounds.getCenter(target)
    }
    fit(next)
    requestRender()
  }

  function render(): void {
    pending = undefined
    if (closed || !renderer) return
    const { clientWidth: width, clientHeight: height } = host
    if (!width || !height) return
    const canvas = renderer.domElement
    try {
      const [w, h] = bufferSize(width, height, window.devicePixelRatio || 1)
      if (canvas.width !== w || canvas.height !== h) renderer.setSize(w, h, false)
      if (!rendered || camera.aspect !== width / height) {
        camera.aspect = width / height
        if (preset) fit(preset)
        else camera.updateProjectionMatrix()
      }
      if (!rendered) setInteractive(interactive)
      renderer.render(scene, camera)
    } catch {
      fail('webgl')
      return
    }
    if (!rendered) {
      rendered = true
      setStatus('ready')
      firstFrame(canvas)
    }
  }

  function change(): void {
    preset = null
    requestRender()
  }

  function zoom(factor: number): void {
    if (!controls) return
    camera.position.lerp(controls.target, 1 - factor)
    controls.update()
    change()
  }

  function setInteractive(enabled: boolean): void {
    interactive = enabled
    if (!renderer || !half || closed) return
    const canvas = renderer.domElement
    if (enabled && !controls) {
      controls = new OrbitControls(camera, canvas)
      controls.target.copy(target)
      controls.cursorStyle = 'grab'
      controls.minDistance = half.length() * 0.05
      controls.maxDistance = camera.far * 0.4
      controls.update()
      controls.listenToKeyEvents(canvas)
      controls.addEventListener('change', change)
      canvas.tabIndex = 0
    } else if (!enabled && controls) {
      playback?.stop()
      target.copy(controls.target)
      controls.removeEventListener('change', change)
      controls.dispose()
      controls = undefined
      canvas.removeAttribute('tabindex')
    }
  }

  function dispose(): void {
    if (closed) return
    playback?.dispose()
    setInteractive(false)
    closed = true
    if (pending !== undefined) cancelAnimationFrame(pending)
    observer?.disconnect()
    window.removeEventListener('resize', requestRender)
    disposeModel(model)
    environment?.dispose()
    if (renderer) {
      const canvas = renderer.domElement
      canvas.removeEventListener('webglcontextlost', contextLost)
      renderer.dispose()
      renderer.forceContextLoss()
      canvas.remove()
    }
  }

  function fail(reason: ViewerStatus): void {
    if (closed) return
    dispose()
    setStatus(reason)
    if (!rendered) firstFrame(null)
  }

  function contextLost(): void {
    fail('webgl')
  }

  async function start(): Promise<void> {
    if (closed) return
    let stage: ViewerStatus = 'invalid'
    try {
      if (source.model) {
        stage = 'read'
        const request = read(source.model)
        if (!request) return fail('read')
        const result = await request
        if (closed) return
        if (!result.ok) return fail('read')
        stage = 'invalid'
        const object = await loadDesignModel(result.bytes, source.model)
        if (closed) return disposeModel(object)
        model.add(object)
      } else {
        model.add(buildPrimitives(source.objects ?? []))
      }
      playback = new ModelPlayback(model.children[0], requestRender)
      half = centerModel(model)
      scene.add(model)
      scene.background = new THREE.Color(source.background ?? '#f2f4f8')
      stage = 'webgl'
      renderer = new THREE.WebGLRenderer({ antialias: true, preserveDrawingBuffer: false })
      const canvas = renderer.domElement
      canvas.className = 'block h-full w-full focus-visible:outline focus-visible:-outline-offset-2 focus-visible:outline-accent'
      canvas.addEventListener('webglcontextlost', contextLost)
      host.appendChild(canvas)
      environment = studioLighting(scene, renderer, !!source.model || !!source.blender)
      observer = new ResizeObserver(requestRender)
      observer.observe(host)
      window.addEventListener('resize', requestRender)
    } catch (error) {
      const code = (error as { code?: string } | null)?.code
      fail(code === 'complex' || code === 'external' ? code : stage)
    }
  }

  // Avoid starting a read or allocating a WebGL context for a discarded StrictMode mount.
  queueMicrotask(() => void start())
  function runtime() {
    if (closed || !rendered || !controls || !renderer || !playback) return
    return { scene, root: model.children[0], camera, canvas: renderer.domElement, controls, playback, requestRender }
  }
  return { dispose, view, zoom, setInteractive, runtime }
}

export type ModelRuntime = NonNullable<ReturnType<ReturnType<typeof mountViewer>['runtime']>>
