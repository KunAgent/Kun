import { useLayoutEffect, useRef } from 'react'
import './scroll-rail.css'

export function railGeometry(view: number, total: number, top: number, compact: boolean) {
  const range = Math.max(0, total - view)
  const track = Math.max(0, view - 8)
  const limit = track * (compact ? 0.68 : 0.95)
  const size = Math.min(track, Math.max(24, Math.min(limit, track * view / (total || 1))))
  const travel = track - size
  return { range, track, size, travel, offset: range ? travel * Math.min(1, Math.max(0, top / range)) : 0 }
}

// Isolate the probe from the shell's universal WebKit scrollbar styles.
function systemReservesSpace() {
  const host = document.createElement('div')
  host.style.cssText = 'position:fixed;visibility:hidden;pointer-events:none;top:0;left:0'
  const probe = document.createElement('div')
  probe.style.cssText = 'width:64px;height:64px;overflow:scroll;scrollbar-color:auto'
  host.attachShadow({ mode: 'closed' }).append(probe)
  document.body.append(host)
  const classic = probe.offsetWidth > probe.clientWidth
  host.remove()
  return classic
}

/** First child of a vertical scroller. Keep native scrolling and the original viewport ref. */
export function ScrollRail({ compact = false }: { compact?: boolean }) {
  const ref = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    const anchor = ref.current
    const view = anchor?.parentElement
    if (!anchor || !view || typeof ResizeObserver === 'undefined' || !window.matchMedia) return
    const track = anchor.firstElementChild as HTMLElement
    const thumb = track.firstElementChild as HTMLElement
    const media = matchMedia('(pointer: fine) and (forced-colors: none)')
    const configure = () => {
      view.toggleAttribute('data-scroll-rail', media.matches)
      track.toggleAttribute('data-persistent', media.matches && systemReservesSpace())
    }
    configure()
    media.addEventListener('change', configure)
    window.addEventListener('focus', configure)
    const geometry = () => railGeometry(view.clientHeight, view.scrollHeight, view.scrollTop, compact)
    const draw = () => {
      const { range, track: length, size, offset } = geometry()
      track.hidden = !range || length <= 24
      track.style.height = `${length}px`
      thumb.style.height = `${size}px`
      thumb.style.transform = `translateY(${offset}px)`
    }
    let timer: number | undefined
    const scroll = () => {
      draw()
      track.setAttribute('data-scrolling', '')
      clearTimeout(timer)
      timer = window.setTimeout(() => track.removeAttribute('data-scrolling'), 950)
    }
    const resize = new ResizeObserver(draw)
    const observe = () => {
      resize.disconnect()
      resize.observe(view)
      for (const child of Array.from(view.children)) if (child !== anchor) resize.observe(child)
      draw()
    }
    const mutations = new MutationObserver(observe)
    mutations.observe(view, { childList: true })
    observe()
    let grab = 0
    const move = (event: PointerEvent) => {
      if (!track.hasPointerCapture(event.pointerId)) return
      const rect = track.getBoundingClientRect()
      const { range, track: length, travel } = geometry()
      if (travel && rect.height) view.scrollTop = ((event.clientY - rect.top) * length / rect.height - grab) * range / travel
    }
    const down = (event: PointerEvent) => {
      if (event.button !== 0 || !event.isPrimary) return
      event.preventDefault()
      const rect = track.getBoundingClientRect()
      const { offset, size, track: length } = geometry()
      const y = (event.clientY - rect.top) * length / rect.height
      grab = y >= offset && y <= offset + size ? y - offset : size / 2
      track.setPointerCapture(event.pointerId)
      track.setAttribute('data-dragging', '')
      move(event)
    }
    const release = () => track.removeAttribute('data-dragging')
    track.addEventListener('pointerdown', down)
    track.addEventListener('pointermove', move)
    track.addEventListener('lostpointercapture', release)
    view.addEventListener('scroll', scroll, { passive: true })
    return () => {
      clearTimeout(timer)
      resize.disconnect()
      mutations.disconnect()
      media.removeEventListener('change', configure)
      window.removeEventListener('focus', configure)
      view.removeEventListener('scroll', scroll)
      view.removeAttribute('data-scroll-rail')
      track.removeEventListener('pointerdown', down)
      track.removeEventListener('pointermove', move)
      track.removeEventListener('lostpointercapture', release)
    }
  }, [compact])
  return <div aria-hidden="true" className="kun-scroll-anchor" ref={ref}>
    <div className="kun-scroll-track" hidden><div /></div>
  </div>
}
