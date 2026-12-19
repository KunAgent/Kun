export const STREAMING_TEXT_EFFECTS = ['blur-in', 'soft-edge', 'fade', 'off'] as const

export type StreamingTextEffect = (typeof STREAMING_TEXT_EFFECTS)[number]

export const DEFAULT_STREAMING_TEXT_EFFECT: StreamingTextEffect = 'blur-in'

export function isStreamingTextEffect(value: unknown): value is StreamingTextEffect {
  return value === 'blur-in' || value === 'soft-edge' || value === 'fade' || value === 'off'
}

export function normalizeStreamingTextEffect(value: unknown): StreamingTextEffect {
  return isStreamingTextEffect(value) ? value : DEFAULT_STREAMING_TEXT_EFFECT
}
