import { createContext, useContext, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { translationConfigured, translationRoute, type ChatLanguage } from '@shared/chat-translation'
import { useChatTranslation } from './chat-translation'

type Session = NonNullable<ReturnType<typeof useChatTranslation>> & {
  scope: string
  automatic: boolean
  toggle: () => void
  claim: (turnId: string) => boolean
  replies: Map<string, () => void>
}
const ReadingContext = createContext<Session | null>(null)
export const useReadingSession = () => useContext(ReadingContext)
export function readingRoute(settings: Session['settings']) {
  return `${translationRoute(settings)}:${settings.readingLanguage}`
}

/** Only a turn observed live in this timeline may trigger a request on settlement.
 * Loading, paging history and replaying a thread are not live turn events. */
export function ReadingSession({ children, threadId, liveTurnId }: {
  children: ReactNode
  threadId: string | null
  liveTurnId: string | null
}) {
  const translation = useChatTranslation()
  const scope = translation && threadId ? JSON.stringify([threadId, readingRoute(translation.settings)]) : null
  const [enabledFor, enable] = useState<string | null>(null)
  const automatic = !!scope && enabledFor === scope
  const pending = useRef<string | null>(null)
  const [replies] = useState(() => new Map<string, () => void>())
  useLayoutEffect(() => {
    if (!automatic) { pending.current = null; enable(null) }
    else if (liveTurnId) pending.current = liveTurnId
  }, [automatic, liveTurnId])
  const value = useMemo<Session | null>(() => translation && scope ? {
    ...translation, scope, automatic, replies,
    toggle() {
      if (!translationConfigured(translation.settings)) return translation.openSettings()
      pending.current = null
      enable(automatic ? null : scope)
    },
    claim(id) {
      if (!automatic || !id || id !== pending.current) return false
      pending.current = null
      return true
    }
  } : null, [translation, scope, automatic, replies])
  return <ReadingContext.Provider value={value}>{children}</ReadingContext.Provider>
}

export function sourceLanguage(target: ChatLanguage) { return target === 'zh' ? 'en' : 'zh' }
