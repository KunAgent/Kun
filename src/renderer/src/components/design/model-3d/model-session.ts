import * as T from 'three'
import type { ModelEditPlan, ModelEditRequest } from '@shared/design-model-assistant'
import { check } from '../../../design/model-3d/model-guards'
import { describe, inspectParts, materials, planChange, restore, transform, validTransform, type Change, type Edit, type Transform } from './model-edits'
import { readBaseColor } from './model-output'

// A session owns only its own deltas; no snapshots of geometry or texture data.
export class ModelSession {
  info: ReturnType<typeof inspectParts>
  private past: Change[] = []
  private future: Change[] = []
  private dropped = false
  // Keep removed subtrees in the source graph for animation bindings and disposal.
  // Their visibility is restored only by undo; the exporter omits them entirely.
  private removed = new Set<T.Object3D>()
  private textures = new Set<T.Texture>()
  private freePixels = 32 * 1024 * 1024
  private listeners = new Set<() => void>()
  private serial = 0
  revision = () => this.serial
  subscribe = (fn: () => void) => {
    this.listeners.add(fn)
    return () => { this.listeners.delete(fn) }
  }
  selected: number
  slot = 0
  closed = false
  constructor(readonly root: T.Object3D) {
    this.info = inspectParts(root)
    this.selected = this.info.parts.find(p => p.object instanceof T.Mesh)?.id ?? 0
  }
  get part() { return this.info.parts[this.selected] }
  get dirty() { return this.dropped || !!this.past.length }
  get canUndo() { return !!this.past.length }
  get canRedo() { return !!this.future.length }
  get canCopy() {
    const o = this.part.object
    return o instanceof T.Mesh && !(o instanceof T.SkinnedMesh) && !o.children.length && o !== this.root
  }
  get canRemove() {
    const object = this.part.object
    if (object === this.root || object instanceof T.Bone) return false
    const subtree = new Set<T.Object3D>()
    object.traverse(child => subtree.add(child))
    let remaining = false
    for (const part of this.info.parts) {
      if (subtree.has(part.object)) continue
      if (part.object instanceof T.SkinnedMesh && part.object.skeleton.bones.some(b => subtree.has(b))) return false
      if (materials(part.object).length) remaining = true
    }
    return remaining
  }
  private notify() {
    this.serial++
    this.listeners.forEach(fn => fn())
  }
  select(index: number, slot = 0) {
    if (!this.info.parts[index]) return
    this.selected = index
    this.slot = slot
    this.notify()
  }
  private refresh() {
    const object = this.part?.object
    this.info = inspectParts(this.root, this.removed)
    const id = this.info.parts.find(p => p.object === object)?.id ?? Math.min(this.selected, this.info.parts.length - 1)
    if (this.info.parts[id].object !== object) this.slot = 0
    this.selected = id
  }
  private commit(change: Change) {
    check(!this.closed)
    change.redo()
    try { this.refresh() } catch (error) { change.undo(); throw error }
    this.past.push(change)
    if (this.past.length > 60) {
      this.dropped = true
      this.past.shift()
    }
    this.future = []
    this.notify()
  }
  undo() {
    const change = this.past.pop()
    if (!change) return
    change.undo()
    this.future.push(change)
    this.refresh()
    this.notify()
  }
  redo() {
    const change = this.future.pop()
    if (!change) return
    change.redo()
    this.past.push(change)
    this.refresh()
    this.notify()
  }
  apply(edit: Omit<Edit, 'id'>) {
    this.commit(planChange(this.info.parts, [{ ...edit, id: this.selected }], this.slot))
  }
  recordDrag(before: Transform) {
    const o = this.part.object
    const after = transform(o)
    if (!validTransform(after)) { restore(o, before); this.notify(); return }
    if (before.position.equals(after.position) && before.quaternion.equals(after.quaternion) && before.scale.equals(after.scale)) return
    this.commit({ undo: () => restore(o, before), redo: () => restore(o, after) })
  }
  remove() {
    check(this.canRemove)
    const object = this.part.object
    const visible = object.visible
    this.commit({
      redo: () => { object.visible = false; this.removed.add(object) },
      undo: () => { object.visible = visible; this.removed.delete(object) }
    })
  }
  duplicate() {
    check(this.canCopy)
    const o = this.part.object
    const parent = o.parent!
    const copy = o.clone(false)
    copy.name = `${this.part.name.slice(0, 70)} +`
    const bounds = new T.Box3().setFromObject(o)
    copy.position.x += bounds.getSize(new T.Vector3()).length() * 0.5 / Math.max(1e-6, parent.getWorldScale(new T.Vector3()).length() / Math.sqrt(3))
    copy.visible = true
    check(validTransform(transform(copy)))
    this.commit({ undo: () => parent.remove(copy), redo: () => parent.add(copy) })
    this.select(this.info.parts.findIndex(p => p.object === copy))
  }
  async texture(file: File) {
    const serial = this.serial
    const material = materials(this.part.object)[this.slot]
    check(material && 'map' in material)
    const { map, pixels } = await readBaseColor(file, material.map instanceof T.Texture ? material.map : null, this.freePixels)
    try {
      check(!this.closed && this.serial === serial)
      this.commit(planChange(this.info.parts, [{ id: this.selected }], this.slot, map))
    } catch (error) { map.dispose(); throw error }
    this.freePixels -= pixels
    this.textures.add(map)
  }
  request(prompt: string): ModelEditRequest {
    const parts = [this.part, ...this.info.parts.filter(p => p !== this.part)].slice(0, 100)
    return {
      prompt, selected: this.selected,
      parts: parts.map(p => describe(p, p === this.part ? this.slot : 0)),
      clips: this.root.animations.map(c => c.name.slice(0, 80))
    }
  }
  accept(plan: ModelEditPlan, revision: number) {
    check(this.serial === revision && !this.closed)
    if (!plan.edits.length) return
    const changes = plan.edits.map(edit => planChange(this.info.parts, [edit], edit.id === this.selected ? this.slot : 0))
    this.commit({ redo: () => changes.forEach(c => c.redo()), undo: () => changes.forEach(c => c.undo()) })
    this.select(plan.edits[0].id, plan.edits[0].id === this.selected ? this.slot : 0)
  }
  dispose() {
    this.closed = true
    this.listeners.clear()
    this.textures.forEach(t => t.dispose())
    this.textures.clear()
  }
}
