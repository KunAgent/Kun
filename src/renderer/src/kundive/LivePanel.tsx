import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { AppWindow, ArrowLeft, AudioLines, CircleStop, LoaderCircle, Mic, Radio, VolumeX, X } from 'lucide-react'
import { APP_LOCALE_OPTIONS, isAppLocale } from '@shared/app-locales'
import { GEMINI_LIVE_MODEL } from '@shared/kundive'
import type { KundiveConfig, KundiveDriveRequest, KundiveLiveRequest, KundiveLiveStatus, KundivePanelApi, KundivePermissions,
  KundiveState, KundiveTask, KundiveWindow } from '@shared/kundive'
import type { PanelLabels } from './panel-copy'
import { targetLabel, WindowPicker } from './PanelSetup'
import { PanelStep, Sharing, stepError } from './PanelStep'
import { AsrLiveSetup } from './AsrLiveSetup'
import { stopKey, VoiceOptions, VoiceStats, type VoicePrefs } from './VoiceOptions'
import { Circle, MoveUpRight, Square } from 'lucide-react'

function Caption({ label, text }: { label: string; text: string }) {
  const ref = useRef<HTMLOutputElement>(null)
  useLayoutEffect(() => {
    if (ref.current) ref.current.scrollTop = ref.current.scrollHeight
  }, [text])
  return <section className="card stack"><small>{label}</small>
    <output ref={ref} className="drive-transcript" dir="auto">{text || '…'}</output>
  </section>
}

type Props = {
  api: KundivePanelApi
  config: KundiveConfig
  t: PanelLabels
  state: KundiveState
  initialLanguage: string
  asr: boolean
  loading: boolean
  switchMode(mode: 'asr' | 'webrtc'): void
  select(selection: KundiveConfig['selection']): void
  readOnlyHint: string
  back(): void
  close(): void
  stop(): Promise<boolean>
  settings(): void
}

type Mode = 'liveChat' | 'rehearse' | 'operate'

// The call has its own consent and approval lifecycle. Never build an instruction
// from a caption, or carry the selected window or control grant into another call.
export function LivePanel({ api, config, t, state, back, close, stop, settings, readOnlyHint, initialLanguage,
  asr, loading, switchMode, select }: Props) {
  const accounts = config.liveAccounts ?? []
  const [index, setIndex] = useState(accounts.length === 1 ? 0 : -1)
  const account = accounts[index]
  const vendor = account?.model === GEMINI_LIVE_MODEL ? 'Google Gemini' : 'OpenAI'
  const [target, setWindow] = useState<KundiveWindow>()
  const [access, setAccess] = useState<KundivePermissions>()
  const [checking, setChecking] = useState(false)
  const [mic, setMic] = useState(false)
  const [image, setImage] = useState(false)
  const [mode, setMode] = useState<Mode>('liveChat')
  const [language, setLanguage] = useState(initialLanguage)
  const [consent, setConsent] = useState(false)
  const [prefs, setPrefs] = useState<VoicePrefs>({})
  const [match, setMatch] = useState(false)
  const windows = config.platform === 'win32'
  const [task, setTask] = useState<KundiveTask>()
  const [pending, setPending] = useState(false)
  const [error, setError] = useState<string>()
  const [status, setStatus] = useState<KundiveLiveStatus>()
  const consumed = useRef(new Set<string>())
  // A retry may start from a previous stopped/error state. Only a new Main
  // event can end this attempt, even if the IPC promise is still pending.
  const [startingFrom, setStartingFrom] = useState<KundiveState>()
  const attempt = useRef(0)
  const active = !!state.live || !!startingFrom
  const planner = config.models.find(m => m.providerId === config.selection.providerId &&
    m.accountId === config.selection.accountId && m.model === config.selection.model)
  const languages = APP_LOCALE_OPTIONS.filter(({ value }) => !config.speech.languages || config.speech.languages.includes(value))
  const supported = languages.some(item => item.value === language)
  const eligible = planner && config.speech.system && supported && access?.accessibility &&
    (mode !== 'operate' || (config.canOperate && access.input))
  const canStart = !checking && !!target && !!account && access?.screen && mic && image &&
    (mode === 'liveChat' || (eligible && consent))
  const choose = useCallback((target?: KundiveWindow) => {
    setWindow(target)
    setMic(false)
    setImage(false)
    setConsent(false)
    setPrefs({})
    setMatch(false)
    setError(undefined)
  }, [])
  const reset = useCallback((message?: string) => {
    attempt.current++
    setStatus(undefined)
    setStartingFrom(undefined)
    choose()
    setAccess(undefined)
    setTask(undefined)
    setMode('liveChat')
    setPending(false)
    setError(message)
  }, [choose])
  useEffect(() => asr ? undefined : api.onLive(setStatus), [api, asr])
  useEffect(() => {
    function escape(event: KeyboardEvent) {
      if (active && event.key === 'Escape' && !event.repeat) void stop().then(ok => { if (!ok) close() })
    }
    window.addEventListener('keydown', escape)
    return () => window.removeEventListener('keydown', escape)
  }, [active, stop, close])
  useEffect(() => {
    if (startingFrom && state !== startingFrom && ['stopped', 'error', 'done'].includes(state.phase)) {
      const reason = state.code && stepError(t, state.code)
      reset([reason, state.verifiedCount && state.message].filter(Boolean).join(' ') || undefined)
    }
  }, [state, startingFrom, reset, t])

  async function check(kind: 'screen' | 'accessibility' | 'input') {
    setChecking(true)
    if (kind === 'screen') choose()
    setConsent(false)
    setError(undefined)
    try {
      const result = await api.permissions(kind === 'screen' ? 'live-screen' : kind)
      setAccess(result)
      if (!result.screen) choose()
      if (!result[kind]) setError(`${t[kind]} · ${t.denied}`)
    } catch { setError(t.failed) } finally { setChecking(false) }
  }
  function begin() {
    consumed.current.clear()
    setStartingFrom(state)
    setError(undefined)
    return ++attempt.current
  }
  async function startAsr(window: KundiveWindow, request: KundiveDriveRequest) {
    if (!asr || active || loading) return
    const token = begin()
    setWindow(window)
    setMode(request.mode === 'guide' ? 'liveChat' : request.mode)
    setTask({ ...request, instruction: '' })
    try { await api.startDrive(request) }
    catch { if (attempt.current === token) reset(t.failed) }
  }
  async function start() {
    if (asr || !canStart || !target || !account || active) return
    let drive: KundiveLiveRequest['drive']
    if (mode !== 'liveChat') {
      if (!isAppLocale(language)) return
      drive = { selection: config.selection, language, mode, controls: true,
        ...(match && { matchTarget: true }), ...(prefs.wakeWord && { wakeWord: true }) }
      setTask({ selection: config.selection, windowId: target.id, mode, controls: true, image: false,
        revision: config.revision, instruction: '' })
    }
    const token = begin()
    try {
      await api.startLive({
        windowId: target.id, revision: config.revision, microphone: true, image: true,
        selection: { providerId: account.providerId, accountId: account.accountId, model: account.model },
        ...(prefs.keepListening && { keepListening: true }), ...(drive && { drive })
      })
    } catch { if (attempt.current === token) reset(t.liveFailure) }
  }

  const drive = state.live && state.drive
  const ready = asr ? !!state.asrLive && drive?.ready : status?.ready
  const speaking = asr ? drive?.speaking : status?.speaking
  const busy = pending || !ready || speaking || !drive?.ready || drive.speaking || drive.tentative || !task ||
    task.windowId !== target?.id || (state.phase === 'approval' && (!drive.instruction.trim() || !config.canOperate ||
      task.mode !== 'operate' || !state.approvalId || consumed.current.has(state.approvalId)))
  async function command(approve?: string) {
    if (busy || (approve && (approve !== state.approvalId || consumed.current.has(approve)))) return
    const token = attempt.current
    if (approve) consumed.current.add(approve)
    setPending(true)
    try { await (approve ? api.approve(approve) : api.resume()) }
    catch { if (attempt.current === token) setError(t.stale) }
    finally { if (attempt.current === token) setPending(false) }
  }
  function interrupt() {
    if (!asr) api.interruptLive()
    if (drive && state.phase !== 'paused') {
      const token = attempt.current
      void api.pauseDrive().catch(() => { if (attempt.current === token) void stop() })
    }
  }

  if (active) return <section className="panel drive-hud" aria-label="KunDive Live">
    <header className="line">
      <strong className="drive-mic" role="status" data-speaking={speaking}>
        {!ready ? <LoaderCircle className="hud-spin" /> : speaking ? <AudioLines /> : <Mic />}
        {asr ? 'ASR' : 'Live'}
      </strong>
      <button disabled={!ready || (asr ? state.phase === 'paused' : status?.interrupted && (!drive || state.phase === 'paused'))}
        onClick={interrupt}><VolumeX />{asr && state.asrLive !== 'playing' ? t.drivePause : t.liveInterrupt}</button>
      <button className="danger" onClick={async () => { if (!await stop()) close() }}><CircleStop />{t.stop}</button>
    </header>
    <main className="stack">
      <div className="drive-target"><AppWindow /><strong>{t[mode]}</strong><bdi>{target && targetLabel(target)}</bdi></div>
      {state.keepListening && <strong role="status">{t.backgroundOn} · <kbd>{stopKey(windows)}</kbd></strong>}
      <VoiceStats t={t} drive={drive} audio={status?.latency} />
      {asr ? <div className="line" role="status">
        <strong>{!ready ? t.starting : state.asrLive === 'playing' ? t.asrPlaying : t.listening}</strong>
        {state.asrLive === 'unavailable' && <small>{t.noVoice}</small>}
      </div> : <div className="line"><strong>{!status?.ready ? t.liveConnecting : task && !drive?.ready ? t.starting : status.interrupted ? t.liveMuted : t.listening}</strong>
        <small>{t.liveFrames} {status?.frames ?? 0}</small></div>}
      {error && <p role="alert">{error}</p>}
      {ready && !asr && mode === 'liveChat' && api.annotate && <div className="line" role="group" aria-label={t.annotate}>
        {([['circle', Circle], ['rectangle', Square], ['arrow', MoveUpRight]] as const).map(([shape, Icon]) =>
          <button key={shape} aria-label={`${t.annotate} · ${shape}`} onClick={() => {
            void api.annotate?.({ shape }).catch(() => setError(t.failed))
          }}><Icon /></button>)}
        <button onClick={() => { void api.annotate?.({ shape: 'clear' }).catch(() => setError(t.failed)) }}>{t.clearAnnotation}</button>
      </div>}
      {drive && task && <>
        <Caption label={drive.tentative || drive.speaking ? t.driveTentative : t.driveAccepted}
          text={drive.partial || drive.instruction || t.driveWords} />
        {(state.phase !== 'listening' || state.message || state.action) && <PanelStep t={t} state={state} task={task}
          target={target} pending={busy} approve={id => void command(id)} resume={() => void command()} />}
        <Sharing task={task} t={t} />
      </>}
      {!asr && <>
        <Caption label={t.liveMic} text={status?.input ?? ''} />
        <Caption label={t.driveReply} text={status?.output ?? ''} />
      </>}
    </main>
    <footer className="line"><bdi>{asr ? `${t.system} · ${planner?.model}` : `${vendor} · ${account?.name} · ${account?.model}`}</bdi><kbd>Esc</kbd></footer>
  </section>

  return <section className="panel" aria-label="KunDive Live">
    <header className="line">
      <button className="close" aria-label={t.cancel} disabled={checking} onClick={back}><ArrowLeft /></button>
      <div className="brand">KunDive Live <small>β</small></div>
      <button className="close" aria-label={t.close} onClick={close}><X /></button>
    </header>
    <main className="stack">
      <div className="segments desktop-scope">
        <button disabled={checking || loading} aria-pressed={!asr} onClick={() => switchMode('webrtc')}>WebRTC</button>
        <button disabled={checking || loading} aria-pressed={asr} onClick={() => switchMode('asr')}>ASR</button>
      </div>
      {asr ? <AsrLiveSetup api={api} t={t} config={config} model={planner} select={select} settings={settings}
        readOnlyHint={readOnlyHint} initialLanguage={initialLanguage} loading={loading} start={startAsr} /> :
      <section className="card stack">
        <strong>{account ? `${vendor} · ${account.model}` : 'OpenAI / Google Gemini'}</strong>
        <p>{t.liveInfo.replace('OpenAI', account ? vendor : 'OpenAI / Google Gemini')}</p>
        {accounts.length ? <select aria-label={t.providers} disabled={checking} value={index} onChange={event => {
          setIndex(Number(event.target.value)); choose(); setAccess(undefined); setMode('liveChat')
        }}>
          <option value={-1} disabled>{t.choose}</option>
          {accounts.map((item, i) => <option key={item.providerId} value={i}>{item.model} · {item.name} · {item.providerId} / {item.accountId}</option>)}
        </select> : <><small>{t.liveAccount}</small><button onClick={settings}>{t.providers}</button></>}
      </section>}
      {error && <p role="alert">{error}</p>}
      {!asr && account && <>
        <section className="card stack">
          <div className="segments">
            {(['liveChat', 'rehearse', 'operate'] as const).map(item => <button key={item} aria-pressed={mode === item}
              disabled={checking || (item === 'operate' && !config.canOperate)}
              onClick={() => { setMode(item); setConsent(false); setPrefs({}); setMatch(false) }}>{t[item]}</button>)}
          </div>
          {!config.canOperate && <small>{readOnlyHint}</small>}
          {access?.screen ? <small className="granted">{t.screen} · {t.allowed}</small> :
            <button disabled={checking} onClick={() => check('screen')}>{t.request} · {t.screen}{checking ? '…' : ''}</button>}
          {access?.screen && <WindowPicker api={api} t={t} live target={target} choose={choose} autoList disabled={checking} />}
          {mode !== 'liveChat' && <>
            {!planner ? <button onClick={back} disabled={checking}>{t.choose}</button> :
              <Sharing t={t} task={{ mode, controls: true, image: false, selection: config.selection }} />}
            {config.speech.system && languages.length ? <label className="line">{t.system}
              <select aria-label={t.chooseLanguage} disabled={checking} value={supported ? language : ''}
                onChange={e => { setLanguage(e.target.value); setConsent(false) }}>
                {!supported && <option disabled value="">{t.chooseLanguage}</option>}
                {languages.map(item => <option key={item.value} value={item.value}>{item.label}</option>)}
              </select></label> : <small role="alert">{t.speechUnavailable}</small>}
            <small>{t.systemHint} {t.liveDriveHint}</small>
            {access?.screen && (['accessibility', 'input'] as const).map(kind => (kind !== 'input' || mode === 'operate') &&
              (access[kind] ? <small className="granted" key={kind}>{t[kind]} · {t.allowed}</small> :
                <button key={kind} disabled={checking} onClick={() => check(kind)}>{t.request} · {t[kind]}</button>))}
          </>}
        </section>
        <fieldset className="card stack live-consent" disabled={!target || checking}>
          {mode !== 'liveChat' && <label><input type="checkbox" disabled={!eligible} checked={consent}
            onChange={e => setConsent(e.target.checked)} />{t.liveDriveConsent}</label>}
          <strong>{t.liveConsent.replace('OpenAI', vendor)}</strong>
          <label><input type="checkbox" checked={mic} onChange={e => setMic(e.target.checked)} />{t.liveMic}</label>
          <label><input type="checkbox" checked={image} onChange={e => setImage(e.target.checked)} />{t.liveVideo}</label>
          {mode !== 'liveChat' && <label><input type="checkbox" checked={match}
            onChange={e => setMatch(e.target.checked)} />{t.matchTarget}</label>}
          <VoiceOptions t={t} windows={windows} prefs={prefs} change={setPrefs} drive={mode !== 'liveChat'} />
          <small>{prefs.keepListening ? t.backgroundOn : t.liveLimit}</small>
          <button className="primary" disabled={!canStart} onClick={start}><Radio />{t.liveStart}</button>
        </fieldset>
      </>}
    </main>
  </section>
}
