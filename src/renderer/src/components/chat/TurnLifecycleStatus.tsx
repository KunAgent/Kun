import { useTranslation } from 'react-i18next'
import { useChatStore } from '../../store/chat-store'
import { turnPhase, type TurnPhase } from '../../store/turn-lifecycle'

const labels: Record<TurnPhase, [string, string]> = {
  starting: ['启动中', 'Starting'], running: ['执行中', 'Running'],
  approval: ['等待审批', 'Awaiting approval'], question: ['等待回答', 'Awaiting your answer'],
  stopping: ['停止中，等待确认', 'Stopping · awaiting confirmation'], ended: ['已结束', 'Ended'],
  unknown: ['连接或运行状态未知', 'Run status unknown'],
  unconfirmed: ['停止未确认，任务可能仍在运行', 'Stop not confirmed · task may still be running']
}

export function TurnLifecycleStatus({ threadId, side, external, onInterrupt, showStop }: {
  threadId: string | null
  side: boolean
  external: boolean
  onInterrupt: () => void
  showStop: boolean
}) {
  const { i18n } = useTranslation('common')
  const phase = useChatStore((s) => turnPhase(s, threadId, side))
  const canCheck = useChatStore((s) => Boolean(threadId && (side
    ? s.sideConversations?.[threadId]?.turnId : s.currentTurnId)))
  const uncertain = phase === 'unknown' || phase === 'unconfirmed'
  if (!phase || (!external && !uncertain && phase !== 'stopping')) return null
  const zh = i18n.language?.startsWith('zh')
  return <div className="flex flex-wrap items-center gap-2 px-3 py-1 text-xs text-ds-muted" data-turn-phase={phase}>
    <span role="status">{labels[phase][zh ? 0 : 1]}</span>
    {uncertain && canCheck && <button type="button" className="underline" onClick={() => {
      const state = useChatStore.getState()
      if (side && threadId) void state.checkSideTurn?.(threadId)
      else if (state.activeThreadId === threadId && state.currentTurnId) {
        void state.recoverActiveTurn({ reason: 'manual_retry', forceTimeline: true })
      }
    }}>{zh ? '核对状态' : 'Check status'}</button>}
    {(showStop || uncertain || phase === 'starting') && phase !== 'stopping' && phase !== 'ended' &&
      <button type="button" className="underline" onClick={onInterrupt}>
        {phase === 'unconfirmed' ? (zh ? '重试停止' : 'Retry stop') : (zh ? '停止' : 'Stop')}
      </button>}
  </div>
}
