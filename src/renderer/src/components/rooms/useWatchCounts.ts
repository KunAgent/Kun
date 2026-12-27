import { useEffect } from 'react'
import { publishWatchCounts, readWatch, useWatchStore } from './session-watch'
import { subscribeRoomEvents } from './room-event-listeners'

export function subscribeWatchChanges(roomId: string, refresh: () => void) {
  let timer: ReturnType<typeof setTimeout> | undefined
  const unsubscribe = subscribeRoomEvents(event => {
    if (event.roomId !== roomId || !event.kind.startsWith('session_watch.')) return
    clearTimeout(timer)
    timer = setTimeout(refresh, 250)
  })
  return () => { clearTimeout(timer); unsubscribe() }
}

/** Share one status snapshot with both headers and the sidebar. Never scan candidates here. */
export function useWatchCounts(roomId: string | null) {
  const open = useWatchStore(state => !!state.intent)
  useEffect(() => {
    if (!roomId || open) return
    const controller = new AbortController()
    let pending = false, dirty = false
    const refresh = async () => {
      if (controller.signal.aborted || document.hidden) return
      if (pending) { dirty = true; return }
      pending = true
      const previous = useWatchStore.getState().counts
      try {
        const data = await readWatch(roomId, controller.signal)
        // A start or undo may have published a newer snapshot during this GET.
        if (!controller.signal.aborted && previous === useWatchStore.getState().counts) publishWatchCounts(roomId, data.entries)
      } catch {
        if (!controller.signal.aborted && previous === useWatchStore.getState().counts) useWatchStore.setState({ counts: null })
      } finally {
        pending = false
        if (dirty) { dirty = false; void refresh() }
      }
    }
    void refresh()
    const off = subscribeWatchChanges(roomId, refresh)
    const timer = setInterval(refresh, 90000)
    document.addEventListener('visibilitychange', refresh)
    return () => { off(); controller.abort(); clearInterval(timer); document.removeEventListener('visibilitychange', refresh) }
  }, [open, roomId])
}
