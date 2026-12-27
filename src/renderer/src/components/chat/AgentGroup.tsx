import { useId, useState, type ReactNode } from 'react'
import { ArrowRight, ChartGantt, ChevronDown, History, UserRound } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import { useAgentGroupMotion } from './use-agent-group-motion'
import { harnessDisplayName } from '../../lib/harness-display-name'
import { AgentIcon } from '../agent-icon'
import { openCollaboration, type TimelineTarget } from '../workers/timeline-focus'
import './agent-group.css'

export function useAgentDisclosure(initiallyOpen: boolean, pinned = false) {
  const [expanded, setExpanded] = useState(initiallyOpen)
  const id = useId()
  const open = pinned || expanded
  const { groupRef: root, capture } = useAgentGroupMotion(open, pinned)
  const toggle = () => {
    if (pinned) return
    capture()
    setExpanded(value => !value)
  }
  return { root, id, open, toggle, pinned }
}

/** Slot numbers refer to positions in this group, not engines: several jobs may all use Codex. */
export function AgentPortrait({ index, running, children }: {
  index: number; running?: boolean; children: ReactNode
}) {
  return <span data-crew-portrait={index} data-active={running || undefined} aria-hidden="true"
    className="relative inline-flex shrink-0 items-center justify-center rounded-[9px] bg-ds-card text-ds-ink">
    {children}
  </span>
}

export function AgentGroupToggle({ disclosure, lead, portraits, count, title, subtitle, status, elapsed, subagents }: {
  disclosure: ReturnType<typeof useAgentDisclosure>
  lead?: string
  portraits: ReactNode
  count: number
  title: string
  subtitle?: string
  status: ReactNode
  elapsed?: ReactNode
  subagents?: boolean
}) {
  const { t } = useTranslation('common')
  const { id, open, pinned, toggle } = disclosure
  const manager = lead ? t('dispatchIntent.group.lead', { name: harnessDisplayName(lead) }) : undefined
  return <button type="button" aria-controls={id} aria-expanded={open} disabled={pinned} onClick={toggle}
    data-testid={subagents ? 'subagent-group-toggle' : undefined}
    className="ds-crew-toggle flex min-w-0 flex-1 items-center gap-2.5 rounded-xl px-2 py-2 text-left enabled:hover:bg-ds-hover/45 focus-visible:outline-accent disabled:cursor-default">
    <span className={`flex shrink-0 items-center ${subagents ? 'ds-subagent-avatars' : ''}`} aria-hidden="true">
      {lead ? <span className="ds-crew-lead inline-flex size-8 items-center justify-center rounded-[10px] bg-ds-card-muted text-ds-ink" title={manager}>
        <AgentIcon harnessId={lead} size={20} />
      </span> : null}
      <span data-crew-stack hidden={open && !pinned}>
        {portraits}
        {count > 3 ? <span className="ds-crew-more bg-ds-card-muted text-[11px] font-semibold text-ds-muted">+{count - 3}</span> : null}
      </span>
    </span>
    <span className="ds-crew-caption min-w-0 flex-1">
      <span className="block truncate text-[13.5px] font-semibold text-ds-ink" title={title}>{title}</span>
      <span className="block truncate text-[11.5px] text-ds-muted">{[manager, subtitle].filter(Boolean).join(' · ')}</span>
    </span>
    <span className="ds-crew-status flex min-w-0 flex-wrap items-center justify-end gap-x-2.5 gap-y-0.5 text-xs text-ds-muted">
      {status}{elapsed}
    </span>
    {!pinned ? <ChevronDown size={15} aria-hidden className={`shrink-0 text-ds-muted transition-transform motion-reduce:transition-none ${open ? 'rotate-180' : ''}`} /> : null}
  </button>
}

export function AgentTimelineButton({ target }: { target: TimelineTarget }) {
  const { t } = useTranslation('common')
  return <button type="button" data-open-execution-timeline onClick={() => openCollaboration(target)}
    aria-label={t('dispatchIntent.timeline.open')}
    className="inline-flex h-7 shrink-0 items-center gap-1.5 rounded-md px-2 text-xs font-medium text-accent hover:bg-accent-soft focus-visible:outline-accent">
    <ChartGantt size={14} aria-hidden />{t('dispatchIntent.timeline.short')}
  </button>
}

/** Keep live and exceptional tasks in their original slots, not sorted by status. */
export function useBranchFilter(total: number, done: number) {
  const { t } = useTranslation('common')
  const [showAll, setShowAll] = useState(false)
  const compact = total > 4 && done > 0
  return {
    hideDone: compact && !showAll,
    control: compact ? <button type="button" aria-expanded={showAll} onClick={() => setShowAll(value => !value)}
      className="ds-crew-completed inline-flex items-center gap-1 rounded-md px-2 py-1 text-xs text-ds-muted hover:bg-ds-hover focus-visible:outline-accent">
      <ChevronDown size={13} aria-hidden className={showAll ? 'rotate-180' : ''} />
      {t(showAll ? 'dispatchIntent.group.hideDone' : 'dispatchIntent.group.showDone', { count: done })}
    </button> : null
  }
}

export type TeamUpdate = {
  key: string
  kind: 'assigned' | 'progress' | 'result' | 'issue' | 'question' | 'reply'
  member: { name: string; icon: ReactNode; task?: string }
  fromUser?: boolean
  message: string
  time?: number
}

/** Only actual assignments, questions, answers and reports have a recipient.
 * Tool activity and errors are status updates, not quotes from an Agent. */
function UpdateLine({ item, lead, full }: { item: TeamUpdate; lead?: string; full: boolean }) {
  const { t } = useTranslation('common')
  const { kind, member, fromUser } = item
  const outgoing = kind === 'assigned' || kind === 'reply'
  const directed = outgoing || kind === 'question' || kind === 'result'
  const person = <span className="inline-flex min-w-0 items-center gap-1.5 font-medium text-ds-ink">
    {member.icon}<span className="truncate" title={member.name}>{member.name}</span>
  </span>
  const manager = <span className="inline-flex shrink-0 items-center gap-1.5">
    {fromUser ? <UserRound size={13} aria-hidden /> : lead ? <AgentIcon harnessId={lead} size={14} /> : null}
    {t(fromUser ? 'dispatchIntent.group.user' : 'dispatchIntent.group.manager')}
  </span>
  const date = item.time && Number.isFinite(item.time) ? new Date(item.time) : undefined
  return <div data-crew-update={kind} className="min-w-0">
    <div className="flex min-w-0 flex-wrap items-center gap-x-1.5 gap-y-1 text-[11.5px] text-ds-muted">
      {outgoing ? manager : person}
      {directed ? <><ArrowRight size={12} aria-hidden />{outgoing ? person : manager}</> : null}
      <span className={kind === 'issue' ? 'text-ds-status-danger' : kind === 'question' ? 'text-ds-status-warning' : ''}>
        · {t(`dispatchIntent.group.${kind}`)}
      </span>
      {full && date ? <time dateTime={date.toISOString()} className="tabular-nums" title={date.toLocaleString()}>
        {date.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' })}
      </time> : null}
    </div>
    <div title={full ? undefined : item.message.slice(0, 300)} className={`mt-1 text-[12.5px] leading-5 text-ds-ink [overflow-wrap:anywhere] ${full ? 'whitespace-pre-wrap' : 'line-clamp-2'}`}>
      {member.task && kind !== 'assigned' && member.task !== member.name ? <span className="text-ds-muted">{member.task} · </span> : null}
      {full || item.message.length <= 180 ? item.message : `${item.message.slice(0, 180)}…`}
    </div>
  </div>
}

export function AgentGroupActivity({ updates, lead }: { updates: TeamUpdate[]; lead?: string }) {
  const { t } = useTranslation('common')
  const [full, setFull] = useState(false)
  const id = useId()
  if (!updates.length) return null
  const ordered = [...updates].reverse().sort((a, b) => (b.time || 0) - (a.time || 0))
  return <div className="ds-crew-log" data-crew-activity data-expanded={full}>
    <button type="button" aria-expanded={full} aria-controls={id} onClick={() => setFull(v => !v)}
      className="inline-flex items-center gap-1 rounded-md px-1.5 py-1 text-[11.5px] text-ds-muted hover:bg-ds-hover hover:text-ds-ink focus-visible:outline-accent">
      <History size={12} aria-hidden />{t(full ? 'dispatchIntent.group.latest' : 'dispatchIntent.group.history')}
    </button>
    <div id={id} className="min-w-0 divide-y divide-ds-border-muted" aria-live={full ? 'off' : 'polite'}>
      {full ? ordered.map(item => <UpdateLine key={item.key} item={item} lead={lead} full />)
        : <UpdateLine key={ordered[0].key} item={ordered[0]} lead={lead} full={false} />}
    </div>
  </div>
}
