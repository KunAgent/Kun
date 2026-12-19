import { useContext, useEffect, useMemo, useRef, useState } from 'react'
import { FreshAnswer } from './stream-prose-mode'
import type { StreamingTextEffect } from '@shared/streaming-text-effect'
import {
  advanceTextReveal,
  completeTextReveal,
  createTextReveal,
  isTextRevealActive,
  retargetTextReveal,
  STREAM_FADE_CLASSIC_MS,
  STREAM_FADE_MS,
  STREAM_FADE_REDUCED_MS,
  visibleTextForTypewriter,
  type RevealUnit,
  type TextRevealState
} from './assistant-text-reveal'
import { adoptRevealHandoff, registerRevealSource } from './assistant-reveal-handoff'
import type { StreamFadeSnapshot } from './rehype-stream-fade'
import { usePrefersReducedMotion, useStreamingTextEffect } from './streaming-text-effect-client'
import { requestStreamFrame } from './stream-frame'

export type AssistantTextReveal = {
  text: string
  /** In-flight units for the fade plugin; null when nothing is transitioning. */
  fade: StreamFadeSnapshot | null
}

export type UseAssistantTextRevealOptions = {
  /** Override the global Appearance streaming effect (e.g. for live previews). */
  effect?: StreamingTextEffect
  /** Override unit granularity ('word' or 'phrase' for prose, 'grapheme' for data). */
  unit?: RevealUnit
}

function isDocumentHidden(): boolean {
  return typeof document !== 'undefined' && document.visibilityState === 'hidden'
}

function fadeDurationFor(effect: StreamingTextEffect, reducedMotion: boolean): number {
  if (reducedMotion) return STREAM_FADE_REDUCED_MS
  if (effect === 'fade') return STREAM_FADE_CLASSIC_MS
  return STREAM_FADE_MS
}

function fadeSnapshot(state: TextRevealState, now: number): StreamFadeSnapshot | null {
  if (state.fading.length === 0) return null
  const births = new Map<number, number>()
  let unitEnds: Map<number, number> | undefined
  for (const entry of state.fading) {
    births.set(entry.offset, entry.birth)
    if (entry.end !== undefined) {
      unitEnds ??= new Map<number, number>()
      unitEnds.set(entry.offset, entry.end)
    }
  }
  return {
    fadeFrom: state.fading[0].offset,
    births,
    ...(unitEnds ? { unitEnds } : {}),
    now,
    fadeMs: state.fadeMs
  }
}

export function useAssistantTextReveal(
  text: string,
  streaming: boolean,
  options?: UseAssistantTextRevealOptions
): AssistantTextReveal {
  const globalEffect = useStreamingTextEffect()
  const reducedMotion = usePrefersReducedMotion()
  const effect = options?.effect ?? globalEffect
  const disabled = effect === 'off'
  const fadeMs = fadeDurationFor(effect, reducedMotion)
  const unit: RevealUnit = options?.unit ?? (effect === 'fade' ? 'grapheme' : 'word')

  const fresh = useContext(FreshAnswer)
  const [state, setState] = useState(() => {
    const now = performance.now()
    if (disabled) return createTextReveal(text, streaming, now, { fadeMs, unit })
    if (streaming && fresh) {
      return createTextReveal('', true, now, { fadeMs, unit })
    }
    return adoptRevealHandoff(text, streaming, now, isDocumentHidden()) ??
      createTextReveal(text, streaming, now, { fadeMs, unit })
  })
  const current = disabled
    ? (state.text === text && state.streaming === streaming && !isTextRevealActive(state)
        ? state
        : createTextReveal(text, streaming, performance.now(), { fadeMs, unit }))
    : retargetTextReveal(state, text, streaming, performance.now(), isDocumentHidden(), { fadeMs, unit })
  // Reconcile before painting: a phase change, replacement or background update
  // must never flash the previous cursor's truncated text, even for one frame.
  if (current !== state) setState(current)
  const currentRef = useRef(current)
  currentRef.current = current
  const revealing = !disabled && isTextRevealActive(current)
  const ticking = revealing && (current.cursor < current.plan.length || current.fading.length > 0)

  useEffect(() => {
    if (!revealing) return
    const release = registerRevealSource(() => currentRef.current)
    return () => release(performance.now())
  }, [revealing])

  useEffect(() => {
    if (!ticking) return
    let cancel: () => void
    const tick = (now: number) => {
      const previous = currentRef.current
      const next = isDocumentHidden()
        ? completeTextReveal(previous)
        : advanceTextReveal(previous, now)
      // Most frames only wait for the commit clock or a running CSS fade;
      // re-render (and re-parse the Markdown) only when the reveal moved.
      if (next !== previous) {
        currentRef.current = next
        setState(next)
      }
      if (next.cursor < next.plan.length || next.fading.length) cancel = requestStreamFrame(tick)
    }
    cancel = requestStreamFrame(tick)
    return () => cancel()
  }, [ticking])

  useEffect(() => {
    if (!revealing || typeof document === 'undefined') return
    const settle = () => {
      const next = completeTextReveal(currentRef.current)
      currentRef.current = next
      setState(next)
    }
    document.addEventListener('visibilitychange', settle)
    return () => document.removeEventListener('visibilitychange', settle)
  }, [revealing])

  const fade = useMemo(() => (disabled ? null : fadeSnapshot(current, performance.now())), [current, disabled])
  return { text: disabled ? text : visibleTextForTypewriter(current.text, current.visibleLength), fade }
}
