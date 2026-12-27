import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { useWakeBudget } from './RoomWakeBudget'
import { roomPath, roomsRequest } from './rooms-client'

export const healthNote = '[后台健康检查] 待确认、需要处理和 30 分钟无状态更新的任务'

/** Only intercept a complete, supported command. Leave mixed checks and unparsed constraints in chat. */
export function healthProposal(text: string) {
  if (/\d[\s，。！？、,.!]+\d/.test(text)) return null
  const command = text.trim().replace(/[\s，。！？、,.!]/g, '')
  const git = /^(?:小Kun)?(?:以后)?(?:请)?(?:帮我)?每(?:隔)?(半小时|一小时|小时|15分钟|30分钟|60分钟|[1-9]\d?个?小时)(?:帮我)?(?:看看|检查|巡检|查看|巡视|监控)(?:一下)?(?:当前|这个)?本地(?:Git)?仓库(?:的)?(?:状态|变化|有没有变化)?(有变化时用AI审阅代码|并用AI审阅代码|有变化就审阅代码)?(?:有变化再通知我|有变化才提醒我|没事别通知我|没变化不用通知我)?(晚上(?:十一|11)点以后不要通知|23[:：]00(?:到|至|-)08[:：]00免打扰)?$/i.exec(command)
  if (git) {
    const minutes = git[1].includes('分钟') ? parseInt(git[1]) : git[1] === '半小时' ? 30 : (parseInt(git[1]) || 1) * 60
    return minutes <= 1440 ? { minutes, quiet: Boolean(git[3]), git: true as const, ...(git[2] ? { review: true } : {}) } : null
  }
  const match = /^(?:小Kun)?(?:以后)?(?:请)?(?:帮我)?每(?:隔)?(半小时|一小时|小时|15分钟|30分钟|60分钟)(?:帮我)?(?:看看|检查|巡检|查看|盯一下)(?:正在执行的|后台的?)?(?:Agent|任务|代理)(?:任务)?(?:有没有卡住|是否卡住|健康状态|运行状态|健康情况)(?:有需要我(?:审批|确认)的(?:事情|任务)就告诉我)?(?:正常的话不用打扰我|没事别通知我|仅异常通知|正常不打扰)?(晚上(?:十一|11)点以后不要通知|23[:：]00(?:到|至|-)08[:：]00免打扰)?$/i.exec(command)
  if (!match) return null
  const minutes = match[1] === '15分钟' ? 15 : /半|30/.test(match[1]) ? 30 : 60
  return { minutes, quiet: Boolean(match[2]) }
}

type ReviewPreview = { consent: string; model: string; count: number; skipped: number }
export function TrialCheck({ roomId, workspace, onReview }: {
  roomId: string; workspace?: string; onReview?: (preview?: ReviewPreview) => void
}) {
  const { t } = useTranslation('common')
  const [busy, setBusy] = useState(false)
  const [result, setResult] = useState('')
  return <div>
    <button type="button" className="rooms-run-secondary" disabled={busy} onClick={async () => {
      setBusy(true); setResult(''); onReview?.()
      try {
        const trial = await roomsRequest<{ status: string; body?: string; review?: ReviewPreview }>(`${roomPath(roomId)}/reminders/preview`, 'POST',
          workspace ? { trial: 'git', expectedWorkspace: workspace, ...(onReview ? { review: true } : {}) } : { trial: 'workbench' })
        onReview?.(trial.review)
        setResult(trial.body || t('roomsCheck_' + trial.status))
      } catch (error) { setResult(String(error)) } finally { setBusy(false) }
    }}>{t('roomsHealthTrial')}</button>
    {result && <p role="status" className="whitespace-pre-wrap break-words">{result}</p>}
  </div>
}

export type HealthDraft = NonNullable<ReturnType<typeof healthProposal>> & { roomId: string; requestId: string; text: string }

export function RoomHealthDraft({ draft, close, workspace, connect, onCreated }: {
  draft: HealthDraft; close: () => void; workspace?: string; connect?: () => void; onCreated?: () => void
}) {
  const { t } = useTranslation('common')
  const git = 'git' in draft && draft.git === true
  const [review, setReview] = useState(git && 'review' in draft && Boolean(draft.review))
  const [preview, setPreview] = useState<ReviewPreview>()
  const budget = useWakeBudget(draft.roomId)
  const choices = git ? [...new Set([15, 30, 60, 120, 240, 480, 720, 1440, draft.minutes])].sort((a, b) => a - b) : [15, 30, 60]
  const [minutes, setMinutes] = useState(draft.minutes)
  const [quiet, setQuiet] = useState(draft.quiet)
  const [start, setStart] = useState('23:00')
  const [end, setEnd] = useState('08:00')
  const [busy, setBusy] = useState(false)
  const [result, setResult] = useState('')
  const [created, setCreated] = useState(false)
  const timezone = Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC'
  const disabled = busy || (git && !workspace) || (quiet && start === end) || (review && !preview?.consent)
  return <form className="rooms-workbench-card" onChange={budget.reset} onSubmit={async event => {
    event.preventDefault()
    if (disabled || created) return
    setBusy(true)
    try {
      const input = { clientRequestId: draft.requestId, note: git ? t('roomsGitTitle') : healthNote,
        recurrence: { kind: 'interval', everySeconds: 60 * minutes }, preflight: git ? 'git' : 'workbench', timezone, lookAround: true,
        ...(git ? { expectedWorkspace: workspace } : {}),
        ...(review ? { reviewConsent: preview!.consent } : {}),
        ...(quiet ? { quietHours: { start, end } } : {}) }
      if (review && !await budget.check(input)) return
      await roomsRequest(`${roomPath(draft.roomId)}/reminders`, 'POST', input)
      setCreated(true); setResult(t('roomsAutomationsScheduleCreated')); onCreated?.()
    } catch (err) { setResult(String(err)) } finally { setBusy(false) }
  }}>
    <strong>{t(git ? 'roomsGitTitle' : 'roomsLocalCheck')}</strong>
    {draft.text && <p>{draft.text}</p>}
    <p>{t(review ? 'roomsGitReviewDesc' : git ? 'roomsGitDesc' : 'roomsHealthDesc')}</p>
    {git && <p className="break-all">{workspace || t('roomsGitRoot')}</p>}
    {git && !workspace && connect && <button type="button" className="rooms-run-secondary" onClick={connect}>{t('directConnectProject')}</button>}
    {!created && (!git || workspace) && <><fieldset disabled={busy} className="flex flex-wrap items-center gap-2">
      <select aria-label={t(git ? 'roomsGitTitle' : 'roomsLocalCheck')} value={minutes} onChange={e => setMinutes(Number(e.target.value))}>
        {choices.map(n => <option key={n} value={n}>{n >= 60 ? t('roomsGitHours', { n: n / 60 }) : t('roomsEveryMinutes', { n })}</option>)}
      </select>
      <label><input type="checkbox" checked={quiet} onChange={e => setQuiet(e.target.checked)} /> {t('roomsQuietLabel')}</label>
      {quiet && <><input type="time" required value={start} onChange={e => setStart(e.target.value)} />–
        <input type="time" required value={end} onChange={e => setEnd(e.target.value)} /></>}
      {timezone}
      {git && <label className="basis-full"><input type="checkbox" checked={review} onChange={event => {
        setReview(event.target.checked); setPreview(undefined); setResult('')
      }} /> {t('roomsGitReview')}</label>}
    </fieldset>
    <TrialCheck key={`${workspace}:${review}`} roomId={draft.roomId} workspace={git ? workspace : undefined}
      onReview={review ? setPreview : undefined} />
    {review && <p className="break-words" role="status">{preview ? t('roomsGitReviewPreview', preview) : t('roomsGitReviewRequired')}</p>}
    {review && budget.warning}</>}
    {result && <p role="status">{result}</p>}
    <div className="rooms-workbench-actions">
      {!created && <button type="submit" disabled={disabled}>{t(review ? 'roomsGitReviewConfirm' : 'roomsHealthConfirm')}</button>}
      <button type="button" disabled={busy} onClick={close}>{t(created ? 'roomsHealthClose' : 'roomsCancel')}</button>
    </div>
  </form>
}
