import { useCallback, useEffect, useRef, useState } from 'react'
import type { KundivePanelApi, KundiveState } from '@shared/kundive'
import { useVoiceCapture } from '../components/chat/use-voice-capture'
import { useSystemDictation } from './use-system-dictation'
import type { PanelLabels } from './panel-copy'

function localVoice(lang: string) {
  return window.speechSynthesis?.getVoices().find(voice =>
    voice.localService === true && voice.lang.toLowerCase().split(/[-_]/)[0] === lang)
}

function useReplies(lang: string, state: KundiveState) {
  const [enabled, setEnabled] = useState(false)
  const [available, setAvailable] = useState(false)
  const [speaking, setSpeaking] = useState(false)
  const current = useRef<SpeechSynthesisUtterance | null>(null)
  const cancel = useCallback(() => {
    if (!current.current) return
    current.current = null
    window.speechSynthesis?.cancel()
    setSpeaking(false)
  }, [])
  useEffect(() => {
    const synth = window.speechSynthesis
    function refresh() {
      const ready = !!localVoice(lang) && !!window.SpeechSynthesisUtterance
      setAvailable(ready)
      if (!ready) { cancel(); setEnabled(false) }
    }
    refresh()
    synth?.addEventListener('voiceschanged', refresh)
    return () => { synth?.removeEventListener('voiceschanged', refresh); cancel() }
  }, [lang, cancel])

  // A guide is later published again as done. Never read the same reply twice,
  // nor speak old messages when the user turns the switch on.
  const last = useRef(state.message)
  useEffect(() => {
    const message = state.message
    const previous = last.current
    last.current = message
    // Drive keeps the microphone open even while it responds.
    if (state.drive || !enabled || !message || !['guiding', 'done'].includes(state.phase)) { cancel(); return }
    if (previous === message || document.hidden || !document.hasFocus()) return
    const voice = localVoice(lang)
    if (!voice) return // Never allow the system to pick a network voice.
    cancel()
    const item = new SpeechSynthesisUtterance(message)
    item.voice = voice
    item.lang = voice.lang
    item.onend = item.onerror = () => {
      if (current.current === item) { current.current = null; setSpeaking(false) }
    }
    current.current = item
    setSpeaking(true)
    try { window.speechSynthesis.speak(item) } catch { cancel() }
  }, [enabled, state, lang, cancel])
  return { available, enabled, setEnabled, speaking, cancel }
}

type Source = number | string
export function usePanelVoice(api: KundivePanelApi, t: PanelLabels, lang: string, state: KundiveState,
  available: boolean, running: boolean, system: boolean, languages: string[] | undefined,
  append: (text: string, sendFor: string | undefined, finished: boolean) => void) {
  const replies = useReplies(lang, state)
  const [shortcut, setShortcut] = useState('')
  const [live, setLive] = useState(false)
  const held = useRef<Source | null>(null)
  const released = useRef(false)
  const inFlight = useRef<symbol | null>(null)
  const dictation = useSystemDictation(api, t, (text, sendFor, finished) => {
    held.current = null
    append(text, sendFor, finished)
  })
  const language = dictation.language ?? lang
  const ready = available && (!system || !languages || languages.includes(language))
  const provider = useVoiceCapture({
    messages: { failed: () => t.voiceError, captureFailed: t.voiceError, micDenied: t.micDenied, tooShort: t.voiceError },
    transcribe: async request => {
      // Also reject unexpected recorder stops (device lost, duration limit).
      if (!released.current || document.hidden || !document.hasFocus()) return { ok: false, message: '' }
      released.current = false
      const token = Symbol()
      inFlight.current = token
      try {
        const result = await api.transcribe(request)
        return result.ok && result.text.trim() ? result : { ok: false, message: '' }
      } finally { if (inFlight.current === token) inFlight.current = null }
    },
    onText: text => append(text.trim(), undefined, true)
  })
  const { start, stop, error, status, getLevel, startedAtMs, clearError } = system ? dictation : provider
  const { partial, sending, finishAsDraft } = dictation
  const discardSystem = dictation.cancel
  const discardProvider = provider.cancel
  const resetCapture = useCallback(() => {
    held.current = null
    released.current = false
    discardSystem()
    discardProvider()
  }, [discardSystem, discardProvider])
  const cancelSpeech = replies.cancel
  const cancel = useCallback(() => {
    setLive(false)
    resetCapture()
    cancelSpeech()
    // Main serializes transcription and planning. Only interrupt an actual
    // transcription, never stop a running plan merely because focus moved.
    if (inFlight.current) {
      inFlight.current = null
      void api.stop().catch(() => undefined)
    }
  }, [resetCapture, cancelSpeech, api])

  useEffect(() => {
    function hide() { if (document.hidden) cancel() }
    function blur() {
      // Permission sheets may take focus before the system mic has opened.
      // Held keys still cancel because their release may go to another app.
      if (system && status === 'starting' && held.current === null) return
      cancel()
    }
    window.addEventListener('blur', blur)
    window.addEventListener('pagehide', cancel)
    document.addEventListener('visibilitychange', hide)
    return () => {
      window.removeEventListener('blur', blur)
      window.removeEventListener('pagehide', cancel)
      document.removeEventListener('visibilitychange', hide)
    }
  }, [system, status, cancel])

  function press(source: Source) {
    if (held.current !== null || !ready || live || running || status !== 'idle') return
    replies.cancel()
    // Tap-to-toggle has no matching keyup or pointerup to wait for.
    if (source !== 'capsule') held.current = source
    released.current = false
    start()
  }
  function finish() {
    released.current = true
    stop()
  }
  function beginCommand(sendFor: string) {
    if (!system || !ready || live || running || status !== 'idle' || !sendFor) return
    replies.cancel()
    dictation.start(sendFor)
  }
  function release(source: Source, aborted = false) {
    if (held.current !== source) return
    held.current = null
    if (aborted || status !== 'recording') resetCapture()
    else finish()
  }
  useEffect(() => {
    function down(event: KeyboardEvent) {
      if (event.key === 'Escape' && (live || status !== 'idle' || replies.speaking)) {
        event.preventDefault()
        cancel()
        return
      }
      if (event.isComposing || !shortcut || event.code !== shortcut || !event.ctrlKey || !event.shiftKey || event.metaKey || event.altKey) return
      event.preventDefault()
      if (!event.repeat) press(event.code)
    }
    function up(event: KeyboardEvent) { release(event.code) }
    window.addEventListener('keydown', down)
    window.addEventListener('keyup', up)
    return () => { window.removeEventListener('keydown', down); window.removeEventListener('keyup', up) }
  })

  // Continuous dictation is a sequence of bounded recordings, separate from WebRTC Live.
  // A manual submission suspends the mic until the reply (including TTS) finishes.
  useEffect(() => {
    if (!ready || error) {
      resetCapture()
      setLive(false)
    }
  }, [ready, error, resetCapture])
  useEffect(() => {
    if (!live || !ready || running || replies.speaking || status !== 'idle' || error) return
    const timer = window.setTimeout(() => {
      if (!document.hidden && document.hasFocus() && !window.speechSynthesis?.speaking) start()
      else cancel()
    }, 350)
    return () => window.clearTimeout(timer)
  }, [live, ready, running, replies.speaking, status, error, start, cancel])
  useEffect(() => {
    if (status !== 'recording') return
    if (!live && !sending) {
      if (!system) return
      const timer = window.setTimeout(stop, Math.max(0, startedAtMs + 50_000 - Date.now()))
      return () => window.clearTimeout(timer)
    }
    let lastSound = Date.now()
    let samples = 0
    const timer = window.setInterval(() => {
      const now = Date.now()
      if (getLevel() > 0.07) { lastSound = now; samples++ }
      const heard = system ? !!partial.trim() : samples >= 2
      if (now - startedAtMs >= 30_000) {
        window.clearInterval(timer)
        // Never submit a timed-out fragment as a command.
        if (system) finishAsDraft()
        else if (heard) { released.current = true; stop() }
        else cancel()
      } else if (heard && now - lastSound >= (sending ? 1500 : 950)) {
        window.clearInterval(timer)
        released.current = true
        stop()
      }
    }, 100)
    return () => window.clearInterval(timer)
  }, [live, sending, system, partial, status, getLevel, startedAtMs, stop, finishAsDraft, cancel])

  function beginLive() {
    if (!ready || running || status !== 'idle') return
    replies.cancel()
    clearError()
    setLive(true)
  }
  const busy = live || status !== 'idle'
  const label = status === 'recording' ? (sending ? t.finishSend : system ? t.finish : live ? t.listening : t.release)
    : status === 'idle' ? (live ? t.starting : system ? t.dictate : t.hold) : t[status]
  function finishRecording() {
    if (status !== 'recording') return
    held.current = null
    setLive(false)
    finish()
  }
  return { system, ready, partial, sending, beginCommand, language, languages, setLanguage: dictation.setLanguage,
    replies, shortcut, setShortcut, live, beginLive, press, release, cancel, resetCapture,
    status, error, clearError, busy, label, startedAtMs, getLevel, finishRecording }
}
