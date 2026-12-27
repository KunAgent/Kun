import type { ReactNode } from 'react'
import type { KunRuntimeSettingsV1 } from '@shared/app-settings'
import type { ChatTranslationRequest, ChatTranslationSettings } from '@shared/chat-translation'
import { useChatStore } from '../../../store/chat-store'
import { ChatTranslationHost } from './chat-translation'
import { MessageTimeline } from '../MessageTimeline'
import '../../../styles/markdown-code.css'

// Only loaded by the offline scaled-controls runner. No runtime or external network calls.
const thread = 'translation-test'
const calls: ChatTranslationRequest[] = []
const blocks = [{ kind: 'assistant' as const, id: 'answer', turnId: 't1', text:
  'A fixed delay makes all 100 clients retry at once.\n\n```ts\nconst delay = 1000;\n```\n\nRetry with jitter. Keep the delay short.' }]
useChatStore.setState({ activeThreadId: thread, blocks, runtimeConnection: 'ready' })
Object.assign(window, { translationCalls: calls })
Object.assign(window.kunGui, {
  chatTranslation: {
    async translate(request: ChatTranslationRequest) {
      calls.push(request)
      if (request.kind === 'draft') {
        await new Promise<void>((resolve) => { Object.assign(window, { finishDraftTranslation: resolve }) })
        return { ok: true, text: 'Explain retries.' }
      }
      if (request.text === 'jitter') return { ok: true, text: '抖动', partOfSpeech: 'n.', explanation: '重试前增加一段随机等待。' }
      return { ok: true, text: '使用随机抖动来错开重试时间。' }
    },
    async cancel() {}
  },
  runtimeRequest: async () => ({ ok: true, status: 200, body: JSON.stringify({ schemaVersion: 1, revision: 1,
    providers: [{ id: 'fixture', name: 'Offline', kind: 'http', configured: true, models: ['test-chat'] }] }) })
})

export function TranslationFixture({ children, runtime }: { children: ReactNode; runtime: KunRuntimeSettingsV1 }) {
  Object.assign(window.kunGui, {
    saveSettingsSilent: async (patch: { agents: { kun: { chatTranslation: Partial<ChatTranslationSettings> } } }) => {
      runtime.chatTranslation = { ...runtime.chatTranslation, ...patch.agents.kun.chatTranslation }
      return { agents: { kun: runtime } }
    }
  })
  return <ChatTranslationHost>
    <div className="ds-chat-stage flex h-screen flex-col bg-ds-main text-ds-ink">
      <MessageTimeline blocks={blocks} activeThreadId={thread} live="" liveReasoning="" runtimeConnection="ready"
        onRetryConnection={() => {}} onOpenSettings={() => {}} messageSelectionToolbar />
      {children}
    </div>
  </ChatTranslationHost>
}
