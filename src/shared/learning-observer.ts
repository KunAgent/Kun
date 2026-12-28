import { redactSecretText } from './secret-redaction'

/** The observer is separately authorized for exactly one local learning session and route. */
export type ObserverSettings = { providerId: string; model: string; session: string }
export type Observation = { request: string; answer: string; signals: string[] }
export type ObserverRequest = Observation & { requestId: string; expected: ObserverSettings }
export type ObservedLesson = { phrase: string; subject: string; term: string; explanation: string; example: string }
export type LearningObserverApi = {
  observe: (input: ObserverRequest) => Promise<ObservedLesson | null>
  cancel: (requestId: string) => Promise<void>
}

// Only these fixed labels may cross the process boundary from successful file edits.
export const learningSignals = [
  'border-radius', 'padding', 'margin', 'gap', 'box-shadow', 'line-height', 'letter-spacing',
  'font-weight', 'flex-wrap', 'grid-template-columns', 'overflow', 'object-fit', 'transition',
  'debounce', 'throttle', 'requestAnimationFrame', 'IntersectionObserver', 'ResizeObserver',
  'AbortController', 'aria-label', 'aria-live', 'tabIndex', 'loading="lazy"', 'prefers-reduced-motion'
] as const

export function observerSettings(current?: Partial<ObserverSettings>, patch?: Partial<ObserverSettings>): ObserverSettings {
  const clean = (value: unknown) => typeof value === 'string' ? value.trim() : ''
  const providerId = clean(patch?.providerId ?? current?.providerId)
  const model = clean(patch?.model ?? current?.model)
  const same = providerId === current?.providerId && model === current?.model
  const session = patch?.session ?? (same ? current?.session : '')
  return { providerId, model, session: providerId && model && typeof session === 'string' && /^on:[a-f0-9-]{36}$/i.test(session) ? session : '' }
}

// Fail closed instead of sending partially masked credentials, paths, code or contact data.
export function privateText(value: string): boolean {
  return redactSecretText(value) !== value || /```|~~~|<[^>]+>|https?:|www\.|[\w.+-]+@\S+|(?:^|[\s(])(?:[a-z]:[\\/]|[.~]?\/)|[\w.-]+[\\/][\w.-]+[\\/]|\b(?:sk-|gh[pousr]_|AKIA|xox[baprs]-)|[a-z0-9_+-]{32,}|\d{9,}|密码|密钥|验证码|身份证|私钥|\b(?:password|credentials?|api[ _-]?key|secret|cookie|authorization|private key)\b/i.test(value)
}
