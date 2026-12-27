import { Pause, Play, Repeat, Square } from 'lucide-react'
import { useSyncExternalStore, type ReactElement } from 'react'
import { useTranslation } from 'react-i18next'
import type { ModelPlayback } from './model-playback'

export function ModelTimeline({ player, disabled }: { player: ModelPlayback; disabled: boolean }): ReactElement {
  const { t } = useTranslation('common')
  useSyncExternalStore(player.subscribe, player.snapshot)
  const playLabel = t(player.playing ? 'designModelEditPause' : 'designModelEditPlay')
  const reset = t('designModelEditStop')
  const loop = t('designModelEditLoop')
  return <fieldset disabled={disabled} className="model-timeline absolute inset-x-2 bottom-2 mx-auto flex max-w-lg flex-wrap items-center gap-1 rounded-xl border border-ds-border bg-ds-card/95 p-1.5 text-xs text-ds-ink shadow-sm">
    <select aria-label={t('designModelEditClip')} className="min-w-16 flex-1 truncate bg-transparent" value={player.index} onChange={e => player.play(Number(e.target.value))}>
      {player.clips.map((clip, i) => <option key={clip.uuid} value={i}>{clip.name}</option>)}
    </select>
    <button type="button" title={playLabel} aria-label={playLabel} onClick={() => player.playing ? player.pause() : player.play()}>{player.playing ? <Pause size={15} /> : <Play size={15} />}</button>
    <button type="button" title={reset} aria-label={reset} disabled={!player.active} onClick={() => player.stop()}><Square size={14} /></button>
    <button type="button" title={loop} aria-label={loop} aria-pressed={player.loop} onClick={() => player.setLoop(!player.loop)}><Repeat size={15} /></button>
    <select aria-label={t('designModelEditSpeed')} className="bg-transparent" value={player.speed} onChange={e => player.setSpeed(Number(e.target.value))}>
      {[...new Set([0.25, 0.5, 0.75, 1, 1.25, 1.5, 2, player.speed])].sort((a,b) => a-b).map(n => <option key={n} value={n}>{n}×</option>)}
    </select>
    <div className="flex w-full items-center gap-2 px-1 tabular-nums">
      <input type="range" min={0} max={player.duration} step="any" aria-label={t('designModelEditSeek')} className="min-w-0 flex-1" value={player.time()} onChange={e => player.seek(e.target.valueAsNumber)} />
      <span>{player.time().toFixed(2)} / {player.duration.toFixed(2)} s</span>
    </div>
  </fieldset>
}
