import { useLayoutEffect, useState } from 'react'
import { Check, LockKeyhole, RotateCw } from 'lucide-react'
import { isDesktopBrowserTask, type KundiveState, type KundiveTask, type KundiveWindow } from '@shared/kundive'
import type { PanelLabels } from './panel-copy'
import { recipient, targetLabel } from './PanelSetup'

export function Sharing({ task, t }: { task: Pick<KundiveTask, 'desktop' | 'selection' | 'mode' | 'controls' | 'image' | 'includePrevious'>; t: PanelLabels }) {
  const parts = [t.instruction, task.desktop && t.windowNames, task.includePrevious && t.previous, task.controls && t.controls,
    task.image && t.image, task.mode === 'operate' && t.verified]
  return <div className="sharing">
    <span>{t.share} · {parts.filter(Boolean).join(' + ')}</span>
    <strong>→ <bdi>{recipient(task.selection)}</bdi></strong>
  </div>
}

const reasons: Record<string, keyof PanelLabels> = {
  shortcut: 'keyBusy', 'live-codec': 'liveCodec', 'live-failed': 'liveFailure', 'live-timeout': 'liveTimeout',
  'no-progress': 'noProgress', limit: 'stepLimit', unavailable: 'failed',
  'no-target': 'noTarget', 'no-controls': 'noControls', unsafe: 'unsafe', unverified: 'unverified', expired: 'expired', permissions: 'check',
  'speech-unavailable': 'speechUnavailable', 'speech-timeout': 'driveTimeout', microphone: 'micDenied',
  permission: 'speechDenied', 'too-long': 'speechLimit', empty: 'voiceError',
  stale: 'stale', changed: 'choose', model: 'choose', scope: 'access', 'invalid-plan': 'unsafe'
}

export function stepError(t: PanelLabels, code: string) {
  return reasons[code] ? t[reasons[code]] : `${t.failed} · ${code}`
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
  const bound = task && (task.desktop ? task.windowId === 0 && task.controls : target && task.windowId === target.id)
  const current = task?.desktop ? state.desktopTarget : target
  // A launch is bound to the local system handler, not a window or a model proposal.
  const browser = task && (state.drive
    ? action?.kind === 'openBrowser' && state.drive.ready && !state.drive.speaking && !state.drive.tentative &&
      isDesktopBrowserTask({ ...task, instruction: state.drive.instruction })
    : isDesktopBrowserTask(task))
  const identified = action?.kind === 'openBrowser'
    ? browser && !state.desktopTarget && action.text === undefined && !!action.label.trim()
    : !browser && current && (!task?.desktop || (current.app.trim() && current.title.trim()))
  const steps = action ? [action, ...(task?.mode === 'rehearse' ? state.preview ?? [] : [])] : []
  const receipt = state.verifiedCount !== undefined && (phase === 'done' || phase === 'listening')
  const position = state.script ? `${state.script.position}/${state.script.total}` : step
  return <section className={`card stack step ${phase === 'listening' ? 'listening-result' : phase}`}>
    <div role="status" className="stack">
      <strong className="hud-phase">{phase === 'approval' && <LockKeyhole/>}{step > 0 && <span className="step-number">{position}</span>} {receipt ? t.actionReceipt : state.awaitingAnswer ? t.driveQuestion : phase === 'listening' && state.message ? t.driveReply : t[phase]}</strong>
      {code && code !== 'takeover' && <p role="alert">{stepError(t, code)}</p>}
      {state.message && <p dir="auto">{state.message}</p>}
    </div>
    {bound && !state.drive && <>
      {current && <strong>{t[task.mode]} · <bdi>{targetLabel(current)}</bdi></strong>}
      <p className="quote" dir="auto">{task.instruction}</p>
    </>}
    {steps.map((item, index) => <div className="action" key={index}>
      {steps.length > 1 && <span className="step-number">{index + 1}. </span>}
      <strong>{t[item.kind]} · <bdi>{item.label}</bdi></strong>
      {item.kind === 'press' && typeof item.desired === 'boolean' && <b> · {item.desired ? t.turnOn : t.turnOff}</b>}
      {item.text !== undefined && <pre dir="auto">{JSON.stringify(item.text)}</pre>}
    </div>)}
    {bound && !state.drive && (browser ? <small>{t.localBrowser}</small> : <Sharing t={t} task={task} />)}
    <div className="hud-actions">
      {stop && <button disabled={pending} onClick={stop}>{phase === 'approval' ? t.cancel : t.stop}</button>}
      {edit && phase === 'approval' && <button disabled={pending} onClick={edit}>{t.edit}</button>}
    {phase === 'paused' && <button className="primary" disabled={pending || !bound} onClick={resume}><RotateCw />{t.resume}</button>}
    {phase === 'approval' && <button key={approvalId} className="primary"
      disabled={pending || !bound || !identified || task?.mode !== 'operate' || !action?.label || !approvalId || !(seconds > 0)
        || (action.kind === 'press' && typeof action.desired !== 'boolean') || (action.kind === 'setText' && !action.text)}
      onClick={() => { if (approvalId && expiresAt && Date.now() < expiresAt) approve(approvalId) }}>
      <Check />{seconds > 0 ? `${t.approve} · ${seconds}s` : t.expired}
    </button>}
    </div>
  </section>
}
