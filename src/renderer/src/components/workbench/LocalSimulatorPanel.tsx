import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState, type PointerEvent } from 'react'
import { useTranslation } from 'react-i18next'
import {
  LOCAL_SIMULATOR_START_MS, type LocalSimulatorApi, type LocalSimulatorFrame, type LocalSimulatorInput,
  type LocalSimulatorInventory, type LocalSimulatorPlatform
} from '../../../../shared/local-simulator'
import { ArrowLeft, ArrowUp, Camera, ChevronDown, Circle, House, Keyboard, LoaderCircle, Lock, MonitorOff, Smartphone, Square, Unplug } from 'lucide-react'
import { DeviceInspector } from './DeviceInspector'
import { SimulatorDevicePicker } from './SimulatorDevicePicker'
import './LocalSimulatorPanel.css'

const controls = { home: House, lock: Lock, back: ArrowLeft, recents: Square }

function WaitingTime() {
  const { t } = useTranslation('common')
  const [seconds, setSeconds] = useState(0)
  useEffect(() => {
    const start = Date.now()
    const timer = setInterval(() => setSeconds(Math.floor((Date.now() - start) / 1000)), 1000)
    return () => clearInterval(timer)
  }, [])
  const time = [Math.floor(seconds / 60), seconds % 60].map(n => String(n).padStart(2, '0')).join(':')
  return <small>{t('localSimulator.elapsed', { time })}</small>
}

type Props = {
  threadId?: string | null
  active: boolean
  onAttachImage?: (input: { dataBase64: string; mimeType: string; name: string }) => Promise<string | null>
}

type Session = {
  id: string
  controller: AbortController
  timer?: ReturnType<typeof setTimeout>
  sequence: number
  inputPending: boolean
  attachPending: boolean
}
type Status = 'idle' | 'connecting' | 'connected' | 'detached' | 'interrupted' | 'busy'
type Point = { x: number; y: number }
type Gesture = { id: number; start: Point; clientX: number; clientY: number; time: number; width: number; height: number }

const JPEG_PREFIX = 'data:image/jpeg;base64,'
const failureCodes = {
  SIMULATOR_UNSUPPORTED: 'unsupported',
  SIMULATOR_AXE_REQUIRED: 'axe',
  SIMULATOR_XCODE_REQUIRED: 'xcode',
  SIMULATOR_SDK_REQUIRED: 'sdk',
  SIMULATOR_ADB_REQUIRED: 'adb'
} as const

type Issue = NonNullable<LocalSimulatorInventory['issue']>

function knownCode(error: unknown, code: string) {
  if (!error || typeof error !== 'object') return false
  if ('code' in error && error.code === code) return true
  // Electron can wrap a main-process error in an invocation message and drop its code field.
  return 'message' in error && typeof error.message === 'string' &&
    new RegExp(`(?:^|[^A-Z0-9_])${code}(?:$|[^A-Z0-9_])`).test(error.message)
}

function withDeadline<T>(promise: Promise<T>, ms: number, signal: AbortSignal): Promise<T> {
  return new Promise((resolve, reject) => {
    const finish = () => {
      clearTimeout(timer)
      signal.removeEventListener('abort', abort)
    }
    const abort = () => { finish(); reject(new Error('Interrupted')) }
    const timer = setTimeout(abort, ms)
    promise.then(value => { finish(); resolve(value) }, error => { finish(); reject(error) })
    if (signal.aborted) abort()
    else signal.addEventListener('abort', abort, { once: true })
  })
}

function clamp(value: number) { return Math.max(0, Math.min(1, value)) }

function pointInFrame(event: PointerEvent<HTMLDivElement>, frame: LocalSimulatorFrame): Point | null {
  const rect = event.currentTarget.getBoundingClientRect()
  if (rect.width <= 0 || rect.height <= 0) return null
  const scale = Math.min(rect.width / frame.width, rect.height / frame.height)
  const width = frame.width * scale
  const height = frame.height * scale
  return {
    x: (event.clientX - rect.left - (rect.width - width) / 2) / width,
    y: (event.clientY - rect.top - (rect.height - height) / 2) / height
  }
}

export function LocalSimulatorPanel({ active, threadId, onAttachImage }: Props) {
  const { t, i18n } = useTranslation('common')
  const zh = i18n?.language?.startsWith('zh')
  const api = typeof window === 'undefined' ? undefined : window.kunGui?.localSimulator
  const [platform, setPlatform] = useState<LocalSimulatorPlatform>(() =>
    typeof window !== 'undefined' && window.kunGui?.platform === 'darwin' ? 'ios' : 'android')
  const [deviceId, setDeviceId] = useState('')
  const [inventory, setInventory] = useState<LocalSimulatorInventory | null>(null)
  const [listError, setListError] = useState(false)
  const [refresh, setRefresh] = useState(0)
  const [status, setStatus] = useState<Status>('idle')
  const [startIssue, setStartIssue] = useState<Issue>()
  const [frame, setFrame] = useState<LocalSimulatorFrame | null>(null)
  const [inputPending, setInputPending] = useState(false)
  const [attachPending, setAttachPending] = useState(false)
  const [attachStatus, setAttachStatus] = useState<'success' | 'error'>()
  const [text, setText] = useState('')
  const session = useRef<Session | null>(null)
  const gesture = useRef<Gesture | null>(null)
  const [framed, setFramed] = useState(true)
  const [keyboard, setKeyboard] = useState(false)
  const [unicode, setUnicode] = useState(false)
  const [diagnostic, setDiagnostic] = useState('')
  const [ai, setAi] = useState(false)
  const [working, setWorking] = useState(false)
  const [report, setReport] = useState('')
  const [query, setQuery] = useState('')
  const revision = useRef(0)
  const resetTools = () => {
    revision.current++
    setAi(false)
    setWorking(false)
    setReport('')
  }
  async function tools(action: Parameters<NonNullable<LocalSimulatorApi['tools']>>[0]['action'], value?: string) {
    const viewId = session.current?.id
    if (!api?.tools || !viewId) return
    resetTools()
    const ticket = revision.current
    setWorking(true)
    try {
      const result = await api.tools({ viewId, action, value })
      if (ticket !== revision.current) return
      if (action === 'enable') setAi(result === 'enabled')
      else setReport(result)
    } catch {
      if (ticket === revision.current) setReport(zh ? '已取消或操作失败' : 'Cancelled or failed')
    } finally { if (ticket === revision.current) setWorking(false) }
  }
  useEffect(() => api?.onStep?.((id, message) => {
    if (session.current?.id === id) setReport(message)
  }), [api])
  const activity = useRef(0)
  const textHint = useId()

  const stop = useCallback((next: Status, update = true) => {
    const current = session.current
    if (!current) return
    // Invalidate before contacting IPC: late start/frame/input results cannot revive the stream.
    revision.current++
    if (update) { setAi(false); setWorking(false); setReport(''); setQuery('') }
    session.current = null
    gesture.current = null
    current.controller.abort()
    clearTimeout(current.timer)
    void api?.stop(current.id).catch(() => { /* the renderer is already detached */ })
    if (update) {
      setKeyboard(false)
      setStatus(next)
      setFrame(null)
      setInputPending(false)
      setAttachPending(false)
      setAttachStatus(undefined)
      setText('')
    }
  }, [api])

  useLayoutEffect(() => {
    if (!active) stop('detached')
    if (!api) return
    const onVisibility = () => { if (document.hidden) stop('detached') }
    document.addEventListener('visibilitychange', onVisibility)
    onVisibility()
    return () => document.removeEventListener('visibilitychange', onVisibility)
  }, [active, api, stop])

  useLayoutEffect(() => () => stop('detached', false), [stop])

  useEffect(() => {
    if (!active || !api) return
    const controller = new AbortController()
    setInventory(null)
    setListError(false)
    void (async () => {
      try {
        const result = await withDeadline(api.list(platform), 30_000, controller.signal)
        if (controller.signal.aborted) return
        setInventory(result)
        setDeviceId(previous => result.devices.some(device => device.id === previous)
          ? previous : (result.devices.find(device => !device.kind && device.booted) ?? result.devices.find(device => !device.kind))?.id ?? '')
      } catch {
        if (!controller.signal.aborted) setListError(true)
      }
    })()
    return () => controller.abort()
  }, [active, api, platform, refresh])

  const device = inventory?.devices.find(candidate => candidate.id === deviceId)
  const issue = device?.kind ? undefined : inventory?.issue ?? startIssue
  const connected = status === 'connected'
  const streaming = connected || status === 'connecting'
  const ready = active && connected && !!frame
  const loading = !inventory && !listError

  function resetSelection() {
    stop('detached')
    setStatus('idle')
    setStartIssue(undefined)
  }

  async function connect(launchWda = false) {
    if (!active || document.hidden || !api || !device || issue || session.current) return
    let id: string
    try { id = crypto.randomUUID() } catch { setStatus('interrupted'); return }
    const current: Session = {
      id, controller: new AbortController(), sequence: 0, inputPending: false, attachPending: false
    }
    setDiagnostic('')
    session.current = current
    setStatus('connecting')
    const { signal } = current.controller
    const isCurrent = () => session.current === current
    let lastImage = ''
    activity.current = performance.now()
    const poll = async () => {
      if (!isCurrent()) return
      const startedAt = performance.now()
      try {
        const next = await withDeadline(api.frame(id), 20_000, signal)
        if (!isCurrent()) return
        if (!next.image.startsWith(JPEG_PREFIX) || next.image.length === JPEG_PREFIX.length ||
          !Number.isFinite(next.width) || !Number.isFinite(next.height) || next.width <= 0 || next.height <= 0) {
          stop('interrupted')
          return
        }
        if (lastImage !== next.image) {
          activity.current = performance.now()
          lastImage = next.image
          setFrame(next)
        }
        const interval = performance.now() - activity.current > 2500 ? 500 : device.kind ? 250 : 125
        current.timer = setTimeout(() => { void poll() }, Math.max(0, interval - (performance.now() - startedAt)))
      } catch {
        if (isCurrent()) stop('interrupted')
      }
    }
    try {
      const capabilities = await withDeadline(api.start({ viewId: id, platform, deviceId: device.id, ...(launchWda ? { launchWda } : {}) }), LOCAL_SIMULATOR_START_MS + 1000, signal)
      if (!isCurrent()) return
      setUnicode(!!capabilities?.unicode)
      setStatus('connected')
      setInventory(value => value && ({ ...value, devices: value.devices.map(item =>
        item.id === device.id ? { ...item, booted: true } : item) }))
      void poll()
    } catch (error) {
      if (!isCurrent()) return
      if (knownCode(error, 'SIMULATOR_CANCELLED')) return stop('detached')
      const code = error instanceof Error && error.message.match(/SIMULATOR_(?:IOS|ANDROID)_[A-Z_]+/)?.[0]
      if (code) setDiagnostic(code)
      const match = Object.entries(failureCodes).find(([code]) => knownCode(error, code))
      if (match) setStartIssue(match[1])
      stop(knownCode(error, 'SIMULATOR_BUSY') ? 'busy' : 'interrupted')
    }
  }

  async function sendInput(input: LocalSimulatorInput): Promise<boolean> {
    const current = session.current
    if (!api || !ready || document.hidden || !current || current.inputPending) return false
    activity.current = performance.now()
    resetTools()
    current.inputPending = true
    setInputPending(true)
    try {
      await withDeadline(api.input({ viewId: current.id, sequence: ++current.sequence, input }), 60_000, current.controller.signal)
      return session.current === current
    } catch {
      if (session.current === current) stop('interrupted')
      return false
    } finally {
      if (session.current === current) {
        current.inputPending = false
        setInputPending(false)
      }
    }
  }

  function onPointerDown(event: PointerEvent<HTMLDivElement>) {
    if (!ready || !frame || document.hidden || !session.current || session.current.inputPending || gesture.current || !event.isPrimary || event.button !== 0) return
    if (!event.currentTarget.isConnected) return
    const start = pointInFrame(event, frame)
    if (!start || start.x < 0 || start.x > 1 || start.y < 0 || start.y > 1) return
    event.currentTarget.setPointerCapture(event.pointerId)
    gesture.current = { id: event.pointerId, start, clientX: event.clientX, clientY: event.clientY,
      time: event.timeStamp, width: frame.width, height: frame.height }
  }

  function onPointerUp(event: PointerEvent<HTMLDivElement>) {
    const drag = gesture.current
    if (!drag || drag.id !== event.pointerId) return
    gesture.current = null
    if (event.currentTarget.hasPointerCapture(drag.id)) event.currentTarget.releasePointerCapture(drag.id)
    if (!frame || drag.width !== frame.width || drag.height !== frame.height) return
    const end = pointInFrame(event, frame)
    if (!end) return
    const moved = Math.hypot(event.clientX - drag.clientX, event.clientY - drag.clientY) >= 5
    if (moved) {
      void sendInput({ kind: 'swipe', ...drag.start, endX: clamp(end.x), endY: clamp(end.y),
        durationMs: Math.max(100, Math.min(2000, Math.round(event.timeStamp - drag.time))) })
    } else if (end.x >= 0 && end.x <= 1 && end.y >= 0 && end.y <= 1) {
      const held = Math.round(event.timeStamp - drag.time)
      void sendInput({ kind: 'tap', ...drag.start, ...(held >= 450 ? { holdMs: Math.min(held, 2000) } : {}) })
    }
  }

  function cancelPointer(event: PointerEvent<HTMLDivElement>) {
    if (gesture.current?.id === event.pointerId) gesture.current = null
  }

  async function attach() {
    const current = session.current
    if (!ready || !frame?.image.startsWith(JPEG_PREFIX) || !current || current.attachPending || !onAttachImage || document.hidden) return
    current.attachPending = true
    setAttachPending(true)
    setAttachStatus(undefined)
    try {
      const attached = await onAttachImage({ dataBase64: frame.image.slice(JPEG_PREFIX.length), mimeType: 'image/jpeg', name: 'simulator-screenshot.jpg' })
      if (session.current === current) setAttachStatus(attached ? 'success' : 'error')
    } catch {
      if (session.current === current) setAttachStatus('error')
    } finally {
      if (session.current === current) {
        current.attachPending = false
        setAttachPending(false)
      }
    }
  }

  function refreshDevices() {
    if (!active || session.current || loading) return
    setInventory(null)
    setListError(false)
    setStartIssue(undefined)
    setRefresh(value => value + 1)
  }

  if (!api) return <div className="ds-local-simulator"><p>{t('localSimulator.desktopOnly')}</p></div>
  const extended = /[^\x20-\x7e]/.test(text)
  const validText = text.length > 0 && text.length <= 200 && !/[\p{Cc}\p{Cs}\p{Zl}\p{Zp}]/u.test(text) &&
    (extended ? unicode : platform === 'ios' || /^[A-Za-z0-9 ._@+,:/-]+$/.test(text))
  const retry = status === 'interrupted' || status === 'busy'
  const buttons = platform === 'ios' ? ['home', 'lock'] as const : ['back', 'home', 'recents'] as const
  const frameLabel = t(framed ? 'localSimulator.hideFrame' : 'localSimulator.showFrame')
  const keyboardLabel = t(keyboard ? 'localSimulator.hideKeyboard' : 'localSimulator.keyboard')
  const picking = !device || !!issue || (!streaming && !retry)

  return <section className="ds-local-simulator" aria-label={t('rightPanelSimulator')} data-platform={platform}>
    {picking ? <div className="sim-center">
      <SimulatorDevicePicker {...{ platform, inventory, deviceId, loading, listError, issue, active }}
        onRefresh={refreshDevices} onConnect={launch => { void connect(launch) }}
        onPlatform={next => {
          resetSelection()
          setDeviceId('')
          setInventory(null)
          setListError(false)
          setPlatform(next)
        }} onDevice={id => { resetSelection(); setDeviceId(id) }} />
    </div> : <>
      <div className="sim-bar">
        <button type="button" className="sim-device" aria-label={t('localSimulator.switchDevice')}
          title={`${device.name} · ${device.runtime}`} onClick={resetSelection}>
          <i className="sim-dot" /><strong>{device.name}</strong><small>{device.runtime}</small><ChevronDown size={13} />
        </button>
        {ready && <button type="button" aria-label={frameLabel} title={frameLabel} aria-pressed={framed}
          onClick={() => setFramed(value => !value)}><Smartphone size={17} /></button>}
        {retry ? <button type="button" onClick={resetSelection}>{t('localSimulator.switchDevice')}</button> :
          <button type="button" onClick={() => stop('detached')}
            aria-label={t(ready ? 'localSimulator.disconnect' : 'localSimulator.cancel')}>
            {ready && <Unplug size={15} />}{t(ready ? 'localSimulator.disconnectShort' : 'localSimulator.cancelWait')}
          </button>}
      </div>
      {ready && frame ? <>
        <div className="sim-stage">
          <div className={framed ? 'sim-phone' : 'sim-plain'} style={{
            width: `min(100cqw, ${100 * frame.width / frame.height}cqh)`, aspectRatio: `${frame.width} / ${frame.height}`
          }}>
            <div className="ds-local-simulator__screen" onPointerDown={onPointerDown} onPointerUp={onPointerUp}
              onWheel={event => {
                if (!event.deltaY || gesture.current) return
                const distance = Math.sign(event.deltaY) * Math.min(.38, Math.max(.1, Math.abs(event.deltaY) / 800))
                void sendInput({ kind: 'swipe', x: .5, y: .5 + distance, endX: .5, endY: .5 - distance, durationMs: 220 })
              }} onPointerCancel={cancelPointer} onLostPointerCapture={cancelPointer}>
              <img draggable={false} src={frame.image} alt={t('localSimulator.screen')} />
            </div>
          </div>
        </div>
        {attachStatus && <p className="sim-feedback" role={attachStatus === 'error' ? 'alert' : 'status'}>
          {t(`localSimulator.attachment.${attachStatus}`)}
        </p>}
        {keyboard && <form className="sim-input" onSubmit={async event => {
          event.preventDefault()
          if (validText && await sendInput({ kind: 'text', text })) setText('')
        }}>
          <input type="text" autoFocus aria-label={t('localSimulator.text')} aria-describedby={textHint}
            placeholder={t('localSimulator.text')} autoComplete="off" spellCheck={false} maxLength={200}
            readOnly={inputPending} aria-invalid={text.length > 0 && !validText} value={text}
            onChange={event => setText(event.target.value)} />
          <button type="submit" className="sim-primary" aria-label={t('localSimulator.type')} disabled={inputPending || !validText}>
            <ArrowUp size={17} />
          </button>
          <small id={textHint}>{extended && !unicode && platform === 'android' ? t('localSimulator.ime') : t(text && !validText ? (platform === 'ios' ? 'localSimulator.textIos' : 'localSimulator.textAndroid') : 'localSimulator.inputHint')}</small>
          <small>{text.length} / 200</small>
        </form>}
        <div className="sim-dock">
          {buttons.map(button => {
            const Icon = platform === 'android' && button === 'home' ? Circle : controls[button]
            const label = t(`localSimulator.button.${button}`)
            return <button key={button} type="button" aria-label={label} title={label} disabled={inputPending}
              onClick={() => { void sendInput({ kind: 'button', button }) }}><Icon size={18} /></button>
          })}
          <button type="button" aria-label={keyboardLabel} title={keyboardLabel} aria-expanded={keyboard}
            onClick={() => setKeyboard(value => !value)}><Keyboard size={18} /></button>
          <button type="button" aria-label={t('localSimulator.attach')} disabled={!onAttachImage || attachPending}
            onClick={() => { void attach() }}><Camera size={18} />{t('localSimulator.attachShort')}</button>
        </div>
        {api.tools && <div className="sim-tools">
          <button type="button" disabled={!working && !threadId} aria-pressed={ai}
            onClick={() => void (ai || working ? tools('disable') : tools('enable', threadId ?? undefined))}>
            {working ? (zh ? '取消操作' : 'Cancel') : ai ? (zh ? '停止 AI 控制' : 'Stop AI') : (zh ? '允许 AI 控制' : 'Enable AI')}
          </button>
          {api.inspect && <DeviceInspector frame={frame} inspect={api.inspect} viewId={session.current!.id} zh={!!zh} select={setQuery} />}
          <details><summary>{zh ? '项目调试' : 'Project'}</summary>
            {(['detect','run','logs'] as const).map((action, i) => <button type="button" key={action} disabled={working}
              onClick={() => void tools(action)}>{(zh ? ['识别项目','构建并运行','应用日志'] : ['Detect','Build & run','Logs'])[i]}</button>)}
            <input placeholder={zh ? '控件文字或 ID' : 'Label or ID'} maxLength={160} value={query} onChange={e => setQuery(e.target.value)} />
            <button type="button" disabled={working || !query.trim()} onClick={() => void tools('locate', query.trim())}>{zh ? '定位代码' : 'Find code'}</button>
          </details>
          {report && <output>{report}</output>}
        </div>}
      </> : <div className="sim-center">
        <div className="sim-state">
          {retry ? <>
            <MonitorOff size={34} />
            <strong role="alert">{t(`localSimulator.status.${status}`)}</strong>
            {diagnostic && <p>{diagnostic}</p>}
            {status === 'interrupted' && <p> {t('localSimulator.reconnectHint')}</p>}
            <button type="button" className="sim-primary" disabled={!active} onClick={() => { void connect() }}>
              {t(device.booted ? 'localSimulator.retry' : 'localSimulator.retryBoot')}
            </button>
          </> : <>
            <LoaderCircle size={34} />
            <strong role="status">{device.booted ? t('localSimulator.status.connecting') : t('localSimulator.starting', { name: device.name })}</strong>
            {!device.booted && <p>{t('localSimulator.bootHint')}</p>}
            <p>{t('localSimulator.cancelHint')}</p>
            <WaitingTime />
          </>}
        </div>
      </div>}
    </>}
  </section>
}
