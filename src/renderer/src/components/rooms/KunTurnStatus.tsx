import { useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { PanelRightOpen } from 'lucide-react'
import { useRoomRunSteps } from './useRoomRunSteps'
import { isLiveRun, runElapsedMs } from './room-turn-steps'
import { turnDuration } from './RoomTurnParts'

export type KunActivity = { runId?: string; label: string; startedAt?: string }

function Elapsed({ start }: { start: string }) {
  const [now, setNow] = useState(Date.now)
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(timer)
  }, [])
  const seconds = Math.max(0, Math.floor((now - Date.parse(start)) / 1000))
  return Number.isFinite(seconds) ? <span aria-hidden="true">{Math.floor(seconds / 60)}:{String(seconds % 60).padStart(2, '0')}</span> : null
}

export function KunTurnStatus({ roomId, runId, activity, openRunId, onRun }: {
  roomId: string; runId?: string; activity?: KunActivity; openRunId?: string; onRun?: (id: string) => void
}) {
  const { t } = useTranslation('common')
  const { data } = useRoomRunSteps(roomId, runId)
  const run = data?.run
  const start = run?.startedAt ?? activity?.startedAt
  const elapsed = run && runElapsedMs(run)
  const live = run ? isLiveRun(data) : Boolean(activity)
  const label = live ? activity?.label ?? t('directTurnRunning') : !run ? null
    : run.status === 'completed' && elapsed !== undefined && elapsed >= 1000
      ? t('directTurnDuration', { duration: turnDuration(elapsed, t) }) : t(`directTurnResult_${run.status}`)
  return <>
    {label && <span className="kun-turn-state" data-live={live || undefined}>
      <span role={activity ? 'status' : undefined}>{label}</span>
      {live && start ? <Elapsed start={start} /> : null}
    </span>}
    {onRun && runId ? <button type="button" className="kun-turn-process" aria-pressed={openRunId === runId}
      onClick={() => onRun(runId)}><PanelRightOpen size={14} aria-hidden="true" />
      {t(openRunId === runId ? 'directActivityViewing' : 'directActivityViewProcess')}
    </button> : null}
  </>
}
