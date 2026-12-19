import { useLayoutEffect, useState } from 'react'
import { Check, LockKeyhole, RotateCw } from 'lucide-react'
import type { KundiveState, KundiveTask, KundiveWindow } from '@shared/kundive'
import type { PanelLabels } from './panel-copy'
import { recipient, targetLabel } from './PanelSetup'

export function Sharing({ task, t }: { task: Pick<KundiveTask, 'selection' | 'mode' | 'controls' | 'image' | 'includePrevious'>; t: PanelLabels }) {
  const parts = [t.instruction, task.includePrevious && t.previous, task.controls && t.controls,
    task.image && t.image, task.mode === 'operate' && t.verified]
  return <div className="sharing">
    <span>{t.share} · {parts.filter(Boolean).join(' + ')}</span>
    <strong>→ <bdi>{recipient(task.selection)}</bdi></strong>
  </div>
}

const reasons: Record<string, keyof PanelLabels> = {
  'no-controls': 'noControls', unsafe: 'unsafe', unverified: 'unverified', expired: 'expired', permissions: 'check',
  'speech-unavailable': 'speechUnavailable', 'speech-timeout': 'driveTimeout', microphone: 'micDenied',
  permission: 'speechDenied', 'too-long': 'speechLimit', empty: 'voiceError',
  stale: 'stale', changed: 'choose', model: 'choose', scope: 'access', 'invalid-plan': 'unsafe'
}

export function PanelStep({ state, t, task, target, pending, approve, resume, stop, edit }: {
  stop?: () => void; edit?: () => void
  state: KundiveState; t: PanelLabels; task?: KundiveTask; target?: KundiveWindow; pending: boolean
  approve: (id: string) => void; resume: () => void
}) {
  const { action, approvalId, expiresAt, phase, code, step } = state
  const [now, setNow] = useState(Date.now)
  useLayoutEffect(() => {
    if (phase !== 'approval') return
    setNow(Date.now())
    const timer = window.setInterval(() => setNow(Date.now()), 500)
    return () => window.clearInterval(timer)
  }, [phase, approvalId])
  const seconds = Math.ceil(((expiresAt || 0) - now) / 1000)
  const bound = task && target && task.windowId === target.id
  return <section className={`card stack step ${phase === 'listening' ? 'listening-result' : phase}`}>
    <div role="status" className="stack">
      <strong className="hud-phase">{phase === 'approval' && <LockKeyhole/>}{step > 0 && <span className="step-number">{step}</span>} {phase === 'listening' && state.message ? t.driveReply : t[phase]}</strong>
      {code && code !== 'takeover' && <p role="alert">{reasons[code] ? t[reasons[code]] : `${t.failed} · ${code}`}</p>}
      {state.message && <p dir="auto">{state.message}</p>}
    </div>
    {bound && !state.drive && <>
      <strong>{t[task.mode]} · <bdi>{targetLabel(target)}</bdi></strong>
      <p className="quote" dir="auto">{task.instruction}</p>
    </>}
    {action && <div className="action">
      <strong>{t[action.kind]} · <bdi>{action.label}</bdi></strong>
      {action.text !== undefined && <pre dir="auto">{JSON.stringify(action.text)}</pre>}
    </div>}
    {bound && !state.drive && <Sharing t={t} task={task} />}
    <div className="hud-actions">
      {stop && <button disabled={pending} onClick={stop}>{phase === 'approval' ? t.cancel : t.stop}</button>}
      {edit && phase === 'approval' && <button disabled={pending} onClick={edit}>{t.edit}</button>}
    {phase === 'paused' && <button className="primary" disabled={pending || !bound} onClick={resume}><RotateCw />{t.resume}</button>}
    {phase === 'approval' && <button key={approvalId} className="primary"
      disabled={pending || !bound || task?.mode !== 'operate' || !action?.label || !approvalId || !(seconds > 0)
        || (action.kind === 'setText' && !action.text)}
      onClick={() => { if (approvalId && expiresAt && Date.now() < expiresAt) approve(approvalId) }}>
      <Check />{seconds > 0 ? `${t.approve} · ${seconds}s` : t.expired}
    </button>}
    </div>
  </section>
}
