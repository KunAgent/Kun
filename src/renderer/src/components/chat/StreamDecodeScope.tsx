import { createContext, useContext, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { createDecodeTrack, decodeTail } from './stream-decode'
import { usePrefersReducedMotion, useStreamingTextEffect } from './streaming-text-effect-client'
import './stream-decode.css'

const DecodeContext = createContext<ReturnType<typeof createDecodeTrack> | null>(null)

export function StreamDecodeScope({ children }: { children: ReactNode }) {
  const [track] = useState(createDecodeTrack)
  const effect = useStreamingTextEffect()
  const reduced = usePrefersReducedMotion()
  return (
    <DecodeContext.Provider value={effect === 'blur-in' && !reduced ? track : null}>
      {children}
    </DecodeContext.Provider>
  )
}

export function useDecodeTrack() {
  return useContext(DecodeContext)
}

export function DecodeWord({ text, offset, birth }: { text: string; offset: number; birth: number }) {
  const track = useDecodeTrack()
  const ref = useRef<HTMLSpanElement>(null)
  const tail = decodeTail(text)
  useLayoutEffect(() => {
    if (!track || !ref.current) return
    const stop = Array.from(ref.current.children, el => track({
      el: el as HTMLElement, position: offset + Number(el.getAttribute('data-index')), birth
    }))
    return () => stop.forEach(cancel => cancel())
  }, [track, text, offset, birth])
  return (
    <span ref={ref}>
      {text.slice(0, tail[0]?.index ?? text.length)}
      {tail.map(({ index, segment }) => <span key={index} data-index={index}>{segment}</span>)}
    </span>
  )
}
