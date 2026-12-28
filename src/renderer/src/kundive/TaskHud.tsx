import { ArrowRight, Check, Folder, LoaderCircle, Mic, X } from 'lucide-react'
import type { KundiveState, KundiveTask, KundiveWindow } from '@shared/kundive'
import type { PanelLabels } from './panel-copy'
import { targetLabel } from './PanelSetup'


export function DraftHud({ t, target, draft, change, collapse, record, preview, recipient }: {
  t: PanelLabels; target?: KundiveWindow; draft: string; change: (value: string) => void
  collapse: () => void; record: () => void; preview: () => void; recipient: string
}) {
  const length = draft.trim().length
  const valid = length > 0 && length <= 4000
  return <section className="glass hud hud-draft">
    <div className="line"><button className="hud-target" onClick={preview}><Folder/><bdi>{target ? targetLabel(target) : t.target}</bdi></button>
      <button className="close dive-collapse" aria-label={t.collapse} onClick={collapse}><X/></button></div>
    <textarea autoFocus dir="auto" aria-label={t.prompt} placeholder={t.prompt} value={draft} onChange={e => change(e.target.value)}
      onKeyDown={e => {
        if (e.nativeEvent.isComposing) return
        if (e.key === 'Escape') collapse()
        if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); if (valid) preview() }
      }}/>
    <div className="line"><button title={recipient ? `${t.audio} ${recipient}` : t.configure} onClick={record}><Mic/>{t.retake}</button>
      {length > 4000 && <small role="alert">{length}/4000</small>}
      <button className="hud-primary" disabled={!valid} onClick={preview}>{t.previewTask}<ArrowRight/></button></div>
  </section>
}

export function ProgressHud({ t, state, stop, stopping, task, target }: {
  t: PanelLabels; state: KundiveState; stop: () => void; stopping: boolean
  task?: KundiveTask; target?: KundiveWindow
}) {
  const current = task?.desktop ? state.desktopTarget : target && target.id === task?.windowId ? target : undefined
  const position = state.script ? `${state.script.position}/${state.script.total}` : state.step
  return <section className="glass hud hud-progress">
    <div className="line"><LoaderCircle className="hud-spin"/><strong role="status">{t[state.phase]}{state.step > 0 && ` · ${position}`}</strong>
      <button onClick={stop} disabled={stopping}>{t.stop}</button></div>
    {task && current && <div className="hud-context">
      <bdi title={targetLabel(current)}>{targetLabel(current)}</bdi>
      <bdi title={task.instruction}>{task.instruction}</bdi>
    </div>}
    <div className="hud-track" aria-hidden="true"/>
  </section>
}

export function ResultHud({ t, state, expand, collapse }: {
  t: PanelLabels; state: KundiveState; expand: () => void; collapse: () => void
}) {
  return <section className="glass hud-result">
    <Check/><strong role="status" dir="auto" title={state.message}>{state.message || t.done}</strong>
    <button className="hud-details" onClick={expand}>{t.details}<ArrowRight/></button><button className="close" aria-label={t.collapse} onClick={collapse}><X/></button>
  </section>
}
