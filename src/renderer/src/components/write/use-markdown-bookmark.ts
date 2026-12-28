import { useLayoutEffect, type RefObject } from 'react'
import { readingPosition, readingRecorder } from '../../write/work-reading-position'

/** Both Tiptap and CodeMirror can mount asynchronously inside the same tab. */
export function useMarkdownBookmark(pane: RefObject<HTMLElement | null>, root: string, path: string, surface: string): void {
  useLayoutEffect(() => {
    const host = pane.current
    if (!host || !root || !path) return
    const selector = surface === 'document' ? '.write-rich-host' : '.write-codemirror-host .cm-scroller'
    const recorder = readingRecorder(root, path)
    const saved = readingPosition(root, path)
    let restoring = Boolean(saved)
    let observer: MutationObserver | undefined
    let sizes: ResizeObserver | undefined
    let frame = 0
    const finish = (): void => {
      restoring = false
      observer?.disconnect()
      sizes?.disconnect()
      cancelAnimationFrame(frame)
    }
    const attempt = (): void => {
      if (!restoring || !saved) return
      const node = host.querySelector<HTMLElement>(selector)
      if (!node) return
      const extent = node.scrollHeight - node.clientHeight
      // Explicit navigation (outline, citation, selection) always wins.
      if (node.scrollTop > 0) return finish()
      if (node.clientHeight && extent > 0) {
        finish()
        node.scrollTop = extent * saved.ratio
      }
    }
    const schedule = (): void => {
      cancelAnimationFrame(frame)
      frame = requestAnimationFrame(attempt)
    }
    const scroll = (event: Event): void => {
      const node = event.target
      if (!(node instanceof HTMLElement) || !node.matches(selector)) return
      const extent = node.scrollHeight - node.clientHeight
      if (extent <= 0 || !node.clientHeight || (restoring && !node.scrollTop)) return
      if (restoring) finish()
      recorder.record({ ratio: Math.min(1, Math.max(0, node.scrollTop / extent)) })
    }
    if (restoring) {
      observer = new MutationObserver(schedule)
      observer.observe(host, { childList: true, subtree: true })
      if (typeof ResizeObserver !== 'undefined') {
        sizes = new ResizeObserver(schedule)
        sizes.observe(host)
      }
      schedule()
    }
    const timeout = restoring ? window.setTimeout(finish, 3000) : undefined
    const intent = ['wheel', 'keydown', 'pointerdown', 'touchstart', 'work-source-jump']
    if (restoring) intent.forEach((name) => host.addEventListener(name, finish, true))
    host.addEventListener('scroll', scroll, true)
    window.addEventListener('pagehide', recorder.flush)
    return () => {
      window.clearTimeout(timeout)
      finish()
      intent.forEach((name) => host.removeEventListener(name, finish, true))
      host.removeEventListener('scroll', scroll, true)
      window.removeEventListener('pagehide', recorder.flush)
      recorder.flush()
    }
  }, [pane, root, path, surface])
}
