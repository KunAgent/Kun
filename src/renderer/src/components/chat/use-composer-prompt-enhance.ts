import { translationConfigured, translationRoute } from '@shared/chat-translation'
import { keyboardEventToShortcut } from '@shared/keyboard-shortcuts'
import { draftBinding, serviceName, startTranslation, useChatTranslation } from './translation/chat-translation'
import { useCallback, useEffect, useLayoutEffect, useReducer, useRef, type KeyboardEvent as ReactKeyboardEvent, type RefObject } from 'react'
import type { ModelProviderModelGroup } from '@shared/kun-gui-api'
import { useChatStore } from '../../store/chat-store'
import {
  INITIAL_PROMPT_ENHANCE_STATE,
  decidePromptEnhanceClick,
  isPromptEnhanceUndoShortcut,
  promptEnhanceReducer,
  resolvePromptEnhanceTarget,
  type DraftTranslation,
  type PromptEnhanceState,
  type PromptEnhanceTarget
} from './composer-prompt-enhance-state'
import { usePromptOptimizationSettings } from './use-voice-dictation'

const EMPTY_NOTICE_MS = 3_000
const EMPTY_GROUPS: ModelProviderModelGroup[] = []

export type ComposerPromptEnhance = {
  visible: boolean
  optimizeVisible: boolean
  translationReady: boolean
  translation: ReturnType<typeof useChatTranslation>
  translate: (kind?: DraftTranslation['kind']) => void
  /** False while the composer itself cannot be edited (e.g. a thread is loading). */
  editable: boolean
  running: boolean
  state: PromptEnhanceState
  target: PromptEnhanceTarget
  onClick: () => void
  onUndo: () => void
  onDismiss: () => void
  /** Returns true when the keydown was consumed (Esc cancels, Cmd/Ctrl+Z undoes the rewrite). */
  handleKeyDown: (event: ReactKeyboardEvent<HTMLTextAreaElement>) => boolean
}

function newRequestId(): string {
  return typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
    ? crypto.randomUUID()
    : `enhance-${Date.now()}-${Math.random().toString(36).slice(2)}`
}

export function useComposerPromptEnhance(options: {
  available: boolean
  editable: boolean
  input: string
  setInput: (value: string) => void
  textareaRef: RefObject<HTMLTextAreaElement | null>
  setCursor: (cursor: number) => void
  activeThreadId: string | null | undefined
  providerId: string
  model: string
  kunHarness: boolean
  /** Display name of a non-Kun agent driving the composer through its own sign-in. */
  agentLabel?: string
}): ComposerPromptEnhance {
  const settings = usePromptOptimizationSettings()
  const kunGroups = useChatStore((state) => state.composerModelGroups) ?? EMPTY_GROUPS
  const [state, dispatch] = useReducer(promptEnhanceReducer, INITIAL_PROMPT_ENHANCE_STATE)
  const stateRef = useRef(state)
  stateRef.current = state
  const inputRef = useRef(options.input)
  inputRef.current = options.input
  const bridgeReady = typeof window !== 'undefined' && typeof window.kunGui?.optimizePrompt === 'function'
  const translationContext = useChatTranslation()
  const translation = options.available ? translationContext : null
  const translationKey = translation && `${translationRoute(translation.settings)}:${translation.settings.draftLanguage}`
  const translationJob = useRef<ReturnType<typeof startTranslation> | null>(null)
  const optimizeVisible = options.available && settings?.enabled === true && bridgeReady
  const visible = optimizeVisible || !!translation
  const translationReady = !!translation && !state.undo?.translation &&
    (translation.settings.draftLanguage === 'en' ? /\p{Script=Han}/u : /[a-z]/i).test(options.input)
  const target = resolvePromptEnhanceTarget({
    settings: settings ?? { providerId: '', model: '' },
    providerId: options.providerId,
    model: options.model,
    kunGroups,
    kunHarness: options.kunHarness,
    agentLabel: options.agentLabel
  })

  const { activeThreadId, editable, input, setInput, textareaRef, setCursor } = options
  const pendingSelection = useRef<{ text: string; threadId: typeof activeThreadId } | null>(null)
  const replaceDraft = (text: string, translated = false): void => {
    pendingSelection.current = { text, threadId: activeThreadId }
    const field = textareaRef.current
    // Electron clears the native undo history on a programmatic textarea.value write.
    // Commit the translation as one edit so undo after a later keystroke still works.
    if (translated && field && document.activeElement === field && field.value === inputRef.current &&
        typeof document.execCommand === 'function') {
      const locked = field.readOnly
      try {
        field.readOnly = false
        field.select()
        document.execCommand('insertText', false, text)
      } finally {
        field.readOnly = locked
      }
    }
    setInput(text)
  }

  useLayoutEffect(() => {
    const selection = pendingSelection.current
    if (!selection || state.running) return
    pendingSelection.current = null
    const textarea = textareaRef.current
    if (!textarea || !editable || selection.threadId !== activeThreadId || selection.text !== input) return
    // Return focus in the commit that unlocks the draft; otherwise Enter can still hit the toolbar button.
    textarea.focus()
    textarea.setSelectionRange(input.length, input.length)
    setCursor(input.length)
  }, [activeThreadId, editable, input, setCursor, state, textareaRef])

  const cancel = useCallback((): void => {
    if (translationJob.current) {
      translationJob.current.cancel()
      translationJob.current = null
      dispatch({ type: 'cancelled' })
      return
    }
    const running = stateRef.current.running
    if (!running) return
    dispatch({ type: 'cancelled' })
    void window.kunGui?.cancelPromptOptimization?.({ requestId: running.requestId }).catch(() => undefined)
  }, [])

  useLayoutEffect(() => () => {
    if (translationJob.current) cancel()
  }, [translationKey, activeThreadId, cancel])

  const translate = (kind: DraftTranslation['kind'] = 'draft'): void => {
    if (!translation || !editable || state.running || translationJob.current) return
    const config = translation.settings
    if (!translationConfigured(config) || (kind === 'polish' && config.backend !== 'llm')) {
      translation.openSettings()
      return
    }
    const action = { kind, language: config.draftLanguage }
    if (!input.trim()) return dispatch({ type: 'blocked', notice: { kind: 'translation', code: 'empty', action } })
    const job = startTranslation(config, { kind, text: input })
    translationJob.current = job
    const { requestId } = job
    dispatch({ type: 'started', requestId, source: input, label: serviceName(config), translation: action })
    textareaRef.current?.focus()
    void job.result.then((result) => {
      if (translationJob.current !== job) return
      translationJob.current = null
      if (result.ok && inputRef.current === input) {
        replaceDraft(result.text, true)
        dispatch({ type: 'translated', requestId, text: result.text })
        return
      }
      dispatch({ type: 'cancelled' })
      if (!result.ok && result.code === 'cancelled') return
      const code = result.ok || inputRef.current !== input ? 'stale' : result.code
      dispatch({ type: 'blocked', notice: { kind: 'translation', code, action } })
    })
  }

  const onClick = (): void => {
    const decision = decidePromptEnhanceClick({ state, text: options.input, target })
    if (decision === 'cancel') return cancel()
    if (!options.editable) return
    if (decision === 'empty') return dispatch({ type: 'blocked', notice: { kind: 'empty' } })
    if (target.kind === 'unsupported') {
      return dispatch({ type: 'blocked', notice: { kind: 'unsupported', agentLabel: target.agentLabel } })
    }
    const requestId = newRequestId()
    const source = options.input
    dispatch({ type: 'started', requestId, source, label: target.label })
    const selection = target.providerId ? { providerId: target.providerId, model: target.model } : {}
    void window.kunGui.optimizePrompt({ text: source, requestId, ...selection })
      .catch((error: unknown) => ({
        ok: false as const, code: 'failed' as const, message: error instanceof Error ? error.message : String(error)
      }))
      .then((result) => {
        if (stateRef.current.running?.requestId !== requestId) return
        // The draft is read-only while running; another surface (dictation, a slash command) may still replace it.
        if (result.ok && inputRef.current !== source) return dispatch({ type: 'cancelled' })
        if (result.ok) replaceDraft(result.text)
        dispatch({ type: 'resolved', requestId, result })
      })
  }

  const onUndo = (): void => {
    const undo = stateRef.current.undo
    if (!undo || inputRef.current !== undo.enhanced || stateRef.current.running) return
    replaceDraft(undo.original)
    dispatch({ type: 'undone' })
  }

  const onDismiss = useCallback((): void => dispatch({ type: 'dismissed' }), [])

  const handleKeyDown = (event: ReactKeyboardEvent<HTMLTextAreaElement>): boolean => {
    if (state.running && event.key === 'Escape') {
      event.preventDefault()
      cancel()
      return true
    }
    if (state.running?.translation && event.key === 'Enter') {
      event.preventDefault()
      return true
    }
    // Option can produce a dead key on macOS. Never take over a composition or AltGr input.
    if (translation?.settings.draftShortcut && event.altKey && !event.defaultPrevented &&
        !event.nativeEvent?.isComposing && !event.getModifierState?.('AltGraph') &&
        keyboardEventToShortcut({ key: /^Key[A-Z]$/.test(event.code) ? event.code.slice(3) : event.key,
          ctrlKey: event.ctrlKey, metaKey: event.metaKey, shiftKey: event.shiftKey, altKey: true
        }) === draftBinding(translation.settings.draftShortcutKey)) {
      event.preventDefault()
      if (!event.repeat) translate()
      return true
    }
    if (isPromptEnhanceUndoShortcut(event, state, options.input)) {
      event.preventDefault()
      onUndo()
      return true
    }
    return false
  }

  useEffect(() => {
    dispatch({ type: 'draft-changed', input: options.input })
  }, [options.input])

  useEffect(() => {
    if (state.notice?.kind !== 'empty') return
    const timer = window.setTimeout(() => dispatch({ type: 'dismissed' }), EMPTY_NOTICE_MS)
    return () => window.clearTimeout(timer)
  }, [state.notice])

  // Switching threads (or unmounting) abandons the rewrite of the old draft.
  useEffect(() => () => {
    cancel()
    dispatch({ type: 'reset' })
  }, [options.activeThreadId, cancel])

  return { visible, optimizeVisible, translationReady, translation, translate, editable: options.editable, running: state.running !== null, state, target, onClick, onUndo, onDismiss, handleKeyDown }
}
