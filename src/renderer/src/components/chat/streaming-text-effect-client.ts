import { useEffect, useState } from 'react'
import {
  DEFAULT_STREAMING_TEXT_EFFECT,
  normalizeStreamingTextEffect,
  type StreamingTextEffect
} from '@shared/streaming-text-effect'

export function readStreamingTextEffect(): StreamingTextEffect {
  if (typeof document === 'undefined') return DEFAULT_STREAMING_TEXT_EFFECT
  return normalizeStreamingTextEffect(document.documentElement.dataset.streamingTextEffect)
}

export function readPrefersReducedMotion(): boolean {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return false
  return window.matchMedia('(prefers-reduced-motion: reduce)').matches
}

export function useStreamingTextEffect(): StreamingTextEffect {
  const [effect, setEffect] = useState<StreamingTextEffect>(readStreamingTextEffect)

  useEffect(() => {
    if (typeof document === 'undefined' || typeof MutationObserver === 'undefined') return
    const sync = (): void => setEffect(readStreamingTextEffect())
    sync()
    const observer = new MutationObserver(sync)
    observer.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ['data-streaming-text-effect']
    })
    return () => observer.disconnect()
  }, [])

  return effect
}

export function usePrefersReducedMotion(): boolean {
  const [reduced, setReduced] = useState<boolean>(readPrefersReducedMotion)

  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return
    const query = window.matchMedia('(prefers-reduced-motion: reduce)')
    const sync = (): void => setReduced(query.matches)
    sync()
    query.addEventListener('change', sync)
    return () => query.removeEventListener('change', sync)
  }, [])

  return reduced
}
