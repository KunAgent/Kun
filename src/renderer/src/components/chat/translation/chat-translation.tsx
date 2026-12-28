import { createContext, lazy, Suspense, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from 'react'
import { getKunRuntimeSettings, type AppSettingsV1 } from '@shared/app-settings'
import {
  CHAT_TRANSLATION_MAX_CHARS, translationConfigured, translationRoute,
  type ChatTranslationRequest, type ChatTranslationResult, type ChatTranslationSettings
} from '@shared/chat-translation'
import { emitRendererSettingsChanged, SETTINGS_CHANGED_EVENT } from '../../../lib/keyboard-shortcut-settings'

const TranslationSettingsDialog = lazy(() => import('./TranslationSettingsDialog'))

type Translation = {
  settings: ChatTranslationSettings
  openSettings: () => void
}

const Context = createContext<Translation | null>(null)
export const useChatTranslation = () => useContext(Context)

/** Saving a reading language from an answer must not overwrite the service, keys or opt-ins. */
export async function saveTranslationSettings(chatTranslation: Partial<ChatTranslationSettings>) {
  const saved = await window.kunGui.saveSettingsSilent({ agents: { kun: { chatTranslation } } })
  emitRendererSettingsChanged(saved)
}

/** One settings subscription for the workbench, not one IPC call per historical answer. */
export function ChatTranslationHost({ children }: { children: ReactNode }) {
  const [settings, setSettings] = useState<ChatTranslationSettings | null>(null)
  const [open, setOpen] = useState(false)
  useEffect(() => {
    if (!window.kunGui?.chatTranslation) return
    let stale = false
    const apply = (data: AppSettingsV1) => {
      const next = getKunRuntimeSettings(data).chatTranslation
      // Unrelated settings changes must not restart or duplicate paid requests.
      setSettings((previous) => JSON.stringify(previous) === JSON.stringify(next) ? previous : next)
    }
    const changed = (event: Event) => {
      stale = true
      apply((event as CustomEvent<AppSettingsV1>).detail)
    }
    window.addEventListener(SETTINGS_CHANGED_EVENT, changed)
    void window.kunGui.getSettings().then((data) => { if (!stale) apply(data) }).catch(() => undefined)
    return () => { stale = true; window.removeEventListener(SETTINGS_CHANGED_EVENT, changed) }
  }, [])
  const value = useMemo(() => settings && ({ settings, openSettings: () => setOpen(true) }), [settings])
  const save = useCallback(async (chatTranslation: ChatTranslationSettings) => {
    await saveTranslationSettings(chatTranslation)
    setOpen(false)
  }, [])
  return <Context.Provider value={value}>
    {children}
    {open && settings && <Suspense fallback={null}>
      <TranslationSettingsDialog initial={settings} onSave={save} onClose={() => setOpen(false)} />
    </Suspense>}
  </Context.Provider>
}

export const draftBinding = (key: string) => window.kunGui?.platform === 'darwin' ? `Alt+Meta+${key}` : `Ctrl+Alt+${key}`
export const draftShortcut = (key: string) => draftBinding(key).replace('Alt+Meta+', '⌥⌘')
export const serviceName = (value: ChatTranslationSettings) => value.backend === 'llm' ? value.model : 'MyMemory'

export function startTranslation(
  settings: ChatTranslationSettings,
  input: Pick<ChatTranslationRequest, 'kind' | 'text' | 'context'>
) {
  const api = window.kunGui?.chatTranslation
  const requestId = crypto.randomUUID()
  const target = input.kind === 'draft' || input.kind === 'polish' ? settings.draftLanguage : settings.readingLanguage
  let cancelled = false
  async function run(): Promise<ChatTranslationResult> {
    if (!api || !translationConfigured(settings)) return { ok: false, code: 'config' }
    if (input.text.length > CHAT_TRANSLATION_MAX_CHARS) return { ok: false, code: 'limit' }
    try {
      const result = await api.translate({
        requestId, target, expectedRoute: translationRoute(settings), kind: input.kind, text: input.text,
        ...(settings.backend === 'llm' && input.context ? { context: input.context } : {})
      })
      return cancelled ? { ok: false, code: 'cancelled' } : result
    } catch { return { ok: false, code: cancelled ? 'cancelled' : 'failed' } }
  }
  return {
    requestId, result: run(),
    cancel() {
      cancelled = true
      void api?.cancel({ requestId }).catch(() => undefined)
    }
  }
}
