import { useCallback, useLayoutEffect, useRef } from 'react'
import { bodyZoom, toLayoutPx } from '../../lib/body-zoom'

const timing = { duration: 300, easing: 'cubic-bezier(.22, .8, .25, 1)' }

function measure(group: HTMLDivElement | null) {
  if (!group || typeof group.animate !== 'function' || typeof window === 'undefined' ||
      window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) return null
  const bounds = group.getBoundingClientRect()
  if (!bounds.width || !bounds.height) return null
  const zoom = bodyZoom()
  const slots = new Map<string, { node: HTMLElement; x: number; y: number; width: number }>()
  // Compare visible portraits in group-local CSS pixels: expanding can scroll the chat.
  for (const node of group.querySelectorAll<HTMLElement>('[data-crew-portrait], .ds-crew-caption')) {
    const key = node.dataset.crewPortrait ?? 'caption'
    if (Number(key) >= 3) continue
    const rect = node.getBoundingClientRect()
    if (!rect.width || !rect.height) continue
    slots.set(key, {
      node, width: rect.width,
      x: toLayoutPx(rect.left - bounds.left + (key === 'caption' ? 0 : rect.width / 2), zoom),
      y: toLayoutPx(rect.top - bounds.top + rect.height / 2, zoom)
    })
  }
  return { group, height: toLayoutPx(bounds.height, zoom), slots }
}

export function useAgentGroupMotion(open: boolean, pinned = false) {
  const groupRef = useRef<HTMLDivElement>(null)
  const pending = useRef<ReturnType<typeof measure>>(null)
  const capture = useCallback(() => {
    // A quick reversal starts at the interpolated positions, before effect cleanup.
    pending.current = measure(groupRef.current)
  }, [])

  useLayoutEffect(() => {
    const first = pending.current
    pending.current = null
    if (!first || pinned || first.group !== groupRef.current) return
    const last = measure(groupRef.current)
    if (!last) return
    const animations: Animation[] = []
    if (first.height !== last.height) {
      animations.push(last.group.animate({ height: [`${first.height}px`, `${last.height}px`], overflow: 'clip' }, timing))
    }
    for (const [key, { node, x, y, width }] of last.slots) {
      const from = first.slots.get(key)
      if (!from || typeof node.animate !== 'function') continue
      const dx = from.x - x
      const dy = from.y - y
      const scale = key === 'caption' ? 1 : from.width / width
      if (!dx && !dy && scale === 1) continue
      const transform = `translate(${dx}px, ${dy}px) scale(${scale})`
      animations.push(node.animate({ transform: [transform, 'none'] }, timing))
    }
    return () => {
      for (const animation of animations) animation.cancel()
    }
  }, [open, pinned])
  return { groupRef, capture }
}
