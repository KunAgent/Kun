import type { ReactElement } from 'react'
import { ArrowLeft } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import type { ChatBlock, NormalizedThread } from '../../agent/types'
import { SubagentRoleTile } from '../subagents/SubagentRoleTile'
import { sessionProgress } from './subagent-session-progress'

export function DelegatedSessionHeader({ thread, blocks, busy, parentTitle, onBack }: {
  thread: NormalizedThread
  blocks: ChatBlock[]
  busy: boolean
  parentTitle: string
  onBack: () => void
}): ReactElement {
  const { t } = useTranslation('common')
  const { tools, failed, pending, latest, conclusion } = sessionProgress(blocks, thread, busy)
  const title = thread.title.trim() || thread.agentId || t('subagentSessionBannerTitle')
  const status = pending ? 'awaiting-permission' : busy ? 'running'
    : thread.latestTurnStatus === 'completed' ? 'done'
      : thread.latestTurnStatus === 'failed' ? 'failed' : undefined
  const details = [thread.agentId !== title && thread.agentId, thread.model,
    tools > 0 && t('subagentToolCount', { count: tools }),
    failed > 0 && t('toolSummaryFailed', { count: failed })].filter(Boolean).join(' · ')
  return (
    <header className="ds-no-drag shrink-0 border-b border-ds-border-muted px-3 py-2 sm:px-6">
      <div className="ds-chat-content-max-width mx-auto min-w-0">
        <div className="flex items-center gap-2 text-[12.5px]">
          <button type="button" data-testid="subagent-return-bar" data-variant="subagent" onClick={onBack}
            className="flex shrink-0 items-center gap-1.5 rounded-lg border border-ds-border bg-ds-card px-2.5 py-1.5 font-semibold text-ds-ink shadow-sm transition hover:bg-ds-hover">
            <ArrowLeft size={15} aria-hidden="true" />{t('subagentSessionBannerBack')}
          </button>
          <span className="truncate text-ds-muted" title={parentTitle}>{parentTitle}</span>
        </div>
        <div className="mt-2 flex items-center gap-2.5">
          <SubagentRoleTile profileId={thread.agentId} size="md" status={status} />
          <div className="min-w-0 flex-1">
            <h2 className="truncate text-[15px] font-semibold text-ds-ink" title={title}>{title}</h2>
            <div className="flex min-w-0 gap-2 text-[11.5px] text-ds-muted">
              {(pending || busy) && <span className="shrink-0 text-accent">{pending ? t('subagentStatusAwaiting') : t('subagentStatusRunning')}</span>}
              <span className="truncate" title={details}>{details}</span>
            </div>
          </div>
        </div>
        {latest && (
          <p className="mt-1.5 truncate text-[12.5px] text-ds-muted">
            <span className="mr-2 font-medium text-ds-ink">{conclusion ? t('subagentConclusion') : t('subagentProcess')}</span>
            {latest}
          </p>
        )}
      </div>
    </header>
  )
}
