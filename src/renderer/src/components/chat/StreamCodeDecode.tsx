import { useLayoutEffect, useRef, useState, type RefObject } from 'react'
import { createDecodeTrack, decodeTail } from './stream-decode'
import { usePrefersReducedMotion, useStreamingTextEffect } from './streaming-text-effect-client'
import './stream-decode.css'

// Only touch text nodes owned by dangerouslySetInnerHTML, never React children.
// Keep all Shiki token ancestors (and thus their original colors) intact.
export function decorateCodeTail(root: HTMLElement, code: string, births: Map<number, number>) {
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT)
  let node = walker.lastChild() as Text | null
  let end = node?.length ?? 0
  const track = createDecodeTrack()
  const cleanup: Array<() => void> = []
  for (const { index, segment } of decodeTail(code).reverse()) {
    const birth = births.get(index)
    if (birth === undefined) break
    while (node && end === 0) {
      node = walker.previousNode() as Text | null
      end = node?.length ?? 0
    }
    if (!node || end < segment.length || node.data.slice(end - segment.length, end) !== segment) break
    end -= segment.length
    if (!segment.trim()) continue
    const text = node.splitText(end)
    if (text.length > segment.length) text.splitText(segment.length)
    const el = document.createElement('span')
    text.replaceWith(el)
    el.append(text)
    const stop = track({ el, position: index, birth, onSettled: () => births.delete(index) })
    cleanup.push(() => {
      stop()
      el.replaceWith(text)
    })
  }
  return () => cleanup.forEach(remove => remove())
}

/** Mounted only for a live fence. A snapshot on mount is already settled. */
export function StreamCodeDecode({ body, code, html }: {
  body: RefObject<HTMLDivElement | null>
  code: string
  html: string
}) {
  const previous = useRef(code)
  const [births] = useState(() => new Map<number, number>())
  const effect = useStreamingTextEffect()
  const reduced = usePrefersReducedMotion()
  useLayoutEffect(() => {
    const prev = previous.current
    previous.current = code
    if (effect !== 'blur-in' || reduced || !body.current || !code.startsWith(prev)) {
      births.clear()
      return
    }
    const now = performance.now()
    const tail = decodeTail(code)
    for (const index of births.keys()) {
      if (!tail.some(part => part.index === index)) births.delete(index)
    }
    for (const { index } of tail) {
      if (index >= prev.length) births.set(index, now)
    }
    if (births.size) return decorateCodeTail(body.current, code, births)
  }, [body, code, html, effect, reduced, births])
  return null
}
