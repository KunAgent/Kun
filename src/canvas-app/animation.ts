import { analyzeAutoAnimate, type AutoAnimateElement } from '@excalimate/animation-core'
import type { CanvasAnimation } from '../shared/canvas-animation'
import { addEffects, type MotionEffects } from './motion-effects'

export type PlaybackMode = 'sequence' | 'auto' | 'links'
type SceneItem = Omit<AutoAnimateElement, 'zIndex' | 'boundElements'> & {
  boundElements?: AutoAnimateElement['boundElements'] | null
}
export type Cue = { id: string; start: number; duration: number; draw: boolean }

export function timeline(elements: readonly SceneItem[], mode: PlaybackMode, animation?: CanvasAnimation): Cue[] {
  const live = new Map(elements.filter(e => !e.isDeleted).map(e => [e.id, e]))
  const labels = new Map<string, string>()
  for (const e of live.values()) if (e.containerId) labels.set(e.containerId, e.id)
  const cues: Cue[] = []
  let start = 0
  function step(ids: readonly string[], duration: number): void {
    const before = cues.length
    const targets = new Set(ids)
    for (const id of ids) {
      const label = labels.get(id)
      if (label && mode !== 'links') targets.add(label)
    }
    for (const id of targets) {
      const item = live.get(id)
      if (!item) continue
      const draw = item.type === 'arrow' || item.type === 'line'
      if (draw || mode !== 'links') cues.push({ id, start, duration, draw })
    }
    if (cues.length > before) start += duration
  }
  if (mode === 'sequence') {
    for (const action of animation?.steps ?? []) step(action.targets, action.durationMs)
  } else {
    const analysis = analyzeAutoAnimate({ scope: 'diagram', elements: Array.from(live.values(), (e, zIndex) => ({ ...e, boundElements: e.boundElements ?? undefined, zIndex })) })
    for (const recipe of analysis.recipes) step(recipe.targetIds, recipe.durationMs)
  }
  return cues
}

const ns = 'http://www.w3.org/2000/svg'
// Excalidraw only emits data-id in tests. Temporary fragment links on the
// snapshot provide stable boundaries even for bound text and multi-path arrows.
export function tagScene<T extends SceneItem>(elements: readonly T[]): T[] {
  return elements.map((e, index) => ({ ...e, link: `#kun-motion-${index}` }))
}

function animate(node: Element, attributeName: string, from: number, to: number, cue: Cue): void {
  const animation = document.createElementNS(ns, 'animate')
  const end = cue.start + cue.duration
  animation.setAttribute('attributeName', attributeName)
  animation.setAttribute('values', cue.start ? `${from};${from};${to}` : `${from};${to}`)
  if (cue.start) animation.setAttribute('keyTimes', `0;${cue.start / end};1`)
  animation.setAttribute('dur', `${end}ms`)
  animation.setAttribute('fill', 'freeze')
  node.append(animation)
}

export function animateSvg(svg: SVGSVGElement, elements: readonly SceneItem[], cues: Cue[], effects?: MotionEffects): number {
  const groups = new Map<string, SVGGElement>()
  for (const anchor of svg.querySelectorAll('a')) {
    const match = /^#kun-motion-(\d+)$/.exec(anchor.getAttribute('href') ?? '')
    const item = match && elements[Number(match[1])]
    const group = document.createElementNS(ns, 'g')
    group.append(...Array.from(anchor.childNodes))
    anchor.replaceWith(group)
    if (item) groups.set(item.id, group)
  }
  let end = 0
  const seen = new Set<string>()
  for (const cue of cues) {
    const group = groups.get(cue.id)
    if (!group) continue
    end = Math.max(end, cue.start + cue.duration)
    if (seen.has(cue.id)) {
      const pulse = document.createElementNS(ns, 'animate')
      pulse.setAttribute('attributeName', 'opacity')
      pulse.setAttribute('values', '1;0.3;1')
      pulse.setAttribute('begin', `${cue.start}ms`)
      pulse.setAttribute('dur', `${cue.duration}ms`)
      group.append(pulse)
      continue
    }
    seen.add(cue.id)
    const path = cue.draw && group.querySelector('path')
    if (!path || path.hasAttribute('stroke-dasharray')) {
      animate(group, 'opacity', 0, 1, cue)
      continue
    }
    path.setAttribute('pathLength', '1')
    path.setAttribute('stroke-dasharray', '1')
    animate(path, 'stroke-dashoffset', 1, 0, cue)
    for (const tip of group.querySelectorAll('path')) {
      if (tip !== path) animate(tip, 'opacity', 0, 1, { ...cue, start: cue.start + cue.duration * 0.8, duration: cue.duration * 0.2 })
    }
  }
  if (!end) throw new Error('No playable elements')
  if (effects) addEffects(svg, groups, cues, end, effects)
  return end
}
