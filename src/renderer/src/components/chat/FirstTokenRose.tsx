import { useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { AgentRose, type AgentRoseState } from './AgentRose'
import { usePrefersReducedMotion } from './streaming-text-effect-client'
import './first-token-rose.css'

const WAIT_MS = 300
const EXIT_MS = 200

export function FirstTokenRose({ waiting, started, turnId, state = 'thinking' }: {
  waiting: boolean
  started?: number | null
  turnId?: string
  state?: Extract<AgentRoseState, 'thinking' | 'waiting'>
}) {
  const { t } = useTranslation('common')
  const still = usePrefersReducedMotion()
  const [visible, setVisible] = useState(false)
  useEffect(() => {
    if (waiting === visible) return
    const elapsed = started != null ? Math.max(0, Date.now() - started) : 0
    const timer = setTimeout(() => setVisible(waiting), waiting ? Math.max(0, WAIT_MS - elapsed) : still ? 0 : EXIT_MS)
    return () => clearTimeout(timer)
  }, [waiting, visible, started, still])
  if (!visible || (still && !waiting)) return null
  return <div data-turn-live-status-owner={waiting ? 'generic' : undefined} role="status" aria-live="polite" aria-hidden={!waiting}
    className="ds-first-rose text-ds-ink" data-exit={!waiting} style={{ '--rose-exit': `${EXIT_MS}ms` } as React.CSSProperties}>
    <AgentRose state={state} motionKey={turnId} />
    <span className="ds-first-rose-label">{t(state === 'waiting' ? 'waitingForModelResponse' : 'thinkingNow')}</span>
  </div>
}
