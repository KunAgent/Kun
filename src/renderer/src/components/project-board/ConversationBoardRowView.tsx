import { type DragEvent, type ReactElement } from 'react'
import { Archive, ArrowUpRight, ChevronDown, ChevronRight, ListChecks } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import type { ConversationBoardRow, ConversationSection } from '../../project-board/conversation-board-model'
import { cardKanbanPhase } from '../../project-board/project-board-selectors'
import { PROJECT_BOARD_DRAG_MIME, type ProjectBoardCard, type ProjectBoardStatus } from '../../project-board/project-board-types'
import { boardSourceAction } from './conversation-board-source'

const statusLabel: Record<ProjectBoardStatus, string> = {
  pending: 'conversationBoardPending', in_progress: 'projectBoardInProgress', completed: 'projectBoardCompleted'
}
const sourceButton = 'inline-flex items-center gap-0.5 rounded text-xs font-medium text-accent hover:underline focus-visible:underline'
type CardActions = {
  canWrite: boolean
  onArchive: (card: ProjectBoardCard) => void
  onEdit: (card: ProjectBoardCard) => void
}

function dragReference(card: ProjectBoardCard, event: DragEvent): void {
  event.dataTransfer.effectAllowed = 'copyMove'
  event.dataTransfer.setData(PROJECT_BOARD_DRAG_MIME, JSON.stringify({
    workspaceRoot: card.workspaceRoot, status: card.status, cardIds: [card.id],
    cards: [{ id: card.id, seq: card.source.seq, title: card.title, status: cardKanbanPhase(card),
      description: card.description, label: card.source.label, agentName: card.source.agentName }]
  }))
}

export function ConversationBoardRowView({ row, section, open, searching, toggle, highlightedId, ...actions }: CardActions & {
  row: ConversationBoardRow; section: ConversationSection; open: boolean; searching: boolean; toggle: () => void; highlightedId?: string
}): ReactElement {
  const { t } = useTranslation('common')
  const first = row.cards[0]!
  if (!row.plan) return <CardLine card={first} attention={section === 'attention'} highlighted={highlightedId === first.id} {...actions} />
  const Caret = open ? ChevronDown : ChevronRight
  const source = open && first.source.planRelativePath ? boardSourceAction(first) : null
  return <article className="rounded-xl border border-ds-border-muted bg-ds-card" data-conversation-board-plan={row.id}>
    <button type="button" aria-expanded={open} disabled={searching} onClick={toggle}
      className="block w-full rounded-xl px-3 py-2.5 text-left enabled:hover:bg-ds-hover/50">
      <span className="flex items-start gap-1.5"><Caret size={14} aria-hidden className="mt-0.5 shrink-0 text-ds-muted" />
        <span className="min-w-0 flex-1 break-words text-[13px] font-semibold leading-5 text-ds-ink">{row.title}</span></span>
      <span className="ml-5 mt-1 flex items-center gap-1 text-[11px] tabular-nums text-ds-muted"><ListChecks size={13} aria-hidden />
        {t('conversationBoardSteps', { done: row.done, total: row.cards.length })}</span>
      {row.current && <span className="ml-5 mt-1 block break-words text-xs leading-5 text-ds-muted">
        {t('conversationBoardCurrentStep', { step: row.current.title })}</span>}
    </button>
    {open && <div className="border-t border-ds-border-muted px-2 pb-2">
      <ol className="divide-y divide-ds-border-muted">{row.cards.map(card => <li key={card.id}>
        <CardLine card={card} step highlighted={highlightedId === card.id} {...actions} />
      </li>)}</ol>
      {source && <button type="button" className={`${sourceButton} mx-1 mt-1`} onClick={source.open}>{t(source.labelKey)}<ArrowUpRight size={12} aria-hidden /></button>}
    </div>}
  </article>
}

function CardLine({ card, attention, step, highlighted, canWrite, onArchive, onEdit }: CardActions & {
  card: ProjectBoardCard; attention?: boolean; step?: boolean; highlighted: boolean
}): ReactElement {
  const { t } = useTranslation('common')
  const { source } = card
  const action = !step ? boardSourceAction(card) : null
  const editable = card.kind === 'manual' || card.kind === 'thread_todo'
  const title = attention && source.question ? source.question : card.title
  const gate = source.gateReason === 'review' && !attention ? 'conversationBoardReviewing'
    : source.gateReason ? `conversationBoardGate_${source.gateReason}` : undefined
  const reason = gate ? t(gate) : card.kind === 'manual' ? t('projectBoardManual') : undefined
  const surface = step ? 'rounded-md px-1 py-2' : attention
    ? 'rounded-xl border border-amber-500/35 bg-amber-500/5 px-3 py-2.5'
    : 'rounded-xl border border-ds-border-muted bg-ds-card px-3 py-2.5'
  return <article tabIndex={-1} data-split-board-card-id={card.id} draggable onDragStart={e => dragReference(card, e)}
    className={`min-w-0 ${surface} ${highlighted ? 'ring-2 ring-accent/60' : ''}`}>
    <div className="flex items-start gap-1.5">
      {step && <span className={`mt-0.5 shrink-0 rounded px-1 py-0.5 text-[10px] ${card.status === 'in_progress' ? 'bg-accent/10 text-accent' : 'bg-ds-subtle text-ds-muted'}`}>{t(statusLabel[card.status])}</span>}
      <div className="min-w-0 flex-1 break-words text-[13px] font-medium leading-5 text-ds-ink">
        {editable ? <button type="button" disabled={!canWrite} onClick={() => onEdit(card)} title={t('projectBoardEditTask')}
          className="rounded text-left enabled:hover:text-accent enabled:hover:underline">{title}</button> : title}
      </div>
      <button type="button" disabled={!canWrite} onClick={() => onArchive(card)}
        aria-label={t('conversationBoardArchiveTask', { title: card.title })} title={t('projectBoardArchive')}
        className="inline-flex h-6 w-6 shrink-0 items-center justify-center rounded text-ds-faint hover:bg-ds-hover hover:text-ds-ink disabled:opacity-40"><Archive size={13} aria-hidden /></button>
    </div>
    {attention && title !== card.title && <p className="mt-0.5 break-words text-xs leading-5 text-ds-muted">{card.title}</p>}
    {!step && <div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1 text-[11px] leading-4 text-ds-muted">
      {source.seq !== undefined && <span className="font-mono">#{source.seq}</span>}
      {source.agentName && <span>{source.agentName}</span>}{reason && <span>{reason}</span>}
      {card.priority && <span>{card.priority}</span>}{source.integrated && <span>{t('boardIntegratedBadge')}</span>}
      {action && <button type="button" className={`${sourceButton} ml-auto`} onClick={action.open}>{t(action.labelKey)}<ArrowUpRight size={12} aria-hidden /></button>}
    </div>}
  </article>
}
