import { useEffect, useRef, useState, type ReactElement, type ReactNode } from 'react'
import type { StreamingTextEffect } from '@shared/streaming-text-effect'
import { useAssistantTextReveal } from './use-assistant-text-reveal'
import type { RevealUnit } from './assistant-text-reveal'
import type { StreamFadeSnapshot } from './rehype-stream-fade'
import { StreamFadeChar } from './StreamFadeChar'

const graphemes = typeof Intl.Segmenter === 'function'
  ? new Intl.Segmenter(undefined, { granularity: 'grapheme' })
  : null

export function renderPacedPlainNodes(text: string, fade: StreamFadeSnapshot | null): ReactNode {
  if (!fade || fade.births.size === 0) return text

  const segments: Array<{ start: number; end: number; birth: number }> = []
  const tail = graphemes?.segment(text.slice(fade.fadeFrom))
  for (const [start, birth] of fade.births) {
    if (birth + fade.fadeMs <= fade.now) continue
    if (start >= text.length) continue
    const end = fade.unitEnds?.get(start) ?? start + (
      tail?.containing(start - fade.fadeFrom)?.segment.length ??
      (text.codePointAt(start)! > 0xffff ? 2 : 1)
    )
    segments.push({ start, end: Math.min(text.length, Math.max(start + 1, end)), birth })
  }
  if (segments.length === 0) return text

  segments.sort((a, b) => a.start - b.start)
  const nodes: ReactNode[] = []
  let cursor = 0
  for (const seg of segments) {
    if (seg.start < cursor) continue
    if (seg.start > cursor) nodes.push(text.slice(cursor, seg.start))
    const slice = text.slice(seg.start, seg.end)
    if (!slice.trim()) {
      nodes.push(slice)
    } else {
      nodes.push(
        <StreamFadeChar
          key={`${seg.start}:${seg.birth}`}
          node={{ properties: { dataOffset: seg.start, dataBirth: seg.birth, dataFadeMs: fade.fadeMs } }}
        >
          {slice}
        </StreamFadeChar>
      )
    }
    cursor = seg.end
  }
  if (cursor < text.length) nodes.push(text.slice(cursor))
  return nodes
}

/**
 * Lightweight paced plain-text reveal (no Markdown parser overhead). Used for
 * collapsed live reasoning previews and the Appearance settings live preview.
 */
export function StreamedPlainText({
  text,
  streaming,
  effect,
  unit,
  className
}: {
  text: string
  streaming: boolean
  effect?: StreamingTextEffect
  unit?: RevealUnit
  className?: string
}): ReactElement {
  const { text: paced, fade } = useAssistantTextReveal(text, streaming, { effect, unit })
  const prevTextRef = useRef(text)
  const [swapKey, setSwapKey] = useState(0)

  useEffect(() => {
    const prev = prevTextRef.current
    prevTextRef.current = text
    // When a sliding window (like the 2-line reasoning preview) rolls past its
    // old prefix, trigger a subtle rise/fade swap instead of a hard jump.
    if (streaming && prev && text && !text.startsWith(prev)) {
      setSwapKey((value) => value + 1)
    }
  }, [text, streaming])

  return (
    <span
      key={swapKey > 0 ? swapKey : undefined}
      className={[swapKey > 0 ? 'ds-stream-rise-block' : '', className].filter(Boolean).join(' ') || undefined}
      data-stream-preview-effect={effect}
    >
      {renderPacedPlainNodes(paced, fade)}
    </span>
  )
}

/**
 * Animates a thread title with Phrase + Rise ONLY when its value changes after
 * mount (e.g. when an auto-generated title replaces the initial fallback).
 * Initial render of settled sidebar rows stays completely static.
 */
export function RisingTitleText({ text }: { text: string }): ReactElement {
  const prevRef = useRef(text)
  const [revision, setRevision] = useState(0)

  useEffect(() => {
    const prev = prevRef.current
    if (prev !== text) {
      prevRef.current = text
      if (prev && text) setRevision((value) => value + 1)
    }
  }, [text])

  if (revision === 0) return <>{text}</>
  return (
    <span key={revision} className="ds-stream-rise truncate align-bottom">
      {text}
    </span>
  )
}
