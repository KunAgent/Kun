import { forwardRef, useCallback, useEffect, useImperativeHandle, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { ListChecks } from 'lucide-react'
import type { PrototypePlayerScreen } from '../../../design/prototype-player'
import {
  installFlowObserver, readFlowSignal, stopFlowObserver, type LocalAction, type LocalOutcome
} from '../../../design/prototype-player/flow-observer'
import { executeDesignHtmlPreviewScript, type DesignHtmlPreviewHostRenderProps } from '../DesignHtmlPreviewHost'

type Route = 'navigate' | 'back'
type Outcome = LocalOutcome | 'waiting' | 'arrived' | 'missing' | 'noBack' | 'unverified'
type Step = { id: number; from: string; to?: string; action: LocalAction | Route; outcome: Outcome }
type Pending = { id: number; to: string; timer: number }
export type FlowReviewHandle = { route: (action: Route, to?: string) => void }

type Props = {
  currentId: string | null
  path: string
  screens: readonly PrototypePlayerScreen[]
  preview: DesignHtmlPreviewHostRenderProps
}

const outcomeKeys = {
  changed: 'designFlowChanged', quiet: 'designFlowQuiet', invalid: 'designFlowInvalid',
  error: 'designFlowError', interrupted: 'designFlowInterrupted', waiting: 'designFlowWaiting',
  arrived: 'designFlowArrived', missing: 'designFlowMissing', noBack: 'designFlowNoBack', unverified: 'designFlowUnverified'
} as const
const actionKeys = {
  activate: 'designFlowActivate', submit: 'designFlowSubmit', change: 'designFlowChange',
  navigate: 'designFlowNavigate', back: 'designFlowBack'
} as const
const limit = 40

// Mounted only while the player is open. Guest events are hints, not commands;
// only the player can name a screen or report a resolved navigation target.
export const PrototypeFlowReview = forwardRef<FlowReviewHandle, Props>(function PrototypeFlowReview(
  { currentId, path, screens, preview }, ref
) {
  const { t } = useTranslation('common')
  const [recording, setRecording] = useState(false)
  const [steps, setSteps] = useState<Step[]>([])
  const [epoch, setEpoch] = useState(0)
  const [observing, setObserving] = useState(false)
  const serial = useRef(0)
  const pending = useRef<Pending | null>(null)
  const { webview, webviewMountNonce, state } = preview
  const { error, is3d, fileUrl, relativePath, webviewUrl, ready, renderState } = state
  const eligible = !!currentId && !!path && path === relativePath && !error && !is3d && renderState === 'renderable'

  const settle = useCallback((outcome: Outcome): void => {
    const trip = pending.current
    if (!trip) return
    window.clearTimeout(trip.timer)
    pending.current = null
    setSteps(rows => rows.map(row => row.id === trip.id ? { ...row, outcome } : row))
  }, [])
  const append = useCallback((step: Omit<Step, 'id'>): number => {
    const id = ++serial.current
    setSteps(rows => [{ ...step, id }, ...rows.slice(0, limit - 1)])
    return id
  }, [])
  useImperativeHandle(ref, () => ({
    route(action, to) {
      if (!recording || !currentId || pending.current?.to === to && to) return
      settle('interrupted')
      if (!to || to === currentId) {
        append({ from: currentId, action, outcome: to ? 'quiet' : action === 'back' ? 'noBack' : 'missing' })
        return
      }
      const id = append({ from: currentId, action, to, outcome: 'waiting' })
      pending.current = { id, to, timer: window.setTimeout(() => settle('unverified'), 8000) }
    }
  }), [append, currentId, recording, settle])

  useEffect(() => () => {
    if (pending.current) window.clearTimeout(pending.current.timer)
    pending.current = null
  }, [])
  useEffect(() => {
    if (pending.current && pending.current.to !== currentId) settle('interrupted')
    else if (error || (path === relativePath && is3d)) settle('unverified')
  }, [currentId, error, is3d, path, relativePath, settle])

  useEffect(() => {
    setObserving(false)
    if (!recording || !eligible || !currentId || !webview || !webviewUrl || !fileUrl) return
    let disposed = false
    let sequence = 0
    let lastSignal = -Infinity
    const channel = `kun-flow:${crypto.randomUUID()}:`
    const install = (): void => {
      const attempt = ++sequence
      const result = executeDesignHtmlPreviewScript(webview, installFlowObserver(channel, fileUrl))
      void Promise.resolve(result).then(installed => {
        if (disposed || attempt !== sequence) return
        setObserving(installed === true)
        // A resolved link is not a successful transition until the correct guest
        // has a body at the authorized path. Never count a sidebar jump as a test.
        if (installed === true && pending.current?.to === currentId) settle('arrived')
      })
    }
    const onMessage = (event: Event): void => {
      const signal = readFlowSignal((event as Event & { message?: unknown }).message, channel)
      if (disposed || !signal || performance.now() - lastSignal < 60) return
      lastSignal = performance.now()
      append({ from: currentId, ...signal })
    }
    const onFailure = (event: Event): void => {
      const failure = event as Event & { errorCode?: number; isMainFrame?: boolean }
      if (failure.errorCode === -3 || failure.isMainFrame === false) return
      sequence++
      setObserving(false)
      if (pending.current?.to === currentId) settle('unverified')
    }
    webview.addEventListener('console-message', onMessage)
    webview.addEventListener('dom-ready', install)
    webview.addEventListener('did-finish-load', install)
    webview.addEventListener('did-fail-load', onFailure)
    webview.addEventListener('render-process-gone', onFailure)
    if (ready) install()
    return () => {
      disposed = true
      webview.removeEventListener('console-message', onMessage)
      webview.removeEventListener('dom-ready', install)
      webview.removeEventListener('did-finish-load', install)
      webview.removeEventListener('did-fail-load', onFailure)
      webview.removeEventListener('render-process-gone', onFailure)
      void executeDesignHtmlPreviewScript(webview, stopFlowObserver(channel))
    }
  }, [append, currentId, eligible, epoch, fileUrl, ready, recording, settle, webview, webviewMountNonce, webviewUrl])

  const title = (id: string): string => screens.find(screen => screen.id === id)?.title || '—'
  if (!recording && !steps.length && is3d) return null
  return (
    <section className="mb-3 shrink-0 border-b border-ds-border pb-2 text-xs" aria-label={t('designFlowTitle')}>
      <div className="flex flex-wrap items-center gap-1">
        <ListChecks className="h-4 w-4 text-accent" />
        <strong className="mr-auto">{t('designFlowTitle')}</strong>
        {steps.length > 0 && <button type="button" className="rounded px-1.5 py-1.5 text-ds-muted hover:bg-ds-hover"
          onClick={() => { settle('interrupted'); setSteps([]); setEpoch(n => n + 1) }}>{t('clear')}</button>}
        <button type="button" aria-pressed={recording} disabled={!recording && (!eligible || !ready)}
          className="rounded-md bg-accent/10 px-2 py-1.5 font-medium text-accent hover:bg-accent/20 disabled:opacity-40"
          onClick={() => { if (recording) settle('interrupted'); setRecording(!recording) }}>
          {t(recording ? 'designFlowStop' : 'designFlowStart')}
        </button>
      </div>
      {(recording || steps.length > 0) && <p className="mt-1 text-[11px] leading-4 text-ds-muted" role="status">
        {t(recording && !observing ? 'designFlowNotReady' : 'designFlowHint')}
      </p>}
      <ol className="max-h-[30vh] divide-y divide-ds-border-muted overflow-y-auto overscroll-contain" aria-live="polite">
        {steps.map(step => <li key={step.id} className="py-1.5" data-flow-outcome={step.outcome}>
          <div className="break-words font-medium">{step.id}. {title(step.from)}{step.to && ` → ${title(step.to)}`}</div>
          <span className={step.outcome === 'arrived' || step.outcome === 'changed' || step.outcome === 'waiting'
            ? 'text-ds-muted' : 'text-amber-700 dark:text-amber-300'}>
            {t(actionKeys[step.action])} · {t(outcomeKeys[step.outcome])}
          </span>
        </li>)}
      </ol>
    </section>
  )
})
