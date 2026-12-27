import { useCallback, useEffect, useRef, useState } from 'react'
import { setupCopy } from './setup-copy'
import { ProgressHud, ResultHud } from './TaskHud'
import { DiveFloat } from './DiveFloat'
import { DriveHud } from './DriveHud'
import { VoiceOptions, type VoicePrefs } from './VoiceOptions'
import { LivePanel } from './LivePanel'
import { KundiveIcon } from './KundiveIcon'
import { ArrowUp, AudioLines, ChevronUp, CircleStop, Compass, Hand, Radio, Route, X } from 'lucide-react'
import { isAppLocale } from '@shared/app-locales'
import { isDesktopBrowserTask } from '@shared/kundive'
import { kundiveIntent } from '@shared/kundive-intent'
import type {
  DesktopMark, KundiveConfig, KundiveMode, KundivePanelApi, KundivePermissions, KundiveSelection,
  KundiveState, KundiveTask, KundiveWindow
} from '@shared/kundive'
import { panelCopy } from './panel-copy'
import { emptyScope, ModelPicker, Permissions, permitted, WindowPicker } from './PanelSetup'
import { PanelStep, Sharing, stepError } from './PanelStep'
import { PanelVoice } from './PanelVoice'
import { usePanelVoice } from './use-panel-voice'

const modes = { guide: Compass, rehearse: Route, operate: Hand }
const silent: KundiveState = { phase: 'idle', step: 0 }
const active = (state: KundiveState) => !['idle', 'done', 'error', 'stopped'].includes(state.phase)

export function KundivePanel({ api }: { api: KundivePanelApi }) {
  const [config, setConfig] = useState<KundiveConfig>()
  const [state, setState] = useState<KundiveState>({ phase: 'idle', step: 0 })
  const [mode, setMode] = useState<KundiveMode>('guide')
  const [liveMode, setLiveMode] = useState<false | 'webrtc' | 'asr'>(false)
  const [desktop, setDesktop] = useState(false)
  const [target, setTarget] = useState<KundiveWindow>()
  const [permissions, setPermissions] = useState<KundivePermissions>()
  const [checking, setChecking] = useState(false)
  const [scope, setScope] = useState(emptyScope)
  const [includePrevious, setIncludePrevious] = useState(false)
  const [frameGrant, setFrameGrant] = useState<string>()
  const [prefs, setPrefs] = useState<VoicePrefs>({})
  const [draft, setDraft] = useState('')
  const [useProvider, setUseProvider] = useState(false)
  const editor = useRef<HTMLTextAreaElement>(null)
  const [task, setTask] = useState<KundiveTask>()
  const [failed, setFailed] = useState(false)
  const [pending, setPending] = useState(false)
  const [loading, setLoading] = useState(true)
  const [stopping, setStopping] = useState(false)
  const configVersion = useRef(0)
  const eventVersion = useRef(0)
  const command = useRef(0)
  const consumed = useRef(new Set<string>())
  const driveInstruction = useRef<string | undefined>(undefined)
  const windows = config?.platform === 'win32'
  const { lang, t } = panelCopy(config?.language || navigator.language, config?.platform)
  const model = config?.models.find(item => item.providerId === config.selection.providerId &&
    item.accountId === config.selection.accountId && item.model === config.selection.model)
  const running = active(state) || pending || stopping
  const readOnlyHint = config?.operationBlock === 'build' ? t.readOnlyBuild
    : config?.operationBlock === 'helper' ? t.readOnlyHelper
    : config?.operationBlock === 'policy' ? t.readOnlyPolicy : t.readonly
  const canFollowUp = !desktop && !state.desktop && !!model && state.phase === 'done' && !!state.message && mode !== 'operate'
  const handoff = canFollowUp && target && includePrevious ? { includePrevious: true as const } : {}
  const provider = config?.speech.ready ? config.speech.recipient.trim() : ''
  // Even if Windows has no installed recognizer, switching the audio recipient
  // to a configured provider must be an explicit choice in this panel.
  const hasSystemOption = windows || !!config?.speech.system
  const system = hasSystemOption && !useProvider
  const recipient = system ? t.system : provider
  const available = !loading && (system ? !!config?.speech.system : !!model && !!provider)
  const binding = desktop
    ? scope.controls && { windowId: 0, desktop: true as const }
    : target && { windowId: target.id }
  const destination = !checking && !running && !loading && config && binding && model &&
    (mode !== 'operate' || config.canOperate) && permitted(scope, mode, model, permissions)
    ? { mode, ...binding, ...scope, ...handoff, selection: config.selection, revision: config.revision }
    : undefined
  // A one-shot voice command may only go to the destination displayed when armed.
  const sendFor = destination && !draft.trim() ? JSON.stringify(destination) : undefined
  const frameTarget = !desktop && scope.image && !includePrevious ? sendFor : undefined
  useEffect(() => { setFrameGrant(undefined); setPrefs({}) }, [frameTarget, sendFor, liveMode])
  const [view, setView] = useState<'compact' | 'expanded' | 'result'>('compact')
  // Only typing in the bar opts into its shortcut. Collapsing a manual or
  // dictated draft must not upgrade a guide, a window or a sharing grant.
  const [typed, setTyped] = useState(false)
  const [barError, setBarError] = useState<string>()
  const expand = () => { setTyped(false); setBarError(undefined); setView('expanded') }
  const collapse = () => setView('compact')
  const copy = setupCopy[lang]
  const [listOnOpen, setListOnOpen] = useState(false)
  function continueSetup() {
    setListOnOpen(true)
    expand()
  }
  const [marked, setMarked] = useState(false)
  const markVersion = useRef(0)
  const intent = kundiveIntent(draft)
  const mark = api.annotate && intent.kind === 'annotation' && intent.mark !== 'invalid' ? intent.mark : undefined
  const localError = intent.kind === 'review' ? t.reviewSessionOnly : intent.kind === 'annotation' && !mark
    ? intent.mark === 'invalid' ? t.invalidCaption : t.failed : undefined
  const markLabel = mark?.shape === 'clear' ? t.clearAnnotation : t.annotate
  const text = draft.trim()
  const quick: KundiveTask | undefined = typed && text && intent.kind === 'instruction' && !target && !desktop && mode === 'guide' &&
    !scope.controls && !scope.image && (config?.platform === 'win32' || config?.platform === 'darwin')
    ? { instruction: text, mode: 'operate', desktop: true, windowId: 0, controls: true, image: false,
        selection: config.selection, revision: config.revision }
    : undefined
  const localBrowser = !!quick && isDesktopBrowserTask(quick)
  const draw = useCallback(async (input: DesktopMark, text?: string) => {
    if (!api.annotate) return
    const version = ++markVersion.current
    try {
      await api.annotate(input)
      if (version !== markVersion.current) return
      setMarked(input.shape !== 'clear')
      if (text !== undefined) {
        setDraft(old => old.trim() === text.trim() ? '' : old)
        setListOnOpen(false)
        setView('compact')
      }
    } catch {
      if (version !== markVersion.current) return
      if (text) setDraft(old => old || text)
      setFailed(true)
      setView('expanded')
    }
  }, [api])
  const clearMark = useCallback(() => { void draw({ shape: 'clear' }) }, [draw])
  const retaking = useRef(false)
  // Live owns playback, including the terminal event that drops state.drive.
  const voice = usePanelVoice(api, t, lang, liveMode ? silent : state, available && !liveMode, running, system, config?.speech.languages, (text, key, finished) => {
    const local = kundiveIntent(text)
    if (local.kind === 'annotation' && local.mark !== 'invalid' && api.annotate && finished && !running && !draft.trim()) {
      return void draw(local.mark, text)
    }
    if (local.kind === 'instruction' && !desktop && key && key === sendFor) return startTask(text)
    const replace = retaking.current
    setDraft(old => !replace && old ? `${old} ${text}` : text)
    if (view !== 'expanded') continueSetup()
  })
  const preview = voice.partial ? retaking.current ? voice.partial : [draft, voice.partial].filter(Boolean).join(' ') : draft
  useEffect(() => {
    if (voice.partial && editor.current) editor.current.scrollTop = editor.current.scrollHeight
  }, [voice.partial])
  useEffect(() => { if (!voice.busy) retaking.current = false }, [voice.busy])
  useEffect(() => { if (voice.error) setView('expanded') }, [voice.error])
  const { phase } = state
  const starting = view === 'compact' && pending && !!task && !active(state)
  const progressing = starting || phase === 'observing' || phase === 'planning' || phase === 'executing'
  const layout = liveMode ? (state.live && !state.drive ? 'drive' : 'expanded') : state.drive ? 'drive' : failed || voice.error ? 'expanded' : progressing ? 'progress'
    : active(state) ? 'review' : voice.live ? 'expanded'
    : voice.busy && view !== 'expanded' ? 'voice' : view
  // Grow the native panel without replacing the focused input (including IME composition).
  const panelLayout = layout === 'compact' && (quick || localError) ? 'draft' : layout
  useEffect(() => {
    void api.setLayout?.(panelLayout).catch(() => setFailed(true))
  }, [api, panelLayout])
  const cancelVoice = voice.cancel
  const canSubmit = intent.kind === 'instruction' && !!destination && !!draft.trim() && draft.trim().length <= 4000 &&
    (!voice.busy || (!system && voice.live && (voice.status === 'idle' || voice.status === 'recording')))

  const reload = useCallback(async (selection?: KundiveSelection) => {
    const version = ++configVersion.current
    const event = eventVersion.current
    cancelVoice()
    setUseProvider(false)
    setLoading(true)
    setBarError(undefined)
    setFailed(false)
    setIncludePrevious(false)
    setScope(emptyScope)
    setMode('guide')
    setTask(undefined)
    setTarget(undefined)
    setDesktop(false)
    try {
      const next = await (selection ? api.select(selection) : api.config())
      if (version !== configVersion.current) return
      setConfig(next)
      if (event === eventVersion.current) setState(next.state)
    } catch {
      if (version === configVersion.current) { setConfig(undefined); setLiveMode(false); setFailed(true) }
    } finally {
      if (version === configVersion.current) setLoading(false)
    }
  }, [api, cancelVoice])

  useEffect(() => {
    const offState = api.onState(next => {
      eventVersion.current++
      setState(next)
      if (next.live) {
        // Live speech is call-local; never restore it to a shareable draft.
        driveInstruction.current = undefined
        return
      }
      if (next.drive) {
        // A partial hypothesis is a preview. Only restore the command Main accepted.
        driveInstruction.current ??= ''
        if (next.drive.instruction && !next.drive.tentative) driveInstruction.current = next.drive.instruction
        return
      }
      if (!active(next)) {
        if (driveInstruction.current !== undefined) {
          command.current++
          setPending(false)
          setDraft(driveInstruction.current)
          driveInstruction.current = undefined
          setView('expanded')
        } else if (next.phase === 'done') { setDraft(''); setView('result') }
        else if (next.phase === 'error' || next.phase === 'stopped') {
        setBarError(next.code)
        setView(previous => previous === 'compact' ? 'compact' : 'expanded')
      }
        setIncludePrevious(false)
        setScope(emptyScope)
        setMode('guide')
        // Main retires every listed handle after a task, even on success.
        setTarget(undefined)
        setDesktop(false)
        setTask(undefined)
        if (next.code === 'permissions') setPermissions(undefined)
        if (next.phase !== 'done') cancelVoice()
      }
    })
    const offConfig = api.onConfigChange(() => { void reload() })
    void reload()
    return () => { offState(); offConfig() }
  }, [api, reload, cancelVoice])
  useEffect(() => { document.documentElement.lang = lang }, [lang])

  const setup = !liveMode && config?.platform === 'darwin' && model && view === 'expanded' && !running && !loading && !voice.busy
    ? mode === 'operate' ? 'setup-input' : 'setup' : undefined
  useEffect(() => {
    if (!setup) return
    let disposed = false
    let pendingCheck = false
    async function refresh() {
      if (disposed || pendingCheck || !document.hasFocus()) return
      pendingCheck = true
      setChecking(true)
      try {
        const access = await api.permissions(setup)
        if (disposed) return
        setPermissions(access)
        setScope(previous => ({ controls: previous.controls && access.accessibility, image: previous.image && access.screen }))
        if (access.accessibility && (!model?.vision || access.screen) && (setup !== 'setup-input' || access.input)) {
          window.removeEventListener('focus', refresh)
        }
      } catch {
        // Leave manual check available if the helper or system settings are unavailable.
        if (!disposed) { setPermissions(undefined); setScope(emptyScope) }
      } finally {
        pendingCheck = false
        if (!disposed) setChecking(false)
      }
    }
    window.addEventListener('focus', refresh)
    void refresh()
    return () => { disposed = true; window.removeEventListener('focus', refresh); setChecking(false) }
  }, [api, setup, model])

  async function run(intent: () => Promise<void>) {
    const token = ++command.current
    setPending(true)
    setFailed(false)
    try { await intent() } catch {
      if (token === command.current) {
        if (!active(state)) setTask(undefined)
        if (view === 'compact' && quick && !active(state)) setBarError('unavailable')
        else setFailed(true)
        cancelVoice()
      }
    } finally {
      if (token === command.current) setPending(false)
    }
  }
  function startTask(instruction: string, grant: Omit<KundiveTask, 'instruction'> | undefined = destination): void {
    if (!grant || !instruction || instruction.length > 4000 || running) return
    if (marked) clearMark()
    const next: KundiveTask = { ...grant, instruction }
    setBarError(undefined)
    voice.resetCapture()
    voice.replies.cancel()
    voice.clearError()
    consumed.current.clear()
    setTask(next)
    setListOnOpen(false)
    // Main can report a failed observation by state even when start resolves.
    // Keep the instruction locally until a successful terminal state.
    setDraft(instruction)
    void run(() => api.start(next))
  }
  function startDrive() {
    if (!system || !voice.ready || !destination || !sendFor || includePrevious || voice.busy || !isAppLocale(voice.language)) return
    const { language } = voice
    cancelVoice()
    voice.clearError()
    consumed.current.clear()
    setTask({ ...destination, instruction: '' })
    setFrameGrant(undefined)
    setPrefs({})
    void run(() => api.startDrive({ ...destination, language, ...prefs,
      ...(frameGrant && frameGrant === frameTarget ? { rememberFrames: true as const } : {})
    }))
  }
  function approve(id: string) {
    if (!config?.canOperate || consumed.current.has(id)) return
    consumed.current.add(id)
    void run(() => api.approve(id))
  }
  const resume = () => { void run(() => api.resume()) }
  const stop = useCallback(async () => {
    cancelVoice()
    command.current++
    setPending(false)
    setStopping(true)
    setTask(undefined)
    setTarget(undefined)
    setDesktop(false)
    setIncludePrevious(false)
    setScope(emptyScope)
    setMode('guide')
    setFailed(false)
    try { await api.stop(); return true } catch { setFailed(true); return false } finally { setStopping(false) }
  }, [api, cancelVoice])
  function close() {
    cancelVoice()
    void api.close().catch(() => setFailed(true))
  }
  function settings(section: 'providers' | 'speechToText') {
    cancelVoice()
    void api.openSettings(section).catch(() => setFailed(true))
  }
  useEffect(() => {
    let last = 0
    function escape(event: KeyboardEvent) {
      if (liveMode || event.key !== 'Escape' || event.repeat || stopping) return
      if (!running) {
        if (marked && !voice.busy) clearMark()
        return
      }
      const now = Date.now()
      if (now - last <= 1000) void stop()
      last = now
    }
    window.addEventListener('keydown', escape)
    return () => window.removeEventListener('keydown', escape)
  }, [running, stopping, stop, marked, clearMark, voice.busy, liveMode])

  function switchScope(next: boolean) {
    if (next === desktop || running || voice.busy) return
    setTarget(undefined)
    setListOnOpen(false)
    setDesktop(next)
    setScope(emptyScope)
    setIncludePrevious(false)
  }
  const record = () => {
    if (!voice.ready) return expand()
    retaking.current = view === 'expanded' && !!draft.trim()
    voice.press('capsule')
  }
  const openLive = config && !running && !loading && !checking && !voice.busy ? () => {
    cancelVoice()
    voice.clearError()
    if (marked) clearMark()
    setTarget(undefined)
    setDesktop(false)
    setScope(emptyScope)
    setIncludePrevious(false)
    setListOnOpen(false)
    setMode('guide')
    setFailed(false)
    expand()
    setLiveMode(!config.liveAccounts?.length && config.speech.system ? 'asr' : 'webrtc')
  } : undefined
  if (liveMode && config) return <LivePanel key={JSON.stringify([liveMode, config.revision, config.selection, config.liveAccounts, config.canOperate])} api={api} config={config} t={t} state={state}
    asr={liveMode === 'asr'} switchMode={setLiveMode} select={reload} loading={loading}
    readOnlyHint={readOnlyHint} initialLanguage={voice.language}
    back={() => setLiveMode(false)} close={close} stop={stop} settings={() => settings('providers')} />
  if (layout === 'compact' || layout === 'voice') {
    const blocked = !config?.canOperate ? readOnlyHint : text.length > 4000 ? `${text.length} / 4000` : undefined
    const needsModel = !localBrowser && !model
    const action = localBrowser ? t.openBrowser : needsModel ? t.choose : t.submit
    const detail = localError ? <small role="alert">{localError}</small> : quick && (blocked ? <small role="alert">{blocked}</small> : <>
      <strong>{t.desktop} · {t.operate} · {action} ↵</strong>
      {localBrowser ? <small>{t.localBrowser}</small> : !needsModel && <Sharing t={t} task={quick} />}
      {barError ? <small role="alert">{localBrowser && barError === 'changed' ? t.stale : stepError(t, barError)}</small>
        : <small>{t.confirm}</small>}
      {barError === 'permissions' && !windows && <div className="line">
        {(['accessibility', 'input'] as const).map(key => permissions?.[key]
          ? <small className="granted" key={key}>{t[key]} · {t.allowed}</small>
          : <button key={key} disabled={checking} onClick={async () => {
            setChecking(true)
            try { setPermissions(await api.permissions(key)) } catch { setBarError('unavailable') }
            finally { setChecking(false) }
          }}>{t.request} {t[key]}</button>)}
      </div>}
    </>)
    return <DiveFloat openLive={openLive} voice={voice} t={t} recipient={recipient} draft={draft} detail={detail}
      change={value => { setTyped(true); setBarError(undefined); setDraft(value) }} clearMark={marked ? clearMark : undefined}
      disabled={running || !!localError || (!mark && (loading || checking || !!(quick && blocked)))}
      submit={() => {
        if (mark) return void draw(mark, draft)
        if (!quick) return continueSetup()
        if (blocked || loading || checking || voice.busy) return
        if (needsModel) return expand()
        startTask(text, quick)
      }} nextLabel={mark ? markLabel : quick ? blocked || action : !model ? t.choose : desktop || target ? copy.review : copy.window}
      expand={text ? continueSetup : expand} close={close} record={record} />
  }
  if (layout === 'progress') return <ProgressHud t={t} state={starting ? { phase: 'observing', step: 0 } : state}
    task={task} target={target} stop={stop} stopping={stopping} />
  if (layout === 'result') return <ResultHud t={t} state={state} expand={expand} collapse={collapse} />
  if (state.drive) return <DriveHud t={t} windows={windows} words={voice.language === lang ? t.driveWords : panelCopy(voice.language).t.driveWords}
    state={state} task={task} target={target} failed={failed} stopping={stopping}
    pending={pending || stopping || loading} pause={() => void run(() => api.pauseDrive())}
    stop={stop} approve={approve} resume={resume} />
  const reviewing = layout === 'review'
  const shortcut = config?.platform === 'darwin' ? '⌘ Enter' : 'Ctrl+Enter'
  const needsControls = desktop || mode === 'operate' || !model?.vision
  const next = loading || checking ? `${t.check}…`
    : !model ? config?.models.length ? t.choose : t.providers
    : config?.platform === 'darwin' && !permissions ? t.check
    : permissions && !permissions.accessibility && (needsControls || !permissions.screen) ? `${t.accessibility} · ${windows ? t.retry : t.request}`
    : !desktop && !target ? copy.window
    : !permissions ? t.check
    : mode === 'operate' && !permissions.input ? `${t.input} · ${windows ? t.retry : t.request}`
    : !destination ? needsControls ? `${copy.scope} · ${t.controls}` : copy.scope
    : !draft.trim() ? t.prompt
    : draft.trim().length > 4000 ? `${draft.trim().length} / 4000`
    : !canSubmit ? voice.label : `${t.submit} · ${shortcut}`
  return <div className={reviewing ? 'panel hud-review' : 'panel'}>
    {!reviewing && <header className="line">
      <div className="brand"><span><KundiveIcon /></span>KunDive <small>{t.title}</small></div>
      {openLive && <button className="live-entry" onClick={openLive}><Radio />Live</button>}
      {!running && !voice.busy && !failed && <button className="close dive-collapse" aria-label={t.collapse} onClick={() => { cancelVoice(); voice.clearError(); collapse() }}><ChevronUp /></button>}
      {voice.busy && <button className="danger" aria-label={`${t.cancel} · ${voice.label}`} onClick={cancelVoice}><AudioLines />{t.cancel}</button>}
      {running && <button className="danger" disabled={stopping} onClick={stop}><CircleStop />{t.stop}</button>}
      <button className="close" aria-label={t.close} onClick={close}><X /></button>
    </header>}
    <main className="stack">
      {(failed || (!reviewing && config?.catalogUnavailable)) && <div className="line" role="alert">{t.failed}
        {!running && <button disabled={loading || voice.busy} onClick={() => reload()}>{t.retry}</button>}</div>}
      {loading && <progress aria-label="kundive" />}
      {state.phase !== 'idle' && <PanelStep state={state} t={t} task={task} target={target} pending={pending || stopping || loading}
        stop={reviewing ? stop : undefined} edit={reviewing && task ? async () => {
          const instruction = task.instruction
          if (await stop()) {
            setDraft(instruction)
            if (view !== 'compact') continueSetup()
          }
        } : undefined}
        approve={approve} resume={resume} />}
      {!running && config && <>
        <section className="card composer stack">
          <textarea autoFocus ref={editor} aria-label={t.prompt} aria-describedby="setup-next" value={preview}
            readOnly={voice.busy && (system || retaking.current)} onChange={e => setDraft(e.target.value)}
            onKeyDown={e => {
              if (e.key !== 'Enter' || !(mark || e.ctrlKey || e.metaKey) || e.shiftKey || e.altKey ||
                e.nativeEvent.isComposing || e.keyCode === 229 || e.repeat) return
              e.preventDefault()
              if (mark) { if (!voice.busy) void draw(mark, draft); return }
              if (localError) return
              if (canSubmit) startTask(draft.trim())
              else if (draft.trim() && !desktop && !target) setListOnOpen(true)
            }} placeholder={`${t.prompt}\n${t.example}`} spellCheck={false} />
          {mark && <button className="primary" disabled={voice.busy} onClick={() => void draw(mark, draft)}>{markLabel} ↵</button>}
          {marked && <button disabled={voice.busy} onClick={clearMark}>{t.clearAnnotation} · Esc</button>}
          {draft.trim().length > 4000 && <small role="alert">{draft.trim().length} / 4000</small>}
          <PanelVoice voice={voice} t={t} windows={windows} recipient={recipient} setup={() => settings('speechToText')}
            provider={provider} changeSource={hasSystemOption ? () => {
              voice.clearError()
              setUseProvider(system)
            } : undefined} />
          <div className="line">
            <strong id="setup-next" role={localError ? 'alert' : 'status'}>{localError || (mark ? markLabel : `${copy.next} · ${next}`)}</strong>
            {draft.trim() && voice.ready && !voice.busy && <button className="link" onClick={record}>{t.retake}</button>}
            {!system && retaking.current && voice.status === 'recording' &&
              <button onClick={voice.finishRecording}>{t.stop}</button>}
          </div>
        </section>
        {canFollowUp && !loading && (target
          ? <label><input type="checkbox" disabled={voice.busy} checked={includePrevious} onChange={e => setIncludePrevious(e.target.checked)} />{t.followUp}</label>
          : <small>{t.newWindow}</small>)}
        <fieldset className="card" disabled={checking || loading || (voice.busy && (system || !voice.live))}>
          <ModelPicker config={config} model={model} t={t} select={reload} setup={() => settings('providers')} />
          {(windows || config.platform === 'darwin') && <div className="segments desktop-scope">
            <button disabled={voice.busy} aria-pressed={!desktop} onClick={() => switchScope(false)}>{t.singleWindow}</button>
            <button disabled={voice.busy} aria-pressed={desktop} onClick={() => switchScope(true)}>{t.desktop}</button>
          </div>}
          {desktop ? <small>{t.desktopHint}</small> : <WindowPicker key={JSON.stringify([config.selection, config.revision])} api={api} t={t}
            autoList={intent.kind === 'instruction' && listOnOpen && !!draft.trim() && !loading && !checking && !voice.busy &&
              (config.platform !== 'darwin' || !!permissions?.accessibility || !!(model?.vision && permissions?.screen))}
            disabled={!model || voice.status === 'transcribing'}
            target={target} choose={item => { setTarget(item); setScope(emptyScope); setIncludePrevious(false) }} />}
        </fieldset>
        <fieldset className="stack" disabled={checking || loading || (system && voice.busy)}>
          <div className="segments">
            {(Object.keys(modes) as KundiveMode[]).map(key => {
              const Icon = modes[key]
              return <button key={key} aria-pressed={mode === key} disabled={key === 'operate' && !config.canOperate}
                onClick={() => { setMode(key); if (key === 'operate') setIncludePrevious(false) }}><Icon />{t[key]}</button>
            })}
          </div>
          <small>{!config.canOperate ? `${readOnlyHint} ${t.guide} / ${t.rehearse}` : mode === 'operate' ? t.confirm : t.preview}</small>
          <div className="card"><Permissions api={api} permissions={permissions} mode={mode} scope={scope} model={model} windows={windows}
            change={setScope} t={t} update={p => { setPermissions(p); setScope(emptyScope) }} /></div>
        </fieldset>
        {intent.kind === 'instruction' && <section className="card stack setup-confirm">
          {!canSubmit && !sendFor && !voice.sending && <small>{next}</small>}
          {model && <Sharing t={t} task={{ selection: config.selection, mode, ...scope, ...handoff, desktop: desktop || undefined }} />}
          {voice.sending && <small role="status">{t.sendHint}</small>}
          {system && voice.ready && !draft.trim() && !voice.busy
            ? <>
              {sendFor && !includePrevious && <VoiceOptions t={t} windows={windows} prefs={prefs} change={setPrefs} background={!desktop} />}
              {frameTarget && <label><input type="checkbox" checked={frameTarget === frameGrant}
                onChange={e => setFrameGrant(e.target.checked ? frameTarget : undefined)} />{t.frameConsent}</label>}
              <div className="drive-choices">
                {!desktop && <button title={t.sendHint} disabled={!sendFor} onClick={() => sendFor && voice.beginCommand(sendFor)}>
                  <AudioLines />{t.speakSend}
                </button>}
                <button className="primary" aria-describedby="drive-hint" disabled={!sendFor || includePrevious} onClick={startDrive}>
                  <Radio />{t.drive}
                </button>
              </div>
              <small id="drive-hint">{desktop ? t.desktopDrive : includePrevious ? t.driveNoHistory : prefs.keepListening ? t.backgroundOn : sendFor ? t.driveHint : t.driveSetup}</small>
            </>
            : !voice.sending && <button className="primary" disabled={!canSubmit} aria-describedby="setup-next" aria-keyshortcuts="Control+Enter Meta+Enter"
              onClick={() => canSubmit && startTask(draft.trim())}>{t.submit}<ArrowUp /></button>}
        </section>}
      </>}
    </main>
  </div>
}
