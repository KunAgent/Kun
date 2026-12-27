// Offline entry for smoke-composer-scaled-controls --actions-only. Use the real
// bubbles, stores, menus and dock, but never the user's preload or clipboard.
import { useState } from 'react'
import { createRoot } from 'react-dom/client'
import { APP_LOCALES, type AppLocale } from '@shared/app-locales'
import { defaultKunRuntimeSettings } from '@shared/app-settings-kun-defaults'
import type { AppSettingsV1 } from '@shared/app-settings'
import { chatTranslationSettings } from '@shared/chat-translation'
import i18n from '../../i18n'
import { applyDocumentLocale, applyTheme, applyUiFontScale } from '../../lib/apply-theme'
import { emitRendererSettingsChanged } from '../../lib/keyboard-shortcut-settings'
import { useChatStore } from '../../store/chat-store'
import { useMobileMessageActionsStore } from '../../stores/mobile-message-actions'
import { useSpeakStore } from '../../stores/speak-store'
import { useSpeakTrackStore } from '../../stores/speak-track-store'
import { useToastStore } from '../../toast/toast-store'
import { ToastDock } from '../../toast/ToastDock'
import { SpeakDownloadToast } from '../SpeakDownloadToast'
import { MessageBubble } from './message-timeline-bubbles'
import { speakTrackKeyFor } from './speak-controller'
import { loadSpeakSettings } from './speak-assets'
import { TimelineSurfaceProvider } from './timeline-surface'
import { ChatTranslationHost } from './translation/chat-translation'
import { ReadingSession } from './translation/ReadingSession'
import '../../index.css'
import '../../styles/base-shell.css'
import '../../styles/markdown-code.css'
import '../../styles/neutral-polish.css'
import './translation/translation.css'
import '../../mobile/chat/mobile-timeline-overrides.css'

const answer = { kind: 'assistant' as const, id: 'answer', turnId: 'turn', createdAt: '2026-06-07T10:35:00Z',
  text: 'The changes are ready for review. All 14 checks passed.' }
const next = { kind: 'user' as const, id: 'next', text: 'Show me the changes.' }
const runtime = defaultKunRuntimeSettings()
runtime.speak = { ...runtime.speak, enabled: true, voice: 'amy', speed: 1, autoDownload: true, keepTracks: true }
runtime.chatTranslation = chatTranslationSettings({ backend: 'mymemory' })
const settings = { locale: 'en', agents: { kun: runtime } } as AppSettingsV1
const calls = { rollback: 0, fork: 0, copies: 0, exports: 0, saves: 0, cancels: 0, syntheses: 0, translations: 0 }
const pending = new Map<string, (value: unknown) => void>()
const wait = (name: string) => new Promise(resolve => pending.set(name, resolve))
function finish(name: string, value: unknown) {
  const resolve = pending.get(name)
  if (!resolve) throw new Error(`No pending ${name}`)
  pending.delete(name)
  resolve(value)
}
Object.assign(window, { kunGui: {
  getSettings: async () => settings,
  listLocalSanottsTrackKeys: async () => [],
  getLocalSanottsReadiness: () => wait('readiness'),
  downloadLocalSanottsVoice: () => wait('download'),
  synthesizeLocalSanottsSpeech: () => { calls.syntheses++; return wait('speech') },
  cancelLocalSanottsSpeech: async () => { calls.cancels++ },
  exportWriteDocument: () => { calls.exports++; return wait('export') },
  exportLocalSanottsTrack: (input: { key: string }) => {
    calls.saves++
    if (input.key !== key) throw new Error('Recording does not match this answer')
    return wait('save')
  },
  chatTranslation: {
    translate: () => { calls.translations++; return wait('translation') },
    cancel: async () => { pending.delete('translation') }
  }
} })
Object.defineProperty(navigator, 'clipboard', { value: { writeText: async () => {
  calls.copies++
  if (!await wait('copy')) throw new Error('Clipboard unavailable')
} } })
useChatStore.setState({ route: 'chat', activeThreadId: 'thread', blocks: [answer, next] })
const voice = await loadSpeakSettings()
if (!voice) throw new Error('Missing offline voice')
const key = speakTrackKeyFor(answer.text, voice)
const speech = useSpeakStore.getState()
const tracks = useSpeakTrackStore.getState()
const dock = useToastStore.getState()
const fixture = {
  locales: APP_LOCALES, calls, finish, pending, speech, tracks, dock, key,
  label: (name: string) => i18n.t(name, { ns: 'common' }),
  mobileTarget: () => useMobileMessageActionsStore.getState().payload?.block.id,
  async configure(locale: AppLocale, theme: 'light' | 'dark', scale: number) {
    applyTheme(theme)
    applyDocumentLocale(locale)
    applyUiFontScale(scale)
    await i18n.changeLanguage(locale)
  },
  speak(enabled: boolean, speed = 1) {
    runtime.speak = { ...runtime.speak, enabled, speed }
    emitRendererSettingsChanged(settings)
  }
}
function Fixture() {
  const [busy, setBusy] = useState('')
  const [variant, setVariant] = useState('full')
  Object.assign(fixture, { setBusy, setVariant })
  const mobile = variant === 'mobile'
  return <TimelineSurfaceProvider value={mobile ? 'mobile' : 'desktop'}>
    <ChatTranslationHost>
      <ReadingSession threadId={variant === 'full' ? 'thread' : null} liveTurnId={null}>
        <main className={`ds-chat-stage mx-auto flex flex-col gap-6 pt-12 ${mobile ? 'kun-mobile-app' : ''}`}>
          <MessageBubble block={answer}
            rollbackAction={variant === 'minimal' ? undefined : { busy: busy === 'rollback', onRollback: () => { calls.rollback++; setBusy('rollback') } }}
            forkAction={variant === 'minimal' ? undefined : { busy: busy === 'fork', onFork: () => { calls.fork++; setBusy('fork') } }} />
          <MessageBubble block={next} />
        </main>
      </ReadingSession>
    </ChatTranslationHost>
    <SpeakDownloadToast />
    <ToastDock />
  </TimelineSurfaceProvider>
}
Object.assign(window, { actionsFixture: fixture })
createRoot(document.getElementById('root')!).render(<Fixture />)
