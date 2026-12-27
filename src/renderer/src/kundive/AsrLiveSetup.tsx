import { useState } from 'react'
import { VoiceOptions, type VoicePrefs } from './VoiceOptions'
import { Radio } from 'lucide-react'
import { APP_LOCALE_OPTIONS, isAppLocale } from '@shared/app-locales'
import type { KundiveConfig, KundiveDriveRequest, KundiveMode, KundiveModel, KundivePanelApi,
  KundivePermissions, KundiveWindow } from '@shared/kundive'
import { emptyScope, ModelPicker, Permissions, permitted, WindowPicker } from './PanelSetup'
import { Sharing } from './PanelStep'
import type { PanelLabels } from './panel-copy'

type Props = {
  api: KundivePanelApi
  config: KundiveConfig
  model?: KundiveModel
  t: PanelLabels
  loading: boolean
  initialLanguage: string
  readOnlyHint: string
  settings(): void
  select(selection: KundiveConfig['selection']): void
  start(target: KundiveWindow, request: KundiveDriveRequest): void
}

// A fresh setup per call. Listing windows uses the normal model's grant, not
// live-windows (which is exclusively for the native WebRTC providers).
export function AsrLiveSetup({ api, config, model, t, loading, initialLanguage, readOnlyHint, settings, select, start }: Props) {
  const [target, setTarget] = useState<KundiveWindow>()
  const [access, setAccess] = useState<KundivePermissions>()
  const [scope, setScope] = useState(emptyScope)
  const [mode, setMode] = useState<KundiveMode>('guide')
  const [language, setLanguage] = useState(initialLanguage)
  const [mic, setMic] = useState(false)
  const [prefs, setPrefs] = useState<VoicePrefs>({})
  const [remember, setRemember] = useState(false)
  function revoke() {
    setMic(false)
    setRemember(false)
    setPrefs({})
  }
  const [speak, setSpeak] = useState(true)
  const languages = APP_LOCALE_OPTIONS.filter(({ value }) => !config.speech.languages || config.speech.languages.includes(value))
  const supported = config.speech.system && languages.some(item => item.value === language)
  const eligible = !loading && supported && target && permitted(scope, mode, model, access) &&
    (mode === 'guide' || scope.controls) && (mode !== 'operate' || config.canOperate)
  const task = { selection: config.selection, revision: config.revision, mode, ...scope }
  function choose(next?: KundiveWindow) {
    setTarget(next)
    setScope(emptyScope)
    revoke()
  }
  function begin() {
    if (!mic || !eligible || !target || !isAppLocale(language)) return
    start(target, { ...task, ...prefs, ...(remember && scope.image && { rememberFrames: true }),
      windowId: target.id, language, asrLive: { microphone: true, speak } })
  }
  return <>
    <section className="card stack">
      <p>{t.asrInfo}</p>
      {loading ? <small role="status">…</small> : <ModelPicker config={config} model={model} t={t} setup={settings}
        select={next => { choose(); setAccess(undefined); select(next) }} />}
      {config.speech.system && languages.length ? <label className="line">{t.system}
        <select aria-label={t.chooseLanguage} value={supported ? language : ''}
          onChange={e => { setLanguage(e.target.value); revoke() }}>
          {!supported && <option disabled value="">{t.chooseLanguage}</option>}
          {languages.map(item => <option key={item.value} value={item.value}>{item.label}</option>)}
        </select></label> : <small role="alert">{t.speechUnavailable}</small>}
      <small>{t.systemHint}</small>
    </section>
    {model && !loading && supported && <>
      <section className="card stack">
        <div className="segments">
          {(['guide', 'rehearse', 'operate'] as const).map(item => <button key={item} aria-pressed={mode === item}
            disabled={item === 'operate' && !config.canOperate}
            onClick={() => { setMode(item); revoke(); setScope(emptyScope) }}>{item === 'guide' ? t.liveChat : t[item]}</button>)}
        </div>
        {!config.canOperate && <small>{readOnlyHint}</small>}
        <WindowPicker api={api} t={t} target={target} choose={choose} autoList={false} disabled={false} />
        <Permissions api={api} t={t} windows={config.platform === 'win32'} permissions={access} mode={mode} model={model}
          scope={scope} update={next => { setAccess(next); setScope(emptyScope); revoke() }}
          change={next => { setScope(next); revoke() }} />
        {mode === 'rehearse' && <small>{t.needs} {t.controls}</small>}
        <small>{t.liveDriveHint}</small>
      </section>
      <fieldset className="card stack live-consent" disabled={!target}>
        <Sharing task={task} t={t} />
        {mode === 'guide' && <small>{t.asrContext}</small>}
        <label><input type="checkbox" checked={speak} onChange={e => setSpeak(e.target.checked)} />{t.speak}</label>
        {scope.image && model.vision && <label><input type="checkbox" checked={remember}
          onChange={e => setRemember(e.target.checked)} />{t.frameConsent}</label>}
        <VoiceOptions t={t} windows={config.platform === 'win32'} prefs={prefs} change={setPrefs} />
        <label><input type="checkbox" disabled={!eligible} checked={mic} onChange={e => setMic(e.target.checked)} />{t.asrConsent}</label>
        <small>{prefs.keepListening ? t.backgroundOn : t.liveLimit}</small>
        <button className="primary" disabled={!eligible || !mic} onClick={begin}><Radio />{t.liveStart}</button>
      </fieldset>
    </>}
  </>
}
