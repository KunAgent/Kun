import { useLayoutEffect, useRef, useState, type ReactElement } from 'react'
import { useTranslation } from 'react-i18next'
import { workspaceRootScopeKey } from '../../lib/workspace-path'
import { useChatStore } from '../../store/chat-store'
import { activeChatWorkspaceRoot, pendingComposerContexts } from '../../store/chat-store-thread-actions-support'
import type { ConversationReviewScope } from './ConversationReviewModel'

type Props = {
  scope: ConversationReviewScope
  message: string
  stale: boolean
  onClose: () => void
  onSent: () => void
}

export function ConversationReviewPreview({ scope, message, stale, onClose, onSent }: Props): ReactElement {
  const { t } = useTranslation('common')
  const [preview] = useState(() => ({ message, route: useChatStore.getState().route }))
  const [sending, setSending] = useState(false)
  const [failed, setFailed] = useState(false)
  const submitting = useRef(false)
  const changed = preview.message !== message
  const valid = useRef(false)
  const mounted = useRef(false)
  useLayoutEffect(() => {
    mounted.current = true
    valid.current = !stale && !changed
    return () => { mounted.current = false }
  }, [stale, changed])

  // sendMessage merges pending extension attachments even with composerContexts: [].
  // Never consume these or write to the composer to deliver a review.
  const submissionGuard = (): boolean => {
    const state = useChatStore.getState()
    const root = workspaceRootScopeKey(scope.workspaceRoot)
    // Direct send optimistically opens a new turn before its last guard. Only
    // that specific user message may displace the last-turn diff mid-send.
    const ownTurn = submitting.current && scope.view === 'last-turn' && state.currentTurnUserId &&
      state.blocks.some(b => b.id === state.currentTurnUserId && b.kind === 'user' && b.text === preview.message)
    return mounted.current && (valid.current || !!ownTurn) && !!root &&
      (preview.route === 'chat' || preview.route === 'ade') &&
      state.route === preview.route && state.activeThreadId === scope.threadId &&
      workspaceRootScopeKey(state.workspaceRoot) === root &&
      workspaceRootScopeKey(activeChatWorkspaceRoot(state)) === root &&
      pendingComposerContexts(state).length === 0
  }
  const send = async (): Promise<void> => {
    if (submitting.current || stale || changed) return
    if (!submissionGuard() || useChatStore.getState().busy) { setFailed(true); return }
    submitting.current = true
    setSending(true)
    setFailed(false)
    try {
      const accepted = await useChatStore.getState().sendMessage(preview.message, 'agent', {
        expectedThreadId: scope.threadId, submissionGuard, agentSurface: 'code', orchestration: 'direct',
        waitForRuntimeAdmission: true, attachmentIds: [], attachments: [], fileReferences: [], composerContexts: []
      })
      if (accepted) {
        if (mounted.current) onSent()
        return
      }
    } catch {
      // Keep the preview and comments for a deliberate retry.
    }
    if (mounted.current) {
      submitting.current = false
      setSending(false)
      setFailed(true)
    }
  }

  return (
    <div className="space-y-2">
      <div className="break-all font-medium">{t('conversationReviewTarget', {
        defaultValue: '发送预览 · 原会话 {{thread}}', thread: scope.threadId
      })}</div>
      <pre className="max-h-40 overflow-auto whitespace-pre-wrap break-words rounded bg-ds-card p-2">{preview.message}</pre>
      {!sending && (stale || changed) ? (
        <p role="alert">{t('conversationReviewPreviewChanged', { defaultValue: '补丁有变化，请复审失效批注并重新预览。' })}</p>
      ) : null}
      {failed ? <p role="alert">{t('conversationReviewFailure', {
        defaultValue: '发送未确认。请检查原会话、项目及连接，等当前轮次结束并处理输入框中的待发送附件后再试。批注已保留。'
      })}</p> : null}
      <div className="flex flex-wrap justify-end gap-3">
        <button type="button" disabled={sending} onClick={onClose}>{t('conversationReviewBack', { defaultValue: '返回批注' })}</button>
        <button type="button" className="rounded bg-sky-600 px-2 py-1 text-white disabled:opacity-50"
          disabled={sending || stale || changed} onClick={send}>
          {sending ? t('conversationReviewSending', { defaultValue: '发送中…' })
            : t('conversationReviewSend', { defaultValue: '发送给原会话 Agent' })}
        </button>
      </div>
    </div>
  )
}
