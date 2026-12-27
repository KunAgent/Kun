import { useLayoutEffect, useRef } from 'react'
import { AppWindow, AudioLines, CircleStop, LoaderCircle, Mic, Pause } from 'lucide-react'
import type { KundiveState, KundiveTask, KundiveWindow } from '@shared/kundive'
import type { PanelLabels } from './panel-copy'
import { targetLabel } from './PanelSetup'
import { PanelStep, Sharing } from './PanelStep'
import { stopKey, VoiceStats } from './VoiceOptions'

type DriveProps = {
  t: PanelLabels
  words: string
  windows: boolean
  state: KundiveState
  task?: KundiveTask
  target?: KundiveWindow
  failed: boolean
  pending: boolean
  stopping: boolean
  pause(): void
  stop(): void
  approve(id: string): void
  resume(): void
}

export function DriveHud({ t, words, windows, state, task, target, failed, pending, stopping, pause, stop, approve, resume }: DriveProps) {
  const { drive, phase } = state
  const transcript = useRef<HTMLOutputElement>(null)
  useLayoutEffect(() => {
    const el = transcript.current
    if (el) el.scrollTop = el.scrollHeight
  }, [drive?.partial, drive?.instruction])
  if (!drive) return null
  const bound = task && (task.desktop || (target && target.id === task.windowId))
  const destination = task?.desktop ? state.desktopTarget : target
  const busy = pending || (!drive.ready && !drive.suspended) || drive.speaking || drive.tentative
  const showStep = phase !== 'listening' || state.message || state.action
  const hearing = drive.speaking || !!drive.partial
  const current = drive.tentative ? t.driveTentative : t.driveAccepted
  return <section className="panel drive-hud" aria-label={t.drive}>
    <header className="line">
      <strong className="drive-mic" role="status" data-speaking={drive.speaking}>
        {drive.suspended ? <Pause /> : !drive.ready ? <LoaderCircle className="hud-spin" /> : drive.speaking ? <AudioLines /> : <Mic />}
        {drive.suspended ? t.paused : drive.ready ? t.listening : t.starting}
      </strong>
      <button disabled={stopping || !drive.ready || phase === 'paused'} onClick={pause}><Pause />{t.drivePause}</button>
      <button className="danger" disabled={stopping} onClick={stop}><CircleStop />{t.stop}</button>
    </header>
    <main className="stack">
      {failed && <p role="alert">{t.failed}</p>}
      <div className={`card stack drive-context${!showStep && !drive.instruction ? ' drive-wait' : ''}`}>
        {bound && <div className="drive-target"><AppWindow /><strong>{t[task.mode]}</strong><bdi>{destination ? targetLabel(destination) : t.desktop}</bdi></div>}
        {state.keepListening && <strong role="status">{t.backgroundOn} · <kbd>{stopKey(windows)}</kbd></strong>}
        <VoiceStats t={t} drive={drive} />
        <div className="drive-caption">
          <output ref={transcript} dir="auto" className="drive-transcript" aria-label={hearing ? t.system : current}>
            {hearing ? drive.partial || t.transcribing : drive.instruction || t.prompt}
          </output>
          {!showStep && !drive.instruction && !hearing && !state.keepListening && <small>{task?.desktop ? t.desktopDrive : t.driveHint}</small>}
        </div>
        {hearing && drive.instruction && <div className="drive-instruction">
          <small>{current}</small>
          <bdi>{drive.instruction}</bdi>
        </div>}
      </div>
      {showStep && <PanelStep state={state} t={t} task={task} target={target}
        pending={busy || (phase === 'approval' && !drive.instruction.trim())} approve={approve} resume={resume} />}
      {bound && (state.action?.kind === 'openBrowser' ? <small>{t.localBrowser}</small> : <Sharing t={t} task={task} />)}
    </main>
    <footer className="line"><span>{drive.suspended ? t.driveSuspended : state.code === 'takeover' ? t.driveTakeover : words}</span><kbd>Esc ×2</kbd></footer>
  </section>
}
