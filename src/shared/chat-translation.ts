export type ChatLanguage = 'zh' | 'en'
export type ChatTranslationSettings = {
  backend: 'unset' | 'mymemory' | 'llm'
  providerId: string
  model: string
  draftLanguage: ChatLanguage
  readingLanguage: ChatLanguage
  autoSelection: boolean
  hoverParagraph: boolean
  draftShortcut: boolean
  /** The modifier pair is platform-specific; never intercept a bare printable key. */
  draftShortcutKey: string
}

/** Absent or invalid preferences must never opt a user into an external request. */
export function chatTranslationSettings(value?: Partial<ChatTranslationSettings>): ChatTranslationSettings {
  return {
    backend: value?.backend === 'mymemory' || value?.backend === 'llm' ? value.backend : 'unset',
    providerId: typeof value?.providerId === 'string' ? value.providerId.trim() : '',
    model: typeof value?.model === 'string' ? value.model.trim() : '',
    draftLanguage: value?.draftLanguage === 'zh' ? 'zh' : 'en',
    readingLanguage: value?.readingLanguage === 'en' ? 'en' : 'zh',
    autoSelection: value?.autoSelection === true,
    hoverParagraph: value?.hoverParagraph === true,
    draftShortcut: value?.draftShortcut !== false,
    draftShortcutKey: typeof value?.draftShortcutKey === 'string' && /^[A-Z]$/.test(value.draftShortcutKey)
      ? value.draftShortcutKey : 'E'
  }
}

export function translationRoute(settings: ChatTranslationSettings): string {
  return settings.backend === 'llm' ? JSON.stringify(['llm', settings.providerId, settings.model]) : settings.backend
}

export function translationConfigured(settings: ChatTranslationSettings): boolean {
  return settings.backend === 'mymemory' || (settings.backend === 'llm' && !!settings.providerId && !!settings.model)
}

export function isLookupWord(text: string): boolean {
  return /^[a-z]+(?:[-'][a-z]+)*$/i.test(text) || /^\p{Script=Han}{1,8}$/u.test(text)
}

export const CHAT_TRANSLATION_MAX_CHARS = 32_000
export type ChatTranslationRequest = {
  requestId: string
  /** Compare against saved settings in Main; never use this value to choose a service. */
  expectedRoute: string
  target: ChatLanguage
  kind: 'draft' | 'polish' | 'selection' | 'paragraph'
  text: string
  context?: string
}
export type ChatTranslationError = 'config' | 'changed' | 'limit' | 'quota' | 'timeout' | 'cancelled' | 'failed' | 'unchanged'
export type ChatTranslationResult =
  | { ok: true; text: string; partOfSpeech?: string; explanation?: string }
  | { ok: false; code: ChatTranslationError }
export type ChatTranslationApi = {
  translate: (request: ChatTranslationRequest) => Promise<ChatTranslationResult>
  cancel: (request: { requestId: string }) => Promise<void>
}
