import { useEffect, useMemo, useState, type ReactElement } from 'react'
import { useTranslation } from 'react-i18next'
import { ArrowUpRight, ChevronDown, Info } from 'lucide-react'
import { BUILTIN_AGENT_CATALOG_BY_ID } from '../../../../../kun/src/delegation/builtin-agent-catalog'
import { EXTERNAL_SUBAGENT_SOURCE_LABELS, type ExternalSubagentSource } from '../../agent/external-subagent'
import { getProvider } from '../../agent/registry'
import { useChatStore } from '../../store/chat-store'
import { summarizeExplorePeekBlocks, type ExplorePeekStep } from '../chat/explore-peek-summary'
import { isTerminal, subagentStatusText } from '../chat/subagent-call-card-support'
import { SubagentStopControl } from '../chat/SubagentStopControl'
import { AgentIcon } from '../agent-icon'
import { conversationRows, executionMs, type ConversationRow } from './conversation-subagent-rows'
import { formatSubagentElapsed } from './SubagentLiveness'
import { SubagentRoleTile } from './SubagentRoleTile'
import { SubagentStatusIcon } from './SubagentStatusIcon'

export function useConversationRows(): ConversationRow[] {
  const blocks = useChatStore((s) => s.blocks)
  return useMemo(() => conversationRows(blocks), [blocks])
}

export function ConversationSubagentList(): ReactElement | null {
  const rows = useConversationRows()
  return rows.length ? <ConversationRuns rows={rows} /> : null
}

function Avatar({ row, size }: { row: ConversationRow; size: number }): ReactElement {
  return (
    <span aria-hidden="true" className="shrink-0">
      <SubagentRoleTile profileId={row.profile || 'custom'} size={size} ultra={row.ultra} neutral={Boolean(row.source)}>
        {row.source ? <AgentIcon harnessId={row.source} size={size * 0.6} /> : undefined}
      </SubagentRoleTile>
    </span>
  )
}

function RunSteps({ childId, status }: Pick<ConversationRow, 'childId' | 'status'>): ReactElement | null {
  const { t } = useTranslation('common')
  const [steps, setSteps] = useState<ExplorePeekStep[]>([])
  const [failed, setFailed] = useState(false)
  useEffect(() => {
    if (!childId || status === 'queued') return
    const controller = new AbortController()
    const { signal } = controller
    const load = async (): Promise<void> => {
      try {
        const detail = await getProvider().getThreadDetail(childId, { signal, priority: 'background' })
        if (!signal.aborted) setSteps(summarizeExplorePeekBlocks([...detail.blocks]).steps.slice(-4))
      } catch {
        if (!signal.aborted) setFailed(true)
      }
    }
    setFailed(false)
    void load()
    return () => controller.abort()
  }, [childId, status])
  if (status === 'queued') return null
  if (failed) return <p role="status" className="text-ds-muted">{t('conversationRunsStepsError')}</p>
  if (!steps.length) return null
  return (
    <ol className="mb-2 space-y-1 border-l border-ds-border pl-3 text-ds-muted">
      {steps.map((step) => (
        <li key={step.id} className="flex items-center gap-1.5">
          {step.status ? <SubagentStatusIcon size={12} status={step.status === 'success' ? 'done' : step.status === 'error' ? 'failed' : 'running'} /> : null}
          <span title={step.label} className="truncate">{step.label}</span>
        </li>
      ))}
    </ol>
  )
}

function Run({ row, now, expanded, toggle }: {
  row: ConversationRow
  now: number
  expanded: boolean
  toggle: () => void
}): ReactElement {
  const { t } = useTranslation('common')
  const selectThread = useChatStore((s) => s.selectThread)
  const [failed, setFailed] = useState(false)
  const open = async (): Promise<void> => {
    if (!row.childId) return
    setFailed(false)
    try { await selectThread(row.childId) } catch { setFailed(true) }
  }
  const builtin = row.profile && BUILTIN_AGENT_CATALOG_BY_ID[row.profile]
  const role = !row.source && builtin ? t(`subagentsPanel.role.${row.profile}.name`, builtin.name) : row.identity || row.profile
  const title = row.ultra ? `Ultra · ${t(row.ultra)}` : row.title || role || t('subagentDefaultName')
  const meta = [role, row.model, row.background && t('subagentDetachedBadge'), row.readOnly && t('agentsView.toolReadOnly', 'Read-only')].filter(Boolean).join(' · ')
  const status = subagentStatusText(row.status, t)
  const elapsed = executionMs(row, now)
  const waiting = row.status === 'queued' && row.start !== undefined && row.start <= now ? now - row.start : undefined
  const attention = row.status === 'awaiting-permission'
  const direct = Boolean(row.source) || attention
  const line = isTerminal(row.status) ? row.summary : row.status === 'running' ? row.activity : undefined
  return (
    <div className={`min-w-0 rounded-[13px] ${expanded ? 'bg-ds-card-muted' : 'hover:bg-ds-hover/60'}`}>
      <button
        type="button" disabled={!row.childId} aria-expanded={direct || !row.childId ? undefined : expanded}
        onClick={direct ? open : toggle} data-testid="conversation-subagent-row"
        className="flex w-full items-start gap-2.5 rounded-[13px] px-2.5 py-2.5 text-left focus-visible:ring-2 focus-visible:ring-accent/50 disabled:cursor-default"
      >
        <Avatar row={row} size={32} />
        <span className="flex min-w-0 flex-1 flex-col gap-0.5">
          <span className="flex min-w-0 items-center gap-1.5">
            <span title={title} className="flex-1 truncate text-[13.5px] font-semibold text-ds-ink">{title}</span>
            {elapsed !== undefined ? <span className="text-[11.5px] tabular-nums text-ds-muted">{formatSubagentElapsed(elapsed)}</span> : null}
            {row.childId ? direct ? <ArrowUpRight size={13} aria-hidden="true" /> : <ChevronDown size={13} aria-hidden="true" className={expanded ? 'rotate-180' : ''} /> : null}
          </span>
          {meta ? <span title={meta} className="truncate text-[11.5px] text-ds-muted">{meta}</span> : null}
          <span className={`flex items-center gap-1.5 text-[12px] ${attention ? 'text-amber-800 dark:text-amber-300' : row.status === 'failed' ? 'text-ds-danger' : 'text-ds-muted'}`}>
            <SubagentStatusIcon status={row.status} size={14} className="shrink-0" />
            {line ? <span className="sr-only">{status}</span> : null}
            <span className="truncate" title={line}>{line || status}</span>
            {waiting !== undefined ? <span className="ml-auto tabular-nums">{formatSubagentElapsed(waiting)}</span> : null}
            {attention ? <span className="ml-auto text-right font-medium">{row.childId ? t('conversationRunsReview') : t('conversationRunsUnavailable')}</span> : direct && row.childId ? <span className="sr-only">{t('subagentOpenSession')}</span> : null}
          </span>
        </span>
      </button>
      {attention && !row.source && row.childId ? (
        <div className="flex justify-end px-2.5 pb-1.5">
          <SubagentStopControl childId={row.childId} active t={t} />
        </div>
      ) : null}
      {expanded && !direct && row.childId ? (
        <div className="pl-[52px] pr-2.5 pb-2.5 text-[11.5px]">
          <RunSteps childId={row.childId} status={row.status} />
          <div className="flex flex-wrap items-center justify-between gap-1">
            <button type="button" onClick={open} className="inline-flex items-center gap-1 rounded-md bg-ds-card px-2 py-1.5 font-medium text-ds-ink hover:bg-ds-hover">
              {t('subagentOpenSession')}<ArrowUpRight size={13} aria-hidden="true" />
            </button>
            <SubagentStopControl childId={row.childId} active={!isTerminal(row.status)} t={t} />
          </div>
        </div>
      ) : null}
      {failed ? <p role="alert" className="px-3 pb-2 text-xs text-ds-danger">{t('conversationRunsOpenFailed')}</p> : null}
    </div>
  )
}

export function ConversationRuns({ rows }: { rows: ConversationRow[] }): ReactElement {
  const { t } = useTranslation('common')
  const [selected, setSelected] = useState<string>()
  const [, tick] = useState(0)
  const live = rows.some((row) => row.start !== undefined && !isTerminal(row.status))
  useEffect(() => {
    if (!live) return
    const timer = setInterval(() => tick((n) => n + 1), 1000)
    return () => clearInterval(timer)
  }, [live])
  const now = Date.now()
  const times = rows.map((row) => executionMs(row, now)).filter((ms): ms is number => ms !== undefined)
  const total = times.reduce((sum, ms) => sum + ms, 0)
  const tokens = rows.reduce((sum, row) => sum + (row.tokens ?? 0), 0)
  const groups = [
    { key: 'attention', label: t('conversationRunsAttention'), color: 'bg-amber-500', items: rows.filter((r) => r.status === 'awaiting-permission') },
    { key: 'running', label: t('subagentStatusRunning'), color: 'bg-sky-500', items: rows.filter((r) => r.status === 'running') },
    { key: 'queued', label: t('subagentStatusQueued'), color: 'bg-ds-faint', items: rows.filter((r) => r.status === 'queued') },
    { key: 'finished', label: t('conversationRunsEnded'), color: 'bg-emerald-500', items: rows.filter((r) => isTerminal(r.status)) }
  ].filter((group) => group.items.length)
  const sources = [...new Set(rows.map((r) => r.source).filter((s): s is ExternalSubagentSource => Boolean(s)))]
  return (
    <div className="min-h-0 flex-1 overflow-y-auto px-3 pb-6 text-[11.5px] text-ds-muted" data-testid="conversation-subagent-list">
      <div className="mx-1 mb-2 space-y-2 border-b border-ds-border-muted pb-3 pt-1 tabular-nums">
        <div className="flex flex-wrap items-center gap-2">
          <div className="flex -space-x-1.5">{rows.slice(0, 4).map((row) => <Avatar row={row} size={24} key={row.id} />)}</div>
          <strong className="text-[13px] text-ds-ink">{t('subagents', 'Subagents')} {rows.length}</strong>
          {rows.some((row) => row.tokens !== undefined) ? <span className="ml-auto">{tokens >= 1000 ? `${(tokens / 1000).toFixed(1)}k` : tokens} tokens</span> : null}
        </div>
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
          {groups.map(({ key, color, label, items }) => (
            <span key={key} className="inline-flex items-center gap-1"><span className={`size-1.5 rounded-full ${color}`} />{label} {items.length}</span>
          ))}
          {times.length ? <span className="ml-auto">{t('conversationSubagentsTime')} {formatSubagentElapsed(total)}</span> : null}
        </div>
      </div>
      {groups.map(({ key, label, items }) => (
        <section key={key} aria-label={label} className={`mt-2 rounded-[13px] ${key === 'attention' ? 'bg-amber-500/10 ring-1 ring-inset ring-amber-500/20' : ''}`}>
          <h3 className={`px-2.5 pt-2 font-semibold ${key === 'attention' ? 'text-amber-800 dark:text-amber-300' : ''}`}>{label} · {items.length}</h3>
          {items.map((row) => <Run key={row.id} row={row} now={now} expanded={selected === row.id} toggle={() => setSelected(selected === row.id ? undefined : row.id)} />)}
        </section>
      ))}
      {sources.length ? (
        <p className="mt-4 flex gap-2 rounded-[12px] bg-ds-hover/60 px-3 py-2 leading-5">
          <Info size={14} className="mt-0.5 shrink-0" aria-hidden="true" />
          {t('conversationSubagentsExternalNote', { agent: sources.map((source) => EXTERNAL_SUBAGENT_SOURCE_LABELS[source]).join(' / '), defaultValue: 'Subagent types and models come from {{agent}}’s own configuration. The settings below apply only to Kun.' })}
        </p>
      ) : null}
    </div>
  )
}
