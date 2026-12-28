import { useLayoutEffect, useState, type RefObject } from 'react'
import { useDailyNotesDockState } from '../../daily-notes/dock-state'
import { bodyZoom } from '../../lib/body-zoom'
import { isRemoteWeb, useRemoteMobileLayout } from '../../lib/remote-mobile'
import { useRailCollapseStore } from './rail-collapse'
import { CONVERSATION_MIN } from './responsive-layout'

function windowSize() {
  return typeof window === 'undefined'
    ? { width: 1280, height: 840, zoom: 1 }
    : { width: window.innerWidth, height: window.innerHeight, zoom: 1 }
}

/** Measure the shell, not a child whose width changes when we fold the navigation. */
export function useWorkbenchViewport(shell: RefObject<HTMLDivElement | null>) {
  const [size, setSize] = useState(windowSize)
  const notes = useDailyNotesDockState()
  const railCollapsed = useRailCollapseStore((state) => state.collapsed)
  const remoteMobile = useRemoteMobileLayout()
  useLayoutEffect(() => {
    const element = shell.current
    const sync = (): void => {
      const width = element?.clientWidth || window.innerWidth
      const height = element?.clientHeight || window.innerHeight
      const zoom = element ? bodyZoom() : 1
      setSize((prev) => prev.width === width && prev.height === height && prev.zoom === zoom
        ? prev : { width, height, zoom })
    }
    sync()
    if (element && typeof ResizeObserver !== 'undefined') {
      const observer = new ResizeObserver(sync)
      observer.observe(element)
      return () => observer.disconnect()
    }
    window.addEventListener('resize', sync)
    return () => window.removeEventListener('resize', sync)
  }, [shell])

  const notesWidth = notes.open && !isRemoteWeb() && typeof window !== 'undefined' && window.kunGui?.dailyNotes
    ? notes.width : 0
  const notesOverlay = notesWidth > 0 && (size.width - notesWidth - 8) * Math.min(1, size.zoom) < CONVERSATION_MIN
  return {
    width: size.width - (notesOverlay ? 0 : notesWidth),
    height: size.height, zoom: size.zoom,
    notesOverlay, railCollapsed, remoteMobile
  }
}
