import { useEffect, useRef, useState, type ReactNode } from 'react'
import { ArrowUp, Eraser, LoaderCircle, Mic, SlidersHorizontal, X } from 'lucide-react'
import type { PanelLabels } from './panel-copy'
import type { usePanelVoice } from './use-panel-voice'

type Voice = ReturnType<typeof usePanelVoice>
export function DiveFloat({ voice, t, openLive, recipient, draft, change, expand, nextLabel, record, close, submit, clearMark, detail, disabled }: {
  openLive?: () => void; submit: () => void; clearMark?: () => void; detail?: ReactNode; disabled?: boolean
  voice: Voice; t: PanelLabels; recipient: string; draft: string
  change: (value: string) => void; nextLabel: string; expand: () => void; record: () => void; close: () => void
}) {
  const { status, startedAtMs, getLevel } = voice
  const recording = status === 'recording'
  const orb = useRef<SVGSVGElement>(null)
  const transcript = useRef<HTMLOutputElement>(null)
  useEffect(() => {
    const node = transcript.current
    if (node) node.scrollTop = node.scrollHeight
  }, [voice.partial])
  const [seconds, setSeconds] = useState(0)
  const [levels, setLevels] = useState<number[]>(Array(7).fill(0))
  useEffect(() => {
    if (!recording) return
    const timer = window.setInterval(() => {
      setSeconds(Math.max(0, Math.floor((Date.now() - startedAtMs) / 1000)))
      const level = Math.min(1, getLevel() * 3)
      setLevels(old => [...old.slice(1), level])
      orb.current?.style.setProperty('--pulse', String(1 + level * .14))
    }, 100)
    return () => window.clearInterval(timer)
  }, [recording, startedAtMs, getLevel])
  if (status === 'idle') return <>
    <div className="dive-bar glass">
      <input autoFocus className="dive-open" aria-label={t.prompt} aria-describedby={detail ? 'dive-detail' : undefined} placeholder={t.control} value={draft} onChange={e => change(e.target.value)}
        onKeyDown={e => {
          if (disabled || e.key !== 'Enter' || e.nativeEvent.isComposing || e.keyCode === 229 || e.repeat || !draft.trim()) return
          e.preventDefault()
          submit()
        }} />
      {clearMark && <button className="dive-clear" title={t.clearAnnotation} aria-label={t.clearAnnotation} onClick={clearMark}><Eraser /></button>}
      {openLive && !draft.trim() && <button className="live-entry" title="KunDive Live · ASR / WebRTC" onClick={openLive}>Live</button>}
      <button className="dive-setup" aria-label={t.title} title={t.title} onClick={expand}><SlidersHorizontal /></button>
      {draft.trim() ? <button className="dive-send" disabled={disabled} aria-label={nextLabel} title={nextLabel} onClick={submit}><ArrowUp /></button>
        : <button className="dive-record" aria-label={t.record}
          title={voice.system ? t.systemHint : recipient ? `${t.audio} ${recipient}` : t.configure} onClick={record}><Mic /></button>}
      <button className="dive-close" aria-label={t.close} onClick={close}><X /></button>
    </div>
    {detail && <div className="dive-detail glass" id="dive-detail">{detail}</div>}
  </>
  return <div className="dive-voice">
    <svg ref={orb} className="dive-orb" viewBox="0 0 80 80" aria-hidden="true">
      <defs>
        <radialGradient id="ice" cx="52%" cy="37%" r="64%">
          <stop stopColor="#c4e6f2"/><stop offset=".58" stopColor="#a1c4dc"/><stop offset=".8" stopColor="#b4cef1"/><stop offset="1" stopColor="#f3fcff"/>
        </radialGradient>
        <filter id="rim"><feGaussianBlur stdDeviation="3"/></filter>
        <path id="bloom" d="M15 19 Q22 -1 42 9 Q64 4 67 29 Q83 44 65 58 Q58 79 36 70 Q14 76 12 53 Q-4 35 15 19Z"/>
      </defs>
      <use href="#bloom" fill="url(#ice)" stroke="white"/>
      <use href="#bloom" fill="none" stroke="#fff" strokeWidth="6" opacity=".8" filter="url(#rim)"/>
      <path fill="#344455" d="M31 35 Q29 27 37 30 L49 34 Q56 38 49 42 L44 44 L42 50 Q37 56 34 49Z"/>
    </svg>
    <div className="glass dive-status">{!recording && <LoaderCircle className="hud-spin" />}<span role="status">{recording ? t.listening.replace(/…$/, '') : voice.label}</span>
      <button aria-label={recording ? t.stop : t.cancel} onClick={recording ? voice.finishRecording : voice.cancel}>{recording ? <i/> : <X/>}</button>
      {recording && <button aria-label={t.cancel} onClick={voice.cancel}><X/></button>}
    </div>
    {recording && <div className="glass dive-time"><span className="hud-wave" aria-hidden="true">{levels.map((level, i) => <i key={i} style={{ height: 3 + level * 14 }} />)}</span><time>{String(Math.floor(seconds / 60)).padStart(2, '0')}:{String(seconds % 60).padStart(2, '0')}</time><span>·</span><bdi>{recipient}</bdi></div>}
    {voice.partial && <output className="glass dive-transcript" dir="auto" ref={transcript}>{voice.partial}</output>}
  </div>
}
