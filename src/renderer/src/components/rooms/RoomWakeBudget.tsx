import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { roomPath, roomsRequest } from './rooms-client'

type Forecast = { planned: number; used: number; limit: number; over: boolean }

/** Recheck on every attempt. An acknowledgement applies only to the same draft and forecast. */
export function useWakeBudget(roomId: string) {
  const { t } = useTranslation('common')
  const [pending, setPending] = useState<{ key: string; forecast: Forecast }>()
  const check = async (draft: { clientRequestId?: string; reminderId?: string; preflight?: string; reviewConsent?: string }) => {
    if (draft.preflight && !draft.reviewConsent) return true
    const forecast = await roomsRequest<Forecast>(`${roomPath(roomId)}/reminders/preview`, 'POST', draft)
    const key = JSON.stringify([roomId, { ...draft, clientRequestId: undefined }, forecast])
    if (forecast.over && pending?.key !== key) {
      setPending({ key, forecast })
      return false
    }
    setPending(undefined)
    return true
  }
  const reset = () => setPending(undefined)
  const warning = pending ? <div className="rounded-lg border border-ds-border p-2 text-xs" role="alert">
    <p>{t('roomsWakeForecast', pending.forecast)}</p>
    <button type="button" className="rooms-run-secondary mt-1" onClick={reset}>{t('roomsCancel')}</button>
  </div> : null
  return { check, warning, reset }
}
