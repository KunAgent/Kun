import { AnimationMixer, LoopOnce, LoopRepeat, type AnimationAction, type Object3D } from 'three'

// A paused frame is still a preview, never the bind/rest pose to write to disk.
export class ModelPlayback {
  private readonly mixer: AnimationMixer
  private action?: AnimationAction
  private frame?: number
  private last = 0
  private listeners = new Set<() => void>()
  index = 0
  speed = 1
  loop = true
  constructor(private readonly root: Object3D, private readonly render: () => void) {
    this.mixer = new AnimationMixer(root)
  }
  get clips() { return this.root.animations }
  get active() { return !!this.action }
  get playing() { return !!this.action && !this.action.paused }
  get duration() { return this.clips[this.index]?.duration ?? 0 }
  time = () => this.action?.time ?? 0
  subscribe = (fn: () => void) => {
    this.listeners.add(fn)
    return () => { this.listeners.delete(fn) }
  }
  private revision = 0
  snapshot = () => this.revision
  isActive = () => this.active
  setSpeed(value: number) {
    if (Number.isFinite(value) && value >= 0.25 && value <= 2) this.speed = value
    this.notify()
  }
  private notify() {
    this.revision++
    this.render()
    this.listeners.forEach(fn => fn())
  }
  private tick = (now: number) => {
    this.frame = undefined
    if (!this.playing) return
    this.mixer.update(Math.max(0, Math.min(0.1, (now - this.last) / 1000)) * this.speed)
    this.last = now
    if (this.playing) this.frame = requestAnimationFrame(this.tick)
    this.notify()
  }
  private start() {
    const action = this.mixer.clipAction(this.clips[this.index])
    action.clampWhenFinished = true
    action.setLoop(this.loop ? LoopRepeat : LoopOnce, Infinity)
    this.action = action.play()
    return this.action
  }
  play(index = this.index, speed = this.speed) {
    if (!this.clips[index] || !Number.isFinite(speed) || speed < 0.25 || speed > 2) return
    if (index !== this.index || this.time() >= this.duration) this.stop()
    this.index = index
    this.speed = speed
    const action = this.action ?? this.start()
    action.paused = false
    this.last = performance.now()
    this.frame ??= requestAnimationFrame(this.tick)
    this.notify()
  }
  setLoop(loop: boolean) {
    this.loop = loop
    this.action?.setLoop(loop ? LoopRepeat : LoopOnce, Infinity)
    this.notify()
  }
  pause() {
    if (this.frame !== undefined) cancelAnimationFrame(this.frame)
    this.frame = undefined
    if (this.action) this.action.paused = true
    this.notify()
  }
  seek(time: number) {
    if (!this.duration || !Number.isFinite(time)) return
    const action = this.action ?? this.start()
    this.pause()
    action.time = Math.min(this.duration, Math.max(0, time))
    this.mixer.update(0)
    this.notify()
  }
  stop() {
    if (!this.action) return
    this.pause()
    this.action.stop()
    this.mixer.uncacheRoot(this.root)
    this.action = undefined
    this.notify()
  }
  dispose() {
    this.listeners.clear()
    this.stop()
  }
}
