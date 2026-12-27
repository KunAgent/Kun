import { Lightbulb } from 'lucide-react'
import type { ReactElement } from 'react'
import { useTranslation } from 'react-i18next'
import type { ChatBlock } from '../agent/types'
import { AssistantMarkdown } from '../components/chat/AssistantMarkdown'
import { splitAssistantMarkdown } from '../components/chat/assistant-markdown-blocks'
import { blockHasPendingRuntimeWork, isAppendedUserBlock, turnTaskSurface, type Turn } from '../components/chat/message-timeline-turns'
import { useChatStore } from '../store/chat-store'
import { useLearningSession } from './learning-preference'

// Presentation only: the agent chose the explanation. Keep the full Markdown on
// the block for copying, speech, replay and export. Never inspect tool output.
export function codeAnswerWithInsight(
  threadId: string, turn: Turn, answer: Extract<ChatBlock, { kind: 'assistant' }>
): ReactElement | undefined {
  if (answer.renderMode || answer.sourceHistoryOrder || !answer.text.includes('💡') || !turn.user ||
      turnTaskSurface(turn) !== 'code' || turn.blocks.some(blockHasPendingRuntimeWork)) return
  for (const { meta } of [turn.user, ...turn.blocks.filter(isAppendedUserBlock)]) {
    if (meta?.messageSource || meta?.mode === 'plan' || meta?.guiDesignCanvas || meta?.guiExcalidrawCanvas ||
        meta?.guiDesignMode || meta?.designProfile || (meta?.agentSurface && meta.agentSurface !== 'code')) return
  }

  const text = answer.text.trimEnd()
  const lastLine = text.lastIndexOf('\n') + 1
  const line = text.slice(lastLine)
  const match = /^ {0,3}💡\uFE0F?[ \t]*(\S.*)$/u.exec(line)
  if (!match || !lastLine) return
  // A single newline also works. Test a paragraph break with the renderer's
  // splitter: if it stays inside a code/math fence, keep the original intact.
  const body = text.slice(0, lastLine).trimEnd()
  if (!body || splitAssistantMarkdown(`${body}\n\n${line}`).tail.start < body.length) return
  return <CodeAnswer threadId={threadId} explicitCode={turn.user.meta?.agentSurface === 'code'}
    text={answer.text} bodyEnd={body.length} insight={match[1]} />
}

function CodeAnswer({ threadId, explicitCode, text, bodyEnd, insight }: {
  threadId: string; explicitCode: boolean; text: string; bodyEnd: number; insight: string
}): ReactElement {
  const { t } = useTranslation('settings')
  const session = useLearningSession()
  const inCode = useChatStore(state => {
    if (state.route !== 'chat' || state.activeThreadId !== threadId) return false
    const thread = state.threads.find(item => item.id === threadId)
    return thread?.workspaceMode !== 'ade' && !thread?.roomContext &&
      (explicitCode || (thread?.agentSurface ?? 'code') === 'code')
  })
  if (!session || !inCode) return <AssistantMarkdown text={text} streaming={false} />
  return <>
    <AssistantMarkdown text={text.slice(0, bodyEnd)} streaming={false} />
    <aside role="note" data-code-learning-note aria-label={t('kunTermLearning')}
      className="mt-3 flex max-w-prose items-start gap-2.5 rounded-r-lg border-l-2 border-accent/50 bg-accent/5 px-3 py-2.5 text-[13px] leading-relaxed [overflow-wrap:anywhere]">
      <Lightbulb aria-hidden className="mt-0.5 size-4 shrink-0 text-accent" />
      <div className="min-w-0">
        <div aria-hidden className="mb-0.5 text-xs font-medium text-ds-muted">{t('kunTermLearning')}</div>
        <AssistantMarkdown className="[&_p]:!my-0" text={insight} streaming={false} />
      </div>
    </aside>
  </>
}
