import i18n from 'i18next'
import { openWorkspaceFileWithSystemDefault } from '../../lib/open-workspace-path'
import type { ProjectBoardCard } from '../../project-board/project-board-types'
import { useChatStore } from '../../store/chat-store'
import { useToastStore } from '../../toast/toast-store'
import { activateThreadTurnTarget, prepareThreadTurnTarget } from '../chat/thread-turn-target'
import { openWorkerSession } from '../workers/worker-view-store'

type SourceAction = { labelKey: string; open: () => void }

function mountedDispatch(intentId?: string): HTMLElement | undefined {
  if (!intentId || typeof document === 'undefined') return undefined
  return Array.from(document.querySelectorAll<HTMLElement>('[data-agent-dispatch-card][data-intent-id]'))
    .find(node => node.dataset.intentId === intentId)
}

export function boardSourceAction(card: ProjectBoardCard): SourceAction | null {
  const { source } = card
  const { threadId, dispatchIntentId, planRelativePath, questionWorkerId } = source
  const current = (): boolean => useChatStore.getState().activeThreadId === threadId
  if (!threadId || !current()) return null
  const action = (labelKey: string, visit: () => void): SourceAction => ({
    labelKey, open: () => { if (current()) visit() }
  })
  const unavailable = (): void => {
    if (current()) useToastStore.getState().publish({ id: `board-source:${card.id}`, tone: 'warning',
      title: i18n.t('common:conversationBoardSourceUnavailable') })
  }

  if (questionWorkerId) {
    return action('conversationBoardSourceQuestion', () => openWorkerSession(questionWorkerId))
  }
  if (card.kind === 'thread_todo' && planRelativePath) {
    return action('conversationBoardSourcePlanFile', () => {
      void openWorkspaceFileWithSystemDefault(planRelativePath, card.workspaceRoot)
        .then(result => { if (!result.ok) unavailable() }, unavailable)
    })
  }
  const workerId = source.workerIds?.[0]
  const approval = source.gateReason === 'approval'
  if (workerId && !approval) return action('conversationBoardSourceWorker', () => openWorkerSession(workerId))

  const turnId = source.sourceTurnId ?? (dispatchIntentId ? useChatStore.getState().blocks.find(block =>
    block.kind === 'tool' && block.meta?.dispatchIntentId === dispatchIntentId)?.turnId : undefined)
  if (turnId || mountedDispatch(dispatchIntentId)) {
    return action(approval ? 'conversationBoardSourceApproval' : 'conversationBoardSourceTurn', () => {
      const node = mountedDispatch(dispatchIntentId)
      if (node) { node.scrollIntoView({ block: 'center' }); return }
      if (!turnId) { unavailable(); return }
      // Historical turns may be virtualized or not loaded. Never navigate the chat to load one.
      void prepareThreadTurnTarget(threadId, turnId).then(detail => {
        if (current()) activateThreadTurnTarget(threadId, turnId, detail)
      }, unavailable)
    })
  }
  return workerId ? action('conversationBoardSourceWorker', () => openWorkerSession(workerId)) : null
}
