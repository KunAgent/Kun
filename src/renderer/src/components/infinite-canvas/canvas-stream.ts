import { useEffect, useRef, useState } from 'react'

export type DetailLevel = 'full' | 'near' | 'far'

// Dead bands protect against pinch noise and the trackpad's inertial tail.
export function detailLevel(zoom: number, last?: DetailLevel): DetailLevel {
  if (zoom < (last === 'far' ? .39 : last ? .33 : .35)) return 'far'
  if (zoom >= (last === 'full' ? .67 : last ? .73 : .70)) return 'full'
  return 'near'
}

// All cards in a viewport share one observer. Observe the stable window, not
// a log whose contents may be skipped by Chromium or an empty transcript.
const observers = new WeakMap<Element, {
  observer: IntersectionObserver
  callbacks: Map<Element, (visible: boolean) => void>
}>()

function watchCard(log: HTMLElement, setVisible: (visible: boolean) => void) {
  const root = log.closest('.ic-space')
  const card = log.closest('.ic-card')
  if (!root || !card || typeof IntersectionObserver === 'undefined') {
    setVisible(true)
    return
  }
  let group = observers.get(root)
  if (!group) {
    const callbacks = new Map<Element, (visible: boolean) => void>()
    const observer = new IntersectionObserver(entries => {
      for (const entry of entries) callbacks.get(entry.target)?.(entry.isIntersecting)
    }, { root, rootMargin: '96px' })
    group = { observer, callbacks }
    observers.set(root, group)
  }
  const { observer, callbacks } = group
  callbacks.set(card, setVisible)
  observer.observe(card)
  return () => {
    callbacks.delete(card)
    observer.unobserve(card)
    if (!callbacks.size) {
      observer.disconnect()
      observers.delete(root)
    }
  }
}

// Keep subscriptions alive. Only ordinary snapshot reads are staggered; user
// input, approvals and terminal events have their own fast path.
export function useStreamPriority(id: string, hidden: boolean, compact: boolean, focused: boolean) {
  const log = useRef<HTMLDivElement>(null)
  const [visible, setVisible] = useState(typeof IntersectionObserver === 'undefined')
  useEffect(() => {
    if (log.current) return watchCard(log.current, setVisible)
  }, [])
  const outside = hidden || (!focused && !visible)
  const offset = Array.from(id).reduce((hash, char) => (hash * 31 + char.charCodeAt(0)) >>> 0, 0)
  const delay = outside ? 1800 + offset % 400 : focused ? 240 : compact ? 900 + offset % 250 : 480 + offset % 120
  return { log, outside, delay }
}
