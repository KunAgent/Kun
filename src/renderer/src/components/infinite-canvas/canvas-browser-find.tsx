import { useLayoutEffect, useRef, useState, type ReactElement, type RefObject } from 'react'
import { ChevronDown, ChevronUp, X } from 'lucide-react'

// Electron's webview API is not part of the shared preview element type.
type FindView = HTMLElement & {
  findInPage(text: string, options: { forward: boolean; findNext: boolean }): number
  stopFindInPage(action: 'clearSelection'): void
}
type Result = { requestId: number; activeMatchOrdinal: number; matches: number }

export function BrowserFind({ guest, zh, close }: {
  guest: RefObject<HTMLElement | null>; zh: boolean; close: () => void
}): ReactElement {
  const [text, setText] = useState('')
  const [count, setCount] = useState('')
  const request = useRef<number | null>(null)
  const label = zh ? '页内查找' : 'Find in page'
  const previous = zh ? '上一个匹配' : 'Previous match'
  const next = zh ? '下一个匹配' : 'Next match'
  const dismiss = zh ? '关闭查找' : 'Close find'

  function clear(view: FindView): void {
    if (request.current === null) return
    request.current = null
    try { view.stopFindInPage('clearSelection') } catch { /* Guest detached. */ }
  }
  useLayoutEffect(() => {
    const view = guest.current as FindView | null
    if (!view) return
    const found = (event: Event): void => {
      const { result } = event as Event & { result: Result }
      if (result.requestId === request.current) setCount(`${result.activeMatchOrdinal}/${result.matches}`)
    }
    view.addEventListener('found-in-page', found)
    view.addEventListener('did-navigate', close)
    return () => {
      view.removeEventListener('found-in-page', found)
      view.removeEventListener('did-navigate', close)
      clear(view)
    }
  }, [guest, close])

  function search(value: string, forward = true): void {
    const view = guest.current as FindView | null
    if (!view) return
    if (value !== text) { setCount(''); clear(view) }
    if (!value) return
    try {
      // Electron calls a new search session findNext=true (not a continuation).
      request.current = view.findInPage(value, { forward, findNext: request.current === null })
    } catch {
      setCount(zh ? '暂不可用' : 'Unavailable')
    }
  }
  return <div role="search" className="canvas-browser-bar canvas-browser-find">
    <input autoFocus aria-label={label} placeholder={label} value={text} spellCheck={false} autoComplete="off"
      onChange={e => { setText(e.target.value); search(e.target.value) }}
      onKeyDown={e => {
        if (e.nativeEvent.isComposing) return
        if (e.key === 'Enter') { e.preventDefault(); search(text, !e.shiftKey) }
      }} />
    <span aria-live="polite">{count}</span>
    <button type="button" title={previous} aria-label={previous} disabled={!text} onClick={() => search(text, false)}><ChevronUp /></button>
    <button type="button" title={next} aria-label={next} disabled={!text} onClick={() => search(text)}><ChevronDown /></button>
    <button type="button" title={dismiss} aria-label={dismiss} onClick={close}><X /></button>
  </div>
}
