import type { KundiveDriveState, VoiceLatency } from '@shared/kundive'
import type { PanelLabels } from './panel-copy'

export function stopKey(windows: boolean) {
  return windows ? 'Ctrl+Shift+F8' : '⌘⇧F8'
}

export type VoicePrefs = { wakeWord?: true; keepListening?: true }

export function VoiceOptions({ t, windows, prefs, change, background = true, drive = true }: {
  t: PanelLabels; windows: boolean; prefs: VoicePrefs; change(prefs: VoicePrefs): void
  background?: boolean; drive?: boolean
}) {
  return <>
    {drive && <label><input type="checkbox" checked={!!prefs.wakeWord} onChange={e => {
      const next = { ...prefs }
      if (e.target.checked) next.wakeWord = true
      else delete next.wakeWord
      change(next)
    }} />{t.wakeGate}</label>}
    {background && <label><input type="checkbox" checked={!!prefs.keepListening} onChange={e => {
      const next = { ...prefs }
      if (e.target.checked) next.keepListening = true
      else delete next.keepListening
      change(next)
    }} />{t.keepListening} · {stopKey(windows)}</label>}
  </>
}

export function VoiceStats({ t, drive, audio }: { t: PanelLabels; drive?: KundiveDriveState; audio?: VoiceLatency }) {
  const time = (name: string, stats?: VoiceLatency) => stats &&
    `${name} ${stats.lastMs} ms · ${t.mean} ${stats.meanMs} ms (n=${stats.samples})`
  const data = [drive?.wakeWord && t.wakeGate,
    drive?.frameCount !== undefined && `${t.frameCount} ${drive.frameCount}`,
    drive?.taskCount && `${t.taskCount} ${drive.taskCount}`,
    time(t.firstStep, drive?.latency), time(t.firstAudio, audio)
  ].filter(Boolean)
  return data.length ? <small>{data.join(' · ')}</small> : null
}
