import { AudioLines, Mic, SlidersHorizontal, Volume2, X } from 'lucide-react'
import { APP_LOCALE_OPTIONS, isAppLocale } from '@shared/app-locales'
import type { PanelLabels } from './panel-copy'
import type { usePanelVoice } from './use-panel-voice'

type Voice = ReturnType<typeof usePanelVoice>
export function PanelVoice({ voice, t, windows, recipient, setup, provider, changeSource }: {
  voice: Voice; t: PanelLabels; windows: boolean; recipient: string; setup: () => void
  provider: string; changeSource?: () => void
}) {
  const { replies, busy, status, shortcut, live, system, ready, languages } = voice
  const canHold = ready && !live && status !== 'transcribing'
  const modifiers = windows ? 'Ctrl+Shift+' : '⌃⇧'
  const shortcutLabel = shortcut ? modifiers + shortcut.slice(3) : ''
  const installed = APP_LOCALE_OPTIONS.filter(({ value }) => !languages || languages.includes(value))
  const languageAvailable = installed.some(({ value }) => value === voice.language)
  const languagePicker = <select aria-label={t.chooseLanguage} disabled={busy}
    value={languageAvailable ? voice.language : ''} onChange={e => {
      const lang = e.target.value
      if (isAppLocale(lang)) { voice.clearError(); voice.setLanguage(lang) }
    }}>
    {!languageAvailable && <option value="" disabled>{t.chooseLanguage}</option>}
    {installed.map(({ value, label }) => <option key={value} value={value}>{label}</option>)}
  </select>
  return <div className="voice">
    <div className="line">
      {recipient ? <span className="subtle" title={system ? t.systemHint : undefined}>{t.audio} <bdi>{recipient}</bdi></span>
        : <button className="link" onClick={setup}>{t.configure}</button>}
      {windows && system && installed.length > 0 && languagePicker}
      {replies.speaking && <button onClick={replies.cancel}><Volume2 />{t.stop}</button>}
    </div>
    <details>
      <summary title={t.options}><SlidersHorizontal />{t.options}</summary>
      <div className="options stack">
        {changeSource && <>
          {!windows && system && <label className="line">{t.system}{languagePicker}</label>}
          <p>{t.systemHint}</p>
          {provider ? <label><input type="checkbox" disabled={busy} checked={!system}
            onChange={changeSource} />{t.audio} <bdi>{provider}</bdi></label>
            : <button className="link" disabled={busy} onClick={setup}>{t.configure}</button>}
        </>}
        <label><input type="checkbox" checked={replies.enabled} disabled={!replies.available}
          onChange={e => replies.setEnabled(e.target.checked)} />{t.speak}{!replies.available && ` · ${t.noVoice}`}</label>
        <label className="line">{t.shortcut}
          <select disabled={busy} value={shortcut} onChange={e => voice.setShortcut(e.target.value)}>
            <option value="">{t.off}</option>
            {[...'ABCDEFGHIJKLMNOPQRSTUVWXYZ'].map(key => <option key={key} value={`Key${key}`}>{modifiers}{key}</option>)}
          </select>
        </label>
        <p id="live-hint">{system ? t.systemLiveHint : t.liveHint}</p>
        <button className={live ? 'danger' : ''} aria-pressed={live} aria-describedby="live-hint"
          disabled={!live && (!ready || busy)} onClick={live ? voice.cancel : voice.beginLive}>
          <AudioLines />{live ? t.cancel : t.live}{recipient && <> · {t.audio} <bdi>{recipient}</bdi></>}
        </button>
      </div>
    </details>
    {windows && system && installed.length === 0 && <small className="voice-unavailable" role="status">{t.missingLanguage}</small>}
    {windows && system && !ready && languages === undefined && <small className="voice-unavailable" role="status">{t.speechUnavailable}</small>}
    <div className="line mic-row">
      {system ? <button className={`mic ${busy ? 'listening' : ''}`} aria-pressed={status === 'recording'}
        disabled={!ready || (busy && status !== 'recording')}
        onClick={busy ? voice.finishRecording : () => voice.press('capsule')}>
        {busy ? <AudioLines /> : <Mic />}<span aria-live="polite">{voice.label}</span>
        {!busy && shortcut && <kbd>{shortcutLabel}</kbd>}
      </button> : <button className={`mic ${busy ? 'listening' : ''}`} disabled={!canHold} aria-pressed={status === 'recording'}
        onPointerDown={e => {
          if (e.button !== 0 || !e.isPrimary) return
          e.currentTarget.setPointerCapture(e.pointerId)
          voice.press(e.pointerId)
        }}
        onPointerUp={e => voice.release(e.pointerId)} onPointerCancel={e => voice.release(e.pointerId, true)}
        onLostPointerCapture={e => voice.release(e.pointerId, true)}
        onKeyDown={e => {
          if (e.code !== 'Space' && e.code !== 'Enter') return
          e.preventDefault()
          if (!e.repeat) voice.press(e.code)
        }} onBlur={() => { voice.release('Space', true); voice.release('Enter', true) }}>
        {busy ? <AudioLines /> : <Mic />}<span aria-live="polite">{live && `${t.live} · `}{voice.label}</span>
        {!busy && shortcut && <kbd>{shortcutLabel}</kbd>}
      </button>}
      {busy && <button className="danger" onClick={voice.cancel}><X />{t.cancel}</button>}
    </div>
    {voice.error && <p role="alert">{voice.error}</p>}
  </div>
}
