import type { ToolBlock } from '../agent/types'
import { composerFileContextUserText } from '../lib/composer-file-references'
import { changeSignals, useLearningObserver } from './use-learning-observer'
import type { ReactElement } from 'react'
import { blockHasPendingRuntimeWork, isAppendedUserBlock, turnContentId, turnTaskSurface, type Turn } from '../components/chat/message-timeline-turns'
import { readBrowserStorageItem } from '../lib/browser-storage'
import { useChatStore } from '../store/chat-store'
import { useLearningSession } from './learning-preference'
import { pickLearningTip, type LearningTip } from './learning-tips'
import { normalizePhrase, useTermBook } from './term-book'

type Props = { threadId: string; turn: Turn; answer: string; root: string; delivered: boolean; changes?: ToolBlock[] }

/** Only inspect visible text from the finished request, not tool results or reasoning. */
export function TurnTermNote({ threadId, turn, answer, root, delivered, changes = [] }: Props): ReactElement | null {
  const session = useLearningSession()
  const active = useChatStore(state => {
    if (state.activeThreadId !== threadId || state.busy || state.busyUnconfirmed) return false
    if (state.route === 'ade') return true
    if (state.route !== 'chat') return false
    // In Code the agent decides what to explain in the answer. Don't independently
    // match its words to a second explanation or start another model request.
    if (turnTaskSurface(turn) === 'design') return true
    const surface = turn.user?.meta?.agentSurface ?? state.threads.find(item => item.id === threadId)?.agentSurface
    return surface === 'design' || surface === 'write'
  })
  if (!session || !active || !root || !turn.user || !answer || turn.blocks.some(blockHasPendingRuntimeWork)) return null
  const parts = [turn.user, ...turn.blocks.filter(isAppendedUserBlock)]
  if (parts.some(block => block.meta?.messageSource || block.meta?.mode === 'plan')) return null
  const request = parts.map(block => block.meta?.displayText || composerFileContextUserText(block.text)).join('\n').trim()
  const visible = answer.replace(/<think>[\s\S]*?(?:<\/think>|$)/gi, '').trim()
  const identity = JSON.stringify([threadId, turn.turnId || turn.user.id])
  if (dismissed().includes(identity)) return null
  const tip = pickLearningTip(request, visible, delivered)
  if (tip) return <TermNote root={root} tip={tip} />
  if (session === 'initial') return null
  return <ObservedNote key={JSON.stringify([identity, session, root])} threadId={threadId}
    root={root} session={session} turnId={turnContentId(turn)} request={request} answer={visible}
    signals={changeSignals(changes).join('|')} delivered={delivered} />
}

function ObservedNote({ threadId, turnId, root, session, request, answer, signals, delivered }: {
  threadId: string; turnId: string; root: string; session: string
  request: string; answer: string; signals: string; delivered: boolean
}): ReactElement | null {
  const tip = useLearningObserver(threadId, turnId, root, session, request, answer, signals, delivered)
  return tip ? <TermNote root={root} tip={tip} /> : null
}

const dismissedKey = 'kun.termLearning.dismissed.v1'
function dismissed(): string[] {
  try {
    const data = JSON.parse(readBrowserStorageItem(dismissedKey) ?? '[]')
    return Array.isArray(data) ? data.filter(id => typeof id === 'string') : []
  } catch { return [] }
}

function TermNote({ root, tip }: { root: string; tip: LearningTip }): ReactElement | null {
  const book = useTermBook(root)
  if (book.some(entry => normalizePhrase(entry.term) === normalizePhrase(tip.term))) return null
  return (
    <p data-term-note className="max-w-prose text-[13px] leading-relaxed text-ds-muted [overflow-wrap:anywhere]">
      {tip.observer && !tip.explanation.includes(tip.term) && <strong className="font-medium">{tip.term} · </strong>}
      {tip.explanation}
    </p>
  )
}
