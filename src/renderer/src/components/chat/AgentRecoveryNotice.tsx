import { useCallback, useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import type { AgentDirectActivity } from '@shared/rooms-api'

export type Recovery = Pick<NonNullable<AgentDirectActivity['recovery']>, 'sourceTurnId' | 'revision' | 'reason' | 'readyAt'>
export type RecoveryAction = 'continue' | 'when_ready'

/** Consent belongs to one visible source/revision, not to the Agent, the next failure or the app. */
export function AgentRecoveryNotice({ recovery, onContinue }: {
  recovery: Recovery
  onContinue: (action: RecoveryAction) => Promise<void>
}) {
  const { t } = useTranslation('common')
  const [remaining, setRemaining] = useState(() => Math.max(0, Math.ceil((recovery.readyAt - Date.now()) / 1000)))
  const [armed, setArmed] = useState(false)
  const [status, setStatus] = useState<'idle' | 'sending' | 'error' | 'done'>('idle')
  const sent = useRef(false)
  const submit = useCallback(async (action: RecoveryAction) => {
    if (sent.current) return
    sent.current = true
    setArmed(false)
    setStatus('sending')
    try {
      await onContinue(action)
      setStatus('done')
    } catch {
      // A lost response is not evidence of non-admission. Do not replay it on a timer.
      setStatus('error')
    }
  }, [onContinue])
  const waiting = remaining > 0
  useEffect(() => {
    if (!waiting) return
    const id = setInterval(() => setRemaining(Math.max(0, Math.ceil((recovery.readyAt - Date.now()) / 1000))), 1000)
    return () => clearInterval(id)
  }, [waiting, recovery.readyAt])
  useEffect(() => {
    if (!waiting && armed) void submit('when_ready')
  }, [waiting, armed, submit])

  if (status === 'done') return null
  const time = `${Math.floor(remaining / 60)}:${String(remaining % 60).padStart(2, '0')}`
  const actionClass = 'rounded-md border border-ds-border px-2 py-1 text-xs font-medium hover:bg-ds-hover'
  return <div className="mb-2 flex flex-wrap items-center gap-2 rounded-lg border border-ds-border px-3 py-2 text-xs">
    <span className="min-w-0 flex-1 basis-48" role="status">
      {t(`agentRecovery_${recovery.reason}`)}
      {waiting && <span role="timer" className="ml-2 tabular-nums">{time}</span>}
      {armed && <span className="block text-ds-muted">{t('agentRecoveryArmed')}</span>}
    </span>
    {status === 'error' ? <span role="alert">{t('agentRecoveryUnknown')}</span>
      : status === 'sending' ? <span>{t('agentRecoveryStarting')}</span>
        : <>
          {waiting && <button type="button" className={actionClass} aria-pressed={armed} onClick={() => setArmed(!armed)}>
            {t(armed ? 'agentRecoveryCancel' : 'agentRecoverySchedule')}
          </button>}
          {(!waiting || recovery.reason === 'disconnect') && <button type="button" className={actionClass} onClick={() => void submit('continue')}>
            {t('agentRecoveryContinue')}
          </button>}
        </>}
  </div>
}
