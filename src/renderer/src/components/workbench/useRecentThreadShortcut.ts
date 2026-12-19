import { useEffect, useRef } from 'react'
import { isNativeDialogOpen } from '../../lib/native-dialog-activity'
import type { PaletteSourcesInput } from '../../palette/palette-sources'
import { useCommandPaletteStore } from '../../palette/palette-store'

type Sources = Pick<PaletteSourcesInput, 'route' | 'threads' | 'activeThreadId' | 'runtimeReady'>

export function useRecentThreadShortcut(
  { route, threads, activeThreadId, runtimeReady }: Sources,
  openThread: (id: string) => void,
  locked: boolean
): void {
  const recent = useRef<string[]>([])
  const cycle = useRef<{ ids: string[]; index: number } | null>(null)
  useEffect(() => {
    if (route !== 'chat' || !activeThreadId || !runtimeReady) {
      cycle.current = null
      return
    }
    recent.current = [activeThreadId, ...recent.current.filter(id => id !== activeThreadId)].slice(0, 100)
  }, [route, activeThreadId, runtimeReady])

  useEffect(() => {
    if (window.kunGui?.isRemoteWeb || route !== 'chat' || !runtimeReady || locked || !activeThreadId) {
      cycle.current = null
      return
    }
    const reset = (): void => { cycle.current = null }
    const release = (event: KeyboardEvent): void => {
      if (event.key === 'Control' || !event.ctrlKey) reset()
    }
    const switchThread = (event: KeyboardEvent): void => {
      if (event.key !== 'Tab' || !event.ctrlKey || event.metaKey || event.altKey ||
        event.isComposing || event.keyCode === 229 || event.defaultPrevented ||
        isNativeDialogOpen() || useCommandPaletteStore.getState().open ||
        document.querySelector('dialog[open], [aria-modal="true"], [role="dialog"]:not([hidden])') ||
        (event.target instanceof Element && event.target.closest('[data-terminal-dock]'))) return

      const available = new Set(threads.filter(t => !t.archived).map(t => t.id))
      // Freeze the visit order for one held Ctrl, even as navigation updates the active id.
      const order = cycle.current ?? { ids: recent.current.filter(id => available.has(id)), index: 0 }
      if (order.ids.length < 2 || !available.has(activeThreadId)) return
      for (let step = 1; step < order.ids.length; step++) {
        const index = (order.index + (event.shiftKey ? -step : step) + order.ids.length) % order.ids.length
        const id = order.ids[index]
        if (!available.has(id)) continue
        event.preventDefault()
        cycle.current = { ids: order.ids, index }
        openThread(id)
        return
      }
    }
    window.addEventListener('keydown', switchThread)
    window.addEventListener('keyup', release, true)
    window.addEventListener('blur', reset)
    return () => {
      window.removeEventListener('keydown', switchThread)
      window.removeEventListener('keyup', release, true)
      window.removeEventListener('blur', reset)
    }
  }, [route, threads, runtimeReady, locked, openThread, activeThreadId])
}
