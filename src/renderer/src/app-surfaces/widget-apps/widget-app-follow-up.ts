import type { WidgetAppFollowUp } from '@shared/widget-apps'
import { useChatStore } from '../../store/chat-store'
import { buildAppSurfaceContext, threadWorkspaceRoot } from '../app-surface-composer-context'
import i18n from '../../i18n'

export async function sendWidgetAppFollowUp(request: WidgetAppFollowUp): Promise<boolean> {
  const { threadId, prompt, title, modelContent } = request
  const store = useChatStore.getState()
  store.setRoute('chat')
  await store.selectThread(threadId)
  if (useChatStore.getState().activeThreadId !== threadId) return false
  const attachment = modelContent == null ? null : await buildAppSurfaceContext({
    threadId, workspaceRoot: threadWorkspaceRoot(threadId),
    key: 'widget-app:' + request.requestId, kind: 'gen-ui-state', label: title, data: modelContent,
    title: i18n.t('common:appSurfaceWidgetStateChip', { title }), summary: i18n.t('common:appSurfaceWidgetStateSummary')
  })
  const latest = useChatStore.getState()
  if (latest.activeThreadId !== threadId || latest.route !== 'chat' || (modelContent != null && !attachment)) return false
  return latest.sendMessage(prompt, 'agent', {
    expectedThreadId: threadId, isolatedComposerContexts: true, composerContexts: attachment ? [attachment] : []
  })
}
