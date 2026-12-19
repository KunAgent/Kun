import { useEffect, useRef, useState, type KeyboardEvent } from 'react'
import { parseClawUserPromptForDisplay, type AppSettingsV1 } from '@shared/app-settings'
import type { ChatBlock } from '../../agent/types'
import { composerFileContextUserText } from '../../lib/composer-file-references'
import { SETTINGS_CHANGED_EVENT } from '../../lib/keyboard-shortcut-settings'
import { parseWritePromptForDisplay } from '../../write/quoted-selection'
import { groupTurns, isAppendedUserBlock } from './message-timeline-turns'

export type ComposerPredictionMessage = { role: 'user' | 'assistant'; text: string }
export type ComposerPredictionCompletion = { id: string; messages: readonly ComposerPredictionMessage[] }

type Options = {
  target: string | null | undefined
  completion?: ComposerPredictionCompletion | null
  value: string
  available: boolean
  blocked?: boolean
  beforeRequest?: (signal: AbortSignal) => Promise<boolean>
  onAccept: (text: string) => void
}

const CONTEXT_CHAR_LIMIT = 6_000
// A completion can become visible before the final text is reconciled from the runtime.
const PROJECTION_WINDOW_MS = 3_000
// Replies often finish while the user looks at another app; trigger once when they return.
const FOCUS_RESUME_WINDOW_MS = 10 * 60_000
const recordedRequests = new Set<string>()

function reserveRequest(key: string): boolean {
  if (recordedRequests.has(key)) return false
  recordedRequests.add(key)
  if (recordedRequests.size > 512) {
    const oldest = recordedRequests.values().next().value
    if (oldest !== undefined) recordedRequests.delete(oldest)
  }
  return true
}

function budgetText(text: string, limit: number): string {
  if (text.length <= limit) return text
  // Preserve both the original topic and the conclusion of long replies.
  const left = Math.floor((limit - 1) / 2)
  if (left <= 0) return text.slice(-limit).replace(/^[\uDC00-\uDFFF]/, '')
  const first = text.slice(0, left).replace(/[\uD800-\uDBFF]$/, '')
  const last = text.slice(-(limit - left - 1)).replace(/^[\uDC00-\uDFFF]/, '')
  return `${first}…${last}`
}

export function boundComposerPredictionMessages(messages: readonly ComposerPredictionMessage[]): ComposerPredictionMessage[] {
  const result: ComposerPredictionMessage[] = []
  let remaining = CONTEXT_CHAR_LIMIT
  for (const entry of messages.slice(-6).reverse()) {
    const text = entry.text.trim()
    if (!text || remaining <= 0) continue
    // Leave space for the user message paired with a long final answer.
    const limit = Math.min(remaining, entry.role === 'assistant' ? 3_800 : 2_200)
    const bounded = budgetText(text, limit)
    if (!bounded) continue
    result.unshift({ role: entry.role, text: bounded })
    remaining -= bounded.length
  }
  return result
}

function visibleUserText(block: Extract<ChatBlock, { kind: 'user' }>): string {
  const display = block.meta?.displayText?.trim()
  if (display) return display
  const text = composerFileContextUserText(block.text)
  const writePrompt = parseWritePromptForDisplay(text)
  if (writePrompt) return writePrompt.userInput
  return parseClawUserPromptForDisplay(text).text
}

/** Build context from the completed turn's timeline, excluding later turns and process blocks. */
export function composerPredictionMessages(blocks: readonly ChatBlock[], turnId: string): ComposerPredictionMessage[] {
  const turns = groupTurns([...blocks])
  const index = turns.findIndex((turn) => turn.turnId === turnId || turn.blocks.some((block) => block.turnId === turnId))
  if (index < 0) return []

  const messages: ComposerPredictionMessage[] = []
  for (const turn of turns.slice(Math.max(0, index - 2), index + 1)) {
    const answer = turn.blocks.filter((block) => block.kind === 'assistant').reverse()
      .map((block) => block.text.replace(/<think>[\s\S]*?(?:<\/think>|$)/gi, '').trim()).find(Boolean)
    const users = (turn.user ? [turn.user, ...turn.blocks] : turn.blocks)
      .filter(isAppendedUserBlock).map(visibleUserText).filter((text) => text.trim())
    if (answer && users.length) {
      messages.push({ role: 'user', text: users.join('\n') }, { role: 'assistant', text: answer })
    } else if (turn === turns[index]) {
      return []
    }
  }
  return boundComposerPredictionMessages(messages)
}

function readSelection(settings: AppSettingsV1 | undefined): string {
  const config = settings?.agents?.kun?.composerPrediction
  const provider = config?.providerId?.trim()
  const model = config?.model?.trim()
  return config?.enabled && provider && model ? JSON.stringify([provider, model]) : ''
}

function windowAvailable(): boolean {
  return typeof document !== 'undefined' && document.visibilityState !== 'hidden' &&
    typeof document.hasFocus === 'function' && document.hasFocus()
}

export function useComposerPrediction(options: Options) {
  const { target, completion, value, available, blocked, beforeRequest, onAccept } = options
  const bridge = typeof window === 'undefined' ? undefined : window.kunGui?.composerPrediction
  const [selection, setSelection] = useState('')
  const [, setFocusEpoch] = useState(0)
  const [preview, setPreview] = useState<{ key: string; selection: string; text: string } | null>(null)
  const observation = useRef({ target, id: completion?.id, consumed: true, waitingForFocus: false, startedAt: 0 })
  const pending = useRef<{ id: string; key: string; cancel: () => void } | null>(null)
  const capable = Boolean(target && bridge)
  const id = completion?.id
  const key = target && id ? JSON.stringify([target, id]) : ''
  const ready = Boolean(key && selection && available && !blocked && !value)
  const focused = capable && ready && windowAvailable()
  const suggestion = ready && preview?.key === key && preview.selection === selection ? preview.text : null

  useEffect(() => {
    if (!bridge) return
    let active = true
    let receivedEvent = false
    const changed = (event: Event): void => {
      receivedEvent = true
      setSelection(readSelection((event as CustomEvent<AppSettingsV1>).detail))
    }
    window.addEventListener(SETTINGS_CHANGED_EVENT, changed)
    void window.kunGui.getSettings?.().then((settings) => {
      if (active && !receivedEvent) setSelection(readSelection(settings))
    }).catch(() => undefined)
    return () => {
      active = false
      window.removeEventListener(SETTINGS_CHANGED_EVENT, changed)
    }
  }, [bridge])

  const dismiss = (): boolean => {
    const hadPrediction = Boolean(pending.current || suggestion)
    observation.current.consumed = true
    observation.current.waitingForFocus = false
    pending.current?.cancel()
    pending.current = null
    setPreview(null)
    return hadPrediction
  }

  useEffect(() => {
    if (!capable) return
    const syncFocus = (): void => { setFocusEpoch((epoch) => epoch + 1) }
    window.addEventListener('focus', syncFocus)
    window.addEventListener('blur', syncFocus)
    document.addEventListener('visibilitychange', syncFocus)
    return () => {
      pending.current?.cancel()
      pending.current = null
      window.removeEventListener('focus', syncFocus)
      window.removeEventListener('blur', syncFocus)
      document.removeEventListener('visibilitychange', syncFocus)
    }
  }, [capable])

  useEffect(() => {
    const current = observation.current
    const targetChanged = current.target !== target
    // Busy projections can temporarily hide the last completion. Keep its identity so
    // revealing it again does not turn an old reply into a new prediction candidate.
    if (targetChanged || (id && current.id !== id)) {
      observation.current = {
        target,
        id,
        consumed: targetChanged || !ready,
        waitingForFocus: !targetChanged && ready && !focused,
        startedAt: Date.now()
      }
    }
    if (!ready || pending.current?.key !== key) {
      if (pending.current) {
        pending.current.cancel()
        pending.current = null
      }
    }
    if (preview && (!ready || preview.key !== key || preview.selection !== selection)) setPreview(null)
    const next = observation.current
    if (!ready || !bridge) {
      next.consumed = true
      next.waitingForFocus = false
      return
    }
    if (next.consumed) return
    if (!focused) {
      next.waitingForFocus = true
      return
    }
    if (next.waitingForFocus) {
      next.waitingForFocus = false
      if (Date.now() - next.startedAt > FOCUS_RESUME_WINDOW_MS) {
        next.consumed = true
        return
      }
      next.startedAt = Date.now()
    }
    const messages = boundComposerPredictionMessages(completion?.messages ?? [])
    if (!messages.some(({ role }) => role === 'user') || messages.at(-1)?.role !== 'assistant') return
    next.consumed = true
    if (Date.now() - next.startedAt > PROJECTION_WINDOW_MS || !reserveRequest(key)) return

    const requestId = crypto.randomUUID()
    const guard = beforeRequest ? new AbortController() : null
    const guardTimer = guard ? window.setTimeout(() => guard.abort(), PROJECTION_WINDOW_MS) : undefined
    let dispatched = false
    pending.current = { id: requestId, key, cancel: () => {
      guard?.abort()
      window.clearTimeout(guardTimer)
      if (dispatched) void bridge.cancel({ requestId }).catch(() => undefined)
    } }
    const request = async (): Promise<void> => {
      if (beforeRequest && guard) {
        const allowed = await beforeRequest(guard.signal)
        window.clearTimeout(guardTimer)
        if (!allowed || guard.signal.aborted) return
      }
      if (pending.current?.id !== requestId || !windowAvailable()) return
      dispatched = true
      const { suggestion: text } = await bridge.predict({ requestId, messages })
      if (pending.current?.id !== requestId) return
      if (text) setPreview({ key, selection, text })
    }
    void request().catch(() => undefined).finally(() => {
      window.clearTimeout(guardTimer)
      if (pending.current?.id === requestId) pending.current = null
    })
  }, [target, id, key, ready, focused, selection, bridge, completion, preview, beforeRequest])

  // Editing the setting invalidates an in-flight result associated with the old model.
  useEffect(() => () => {
    pending.current?.cancel()
    pending.current = null
  }, [selection])

  const accept = (): boolean => {
    if (!suggestion) return false
    dismiss()
    onAccept(suggestion)
    return true
  }

  const onKeyDown = (event: KeyboardEvent): boolean => {
    if (event.defaultPrevented || event.nativeEvent.isComposing || event.keyCode === 229) return false
    if (event.ctrlKey || event.metaKey || event.altKey || event.shiftKey) return false
    const handled = event.key === 'Tab' ? accept() : event.key === 'Escape' && dismiss()
    if (handled) event.preventDefault()
    return handled
  }

  return { suggestion, accept, dismiss, onKeyDown }
}
