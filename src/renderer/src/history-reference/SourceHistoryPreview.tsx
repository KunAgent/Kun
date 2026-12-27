import { SourceHistoryRecordViewer } from './SourceHistoryRecordViewer'
import { SourceHistoryAttachments } from './SourceHistoryAttachments'
import { useLayoutEffect, useMemo, useRef, type ReactElement } from 'react'
import { useTranslation } from 'react-i18next'
import { ConversationTurn } from '../components/chat/message-timeline-conversation-turn'
import { groupTurns, turnContentId } from '../components/chat/message-timeline-turns'
import { TimelineVirtualList } from '../components/chat/TimelineVirtualList'
import { mergeChatBlocks } from '../agent/kun-mapper'
import { historyBlocks, type HistoryPage } from './history-reference-api'

export function SourceHistoryPreview({ page, workspace, loading, onMore, onLater, inline }: {
  page: HistoryPage; workspace: string; loading: boolean; onMore: () => void; onLater?: () => void; inline?: boolean
}): ReactElement {
  const { t } = useTranslation('common')
  const viewportRef = useRef<HTMLDivElement>(null)
  const turns = useMemo(() => groupTurns(mergeChatBlocks(page.turns.flatMap(historyBlocks))), [page.turns])
  const edge = useRef<'top' | 'bottom'>(inline ? 'bottom' : 'top')
  useLayoutEffect(() => {
    const viewport = viewportRef.current
    if (viewport) viewport.scrollTop = edge.current === 'bottom' ? viewport.scrollHeight : 0
  }, [page.turns])
  return <div ref={viewportRef} className={`min-h-0 flex-1 overflow-auto p-4 ${inline ? '' : 'rounded-lg border border-ds-border-muted'}`}>
    <div className={inline ? 'mx-auto w-full max-w-3xl' : undefined}>
      {page.hasMore ? <button type="button" onClick={() => { edge.current = 'top'; onMore() }} disabled={loading}
        className="ds-chip mx-auto mb-4 block rounded-lg px-3 py-2 text-sm">{t('codexHistoryMore')}</button> : null}
      <TimelineVirtualList items={turns} viewportRef={viewportRef} threshold={10} itemKey={turnContentId} estimateSize={() => 280}>
        {turn => <div className="pb-6">
          <ConversationTurn turn={turn} isProcessing={false} live="" liveReasoning=""
            filePreviewWorkspaceRoot={workspace} viewportRef={viewportRef}
            allowMainThreadActions={false} allowRecoveryContinue={false} compactCards />
          <SourceHistoryRecordViewer blocks={turn.user ? [turn.user, ...turn.blocks] : turn.blocks} />
          <SourceHistoryAttachments blocks={turn.user ? [turn.user, ...turn.blocks] : turn.blocks} />
        </div>}
      </TimelineVirtualList>
      {onLater ? <button type="button" onClick={() => { edge.current = 'bottom'; onLater() }} disabled={loading}
        className="ds-chip mx-auto block rounded-lg px-3 py-2 text-sm">{t('projectHistoryLater')}</button> : null}
    </div>
  </div>
}
