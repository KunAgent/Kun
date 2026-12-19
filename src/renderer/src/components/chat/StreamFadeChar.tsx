import { useRef, type CSSProperties, type ReactElement, type ReactNode } from 'react'
import { DecodeWord, useDecodeTrack } from './StreamDecodeScope'
import './assistant-stream-fade.css'

type StreamFadeCharProps = {
  node?: { properties?: Record<string, unknown> }
  children?: ReactNode
}

/**
 * One in-flight streamed unit (word or grapheme). The CSS transition starts at
 * mount, so the delay places it at the unit's birth: negative once it has
 * started, positive while it is still queued. Keying the span by offset
 * remounts it (restarting the animation at the right phase) when the Markdown
 * renderer reuses this slot for a different unit after the settled prefix grows.
 */
export function StreamFadeChar({ node, children }: StreamFadeCharProps): ReactElement {
  const offset = Number(node?.properties?.dataOffset)
  const birth = Number(node?.properties?.dataBirth)
  const fadeMs = Number(node?.properties?.dataFadeMs)
  const delay = useRef<{ offset: number; birth: number; ms: number } | null>(null)
  if (!delay.current || delay.current.offset !== offset || delay.current.birth !== birth) {
    delay.current = { offset, birth, ms: Math.round(birth - performance.now()) }
  }
  const track = useDecodeTrack()
  if (track && typeof children === 'string' && Number.isFinite(birth) && Number.isFinite(offset)) {
    return <DecodeWord text={children} offset={offset} birth={birth} />
  }
  const style: CSSProperties = Number.isFinite(fadeMs) && fadeMs > 0
    ? { animationDelay: `${delay.current.ms}ms`, '--ds-stream-fade-ms': `${fadeMs}ms` } as CSSProperties
    : { animationDelay: `${delay.current.ms}ms` }
  return (
    <span
      key={`${offset}:${birth}`}
      className="ds-stream-char"
      style={style}
    >
      {children}
    </span>
  )
}
