import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import type { DictationEvent, KundivePanelApi } from '@shared/kundive'
import type { AppLocale } from '@shared/app-locales'
import type { VoiceDictationStatus } from '../components/chat/use-voice-capture'
import type { PanelLabels } from './panel-copy'

type Capture = {
  id: number
  sendFor?: string
  finishing: boolean
  level: number
  measuredAt: number
}

export function useSystemDictation(api: KundivePanelApi, t: PanelLabels,
  onText: (text: string, sendFor: string | undefined, finished: boolean) => void) {
  const [status, setStatus] = useState<VoiceDictationStatus>('idle')
  const [startedAtMs, setStartedAtMs] = useState(0)
  const [partial, setPartial] = useState('')
  const [sending, setSending] = useState(false)
  const [language, setLanguage] = useState<AppLocale>()
  const [error, setError] = useState<keyof PanelLabels>()
  const next = useRef(0)
  const active = useRef<Capture | null>(null)
  const latest = useRef(onText)
  useLayoutEffect(() => { latest.current = onText }, [onText])
  const clearError = useCallback(() => setError(undefined), [])
  const reset = useCallback(() => {
    active.current = null
    setSending(false)
    setPartial('')
    setStatus('idle')
  }, [])
  const cancel = useCallback(() => {
    const job = active.current
    if (!job) return
    reset()
    void api.dictate({ id: job.id, action: 'cancel' }).catch(() => undefined)
  }, [api, reset])

  useEffect(() => {
    function receive(event: DictationEvent) {
      const job = active.current
      if (!job || event.id !== job.id) return
      if (event.type === 'error') {
        reset()
        if (event.code !== 'cancelled') setError(event.code === 'microphone' ? 'micDenied'
          : event.code === 'permission' ? 'speechDenied' : event.code === 'unavailable' ? 'speechUnavailable'
          : event.code === 'too-long' ? 'speechLimit' : 'voiceError')
        return
      }
      if (document.hidden || !document.hasFocus()) return cancel()
      switch (event.type) {
        case 'ready':
          setStartedAtMs(Date.now())
          setStatus('recording')
          break
        case 'level':
          job.level = event.level
          job.measuredAt = Date.now()
          break
        case 'partial':
          setPartial(event.text)
          break
        case 'final': {
          reset()
          const text = event.text.trim()
          if (!text || text.length > 4000) return setError('voiceError')
          // Early recognition end is still useful as a draft, never as a command.
          const finished = job.finishing && event.finished === true
          latest.current(text, finished ? job.sendFor : undefined, finished)
        }
      }
    }
    const off = api.onDictation(receive)
    return () => { off(); cancel() }
  }, [api, cancel, reset])

  const dispatch = useCallback((job: Capture, action: 'begin' | 'finish') => {
    const id = job.id
    void api.dictate(action === 'begin' && language ? { id, action, language } : { id, action }).catch(() => {
      if (active.current !== job) return
      cancel()
      setError('speechUnavailable')
    })
  }, [api, cancel, language])
  const start = useCallback((sendFor?: string) => {
    if (active.current || document.hidden || !document.hasFocus()) return
    const job = { id: ++next.current, sendFor, finishing: false, level: 0, measuredAt: 0 }
    active.current = job
    clearError()
    setSending(!!sendFor)
    setStatus('starting')
    dispatch(job, 'begin')
  }, [clearError, dispatch])
  const stop = useCallback(() => {
    const job = active.current
    if (!job || job.finishing) return
    job.finishing = true
    setStatus('transcribing')
    dispatch(job, 'finish')
  }, [dispatch])
  const getLevel = useCallback(() => {
    const job = active.current
    return job && Date.now() - job.measuredAt < 250 ? job.level : 0
  }, [])
  const finishAsDraft = useCallback(() => {
    if (active.current) active.current.sendFor = undefined
    setSending(false)
    stop()
  }, [stop])

  return { start, stop, finishAsDraft, cancel, getLevel, status, startedAtMs, partial, sending, language,
    setLanguage, error: error && t[error], clearError }
}
