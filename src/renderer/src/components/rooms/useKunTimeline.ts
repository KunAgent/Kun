import { useCallback, useLayoutEffect, useRef, type RefObject } from 'react'
import { writeBrowserStorageItem } from '../../lib/browser-storage'
import { captureTimelinePosition, type RoomTimelinePosition } from './room-timeline-position'

function nestedScroll(target: EventTarget | null, viewport: HTMLElement): boolean {
  if (typeof Element === 'undefined' || !(target instanceof Element)) return false
  for (let node: Element | null = target; node && node !== viewport; node = node.parentElement) {
    if (node.scrollHeight <= node.clientHeight) continue
    const style = window.getComputedStyle(node)
    if (/^(auto|scroll)$/.test(style.overflowY) && (node.scrollTop > 0 || /^(contain|none)$/.test(style.overscrollBehaviorY))) return true
  }
  return false
}

/** A single writer for live growth. Search, explicit jumps and history prepends own their own positioning. */
export function useKunTimeline(enabled: boolean, roomId: string, viewport: RefObject<HTMLDivElement | null>,
  column: RefObject<HTMLDivElement | null>, following: { current: boolean }, setAway: (away: boolean) => void,
  blocked: boolean, prepending: () => boolean, pendingId?: string) {
  const frame = useRef<number | null>(null)
  const previous = useRef(0)
  const anchor = useRef<RoomTimelinePosition | null>(null)
  const reserved = useRef<string | undefined>(undefined)
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  const state = useRef({ blocked, prepending })
  state.current = { blocked, prepending }
  const cancel = useCallback(() => {
    if (frame.current !== null) cancelAnimationFrame(frame.current)
    frame.current = null
  }, [])
  const schedule = useCallback(() => {
    if (!enabled || frame.current !== null) return
    const update = () => {
      frame.current = null
      const el = viewport.current, content = column.current
      if (!el || !content || state.current.blocked || state.current.prepending()) return
      // Keep the empty part of the latest turn outside the virtualizer's measurements.
      if (reserved.current) {
        const start = content.querySelector?.<HTMLElement>('[data-kun-turn-start]') ??
          Array.from(content.querySelectorAll<HTMLElement>('[data-pending-id]')).find(row => row.dataset.pendingId === reserved.current)
        const space = start ? Math.max(0, Math.round(el.clientHeight / 2) - (content.offsetHeight - start.offsetTop)) : 0
        const margin = `${space}px`
        if (content.style && content.style.marginBottom !== margin) content.style.marginBottom = margin
      }
      if (following.current) {
        const end = Math.max(0, el.scrollHeight - el.clientHeight)
        if (Math.abs(el.scrollTop - end) > 2) el.scrollTop = end
        previous.current = el.scrollTop
      } else if (anchor.current?.messageId && el.scrollTop === previous.current) {
        const row = Array.from(el.querySelectorAll<HTMLElement>('[data-timeline-id]')).find(item => item.dataset.timelineId === anchor.current?.messageId)
        if (row) {
          const delta = row.getBoundingClientRect().top - el.getBoundingClientRect().top - anchor.current.offset
          if (Math.abs(delta) > 1) el.scrollTop += delta
          previous.current = el.scrollTop
        }
      }
    }
    if (typeof requestAnimationFrame === 'function') frame.current = requestAnimationFrame(update)
    else update()
  }, [enabled, viewport, column, following])
  const save = useCallback((el: HTMLElement) => {
    clearTimeout(timer.current)
    timer.current = undefined
    if (state.current.blocked || state.current.prepending()) return
    const pos = following.current ? { atBottom: true, top: el.scrollTop, offset: 0 } : captureTimelinePosition(el, false)
    anchor.current = pos
    writeBrowserStorageItem(`kun.rooms.anchor.${roomId}`, JSON.stringify(pos))
  }, [roomId, following])
  const pause = useCallback(() => {
    cancel()
    following.current = false
    setAway(true)
  }, [cancel, following, setAway])
  useLayoutEffect(() => {
    const el = viewport.current, content = column.current
    if (!enabled || !el || !content) return
    let touchY: number | undefined
    const wheel = (event: WheelEvent) => {
      if (!event.ctrlKey && event.deltaY < 0 && Math.abs(event.deltaY) >= Math.abs(event.deltaX) && el.scrollTop > 0 && !nestedScroll(event.target, el)) pause()
    }
    const start = (event: TouchEvent) => { touchY = event.touches.length === 1 ? event.touches[0].clientY : undefined }
    const move = (event: TouchEvent) => {
      const y = event.touches.length === 1 ? event.touches[0].clientY : undefined
      if (y !== undefined && touchY !== undefined && y > touchY && el.scrollTop > 0 && !nestedScroll(event.target, el)) pause()
      touchY = y
    }
    el.addEventListener?.('wheel', wheel, { passive: true })
    el.addEventListener?.('touchstart', start, { passive: true })
    el.addEventListener?.('touchmove', move, { passive: true })
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(schedule)
    observer?.observe(content); observer?.observe(el)
    return () => {
      cancel(); observer?.disconnect()
      el.removeEventListener?.('wheel', wheel); el.removeEventListener?.('touchstart', start); el.removeEventListener?.('touchmove', move)
      if (timer.current !== undefined) save(el)
    }
  }, [enabled, viewport, column, pause, cancel, save, schedule])
  useLayoutEffect(() => {
    if (!enabled) return
    if (blocked) { cancel(); anchor.current = null; return }
    if (pendingId && following.current) reserved.current = pendingId
    schedule()
  }, [enabled, blocked, pendingId, cancel, schedule, following])
  const onScroll = (el: HTMLElement) => {
    const top = Math.max(0, el.scrollTop)
    const near = el.scrollHeight - el.clientHeight - top <= 2
    if (!state.current.blocked && !state.current.prepending()) {
      if (top < previous.current && !near) pause()
      else if (top > previous.current && near) { following.current = true; setAway(false) }
      if (top !== previous.current) anchor.current = null
      clearTimeout(timer.current)
      timer.current = setTimeout(() => save(el), 140)
    }
    previous.current = top
  }
  return { schedule, onScroll, previous, anchor, reserved }
}
