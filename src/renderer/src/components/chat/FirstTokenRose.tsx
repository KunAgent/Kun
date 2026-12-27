import { useEffect, useState } from 'react'
import { LiveTurnProgressRow } from './message-timeline-live-progress'
import { usePrefersReducedMotion } from './streaming-text-effect-client'
import './first-token-rose.css'

const WAIT_MS = 300
const EXIT_MS = 180

export function FirstTokenRose({ waiting, started, threadId, modelLabel, backoff }: {
  waiting: boolean
  started?: number
  threadId?: string
  modelLabel?: string
  backoff: boolean
}) {
  const still = usePrefersReducedMotion()
  const [visible, setVisible] = useState(false)
  useEffect(() => {
    if (waiting === visible) return
    const elapsed = started != null ? Math.max(0, Date.now() - started) : 0
    const timer = setTimeout(() => setVisible(waiting), waiting ? Math.max(0, WAIT_MS - elapsed) : still ? 0 : EXIT_MS)
    return () => clearTimeout(timer)
  }, [waiting, visible, started, still])
  if (!visible || (still && !waiting)) return null
  return <div className="ds-first-rose" data-exit={!waiting} inert={!waiting}
    style={{ '--rose-exit': `${EXIT_MS}ms` } as React.CSSProperties}>
    <LiveTurnProgressRow thinking={false} backoff={backoff} waitingForModel
      liveStartedAtMs={started} threadId={threadId} modelLabel={modelLabel} />
  </div>
}
