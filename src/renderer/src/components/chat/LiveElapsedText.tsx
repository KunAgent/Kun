import { useEffect, useRef, type ReactElement } from 'react'
import { useTranslation } from 'react-i18next'
import { threadLiveActivityAt } from '../../store/thread-live-activity'

export const LIVE_SILENCE_NOTICE_MS = 120_000

/** Count completed seconds, keeping the live row a fixed width within each hour. */
export function formatLiveElapsed(ms: number): string {
  const total = Math.max(0, Math.floor(ms / 1000))
  const minutes = String(Math.floor(total / 60) % 60).padStart(2, '0')
  const seconds = String(total % 60).padStart(2, '0')
  const hours = Math.floor(total / 3600)
  return hours ? `${String(hours).padStart(2, '0')}:${minutes}:${seconds}` : `${minutes}:${seconds}`
}

export function liveSilenceMinutes(nowMs: number, startedAtMs: number, lastEventAtMs: number | undefined): number | null {
  const silentMs = nowMs - Math.max(startedAtMs, lastEventAtMs ?? 0)
  return silentMs >= LIVE_SILENCE_NOTICE_MS ? Math.floor(silentMs / 60_000) : null
}

/** One clock for both labels. Ticks never rerender the turn or update its live region. */
export function LiveElapsedText({ sinceMs, threadId }: {
  sinceMs: number
  threadId?: string
}): ReactElement {
  const { t } = useTranslation('common')
  const elapsed = useRef<HTMLSpanElement>(null)
  const quiet = useRef<HTMLSpanElement>(null)
  useEffect(() => {
    const clock = elapsed.current?.firstChild
    const notice = quiet.current
    if (!clock) return
    let previousMinutes: number | null | undefined
    const update = (): void => {
      const now = Date.now()
      const next = formatLiveElapsed(now - sinceMs)
      if (clock.nodeValue !== next) clock.nodeValue = next
      if (!threadId || !notice) return
      const minutes = liveSilenceMinutes(now, sinceMs, threadLiveActivityAt(threadId))
      if (minutes === previousMinutes) return
      previousMinutes = minutes
      notice.textContent = minutes === null ? '' : ` · ${t('liveTurnSilentMinutes', { minutes })}`
    }
    update()
    const id = window.setInterval(update, 1000)
    return () => window.clearInterval(id)
  }, [sinceMs, t, threadId])
  return (
    <>
      <span ref={elapsed} className="whitespace-nowrap tabular-nums">00:00</span>
      {threadId && <span ref={quiet} className="whitespace-normal text-amber-600 dark:text-amber-300" data-live-silence />}
    </>
  )
}
