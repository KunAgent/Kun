import type { ReactElement } from 'react'
import { Archive, Bot, ExternalLink, FileText, MoreHorizontal, Pencil, RotateCcw, Trash2 } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import type { ProjectBoardCard, ProjectBoardStatus } from '../../project-board/project-board-types'
import { sendBoardCardToBot } from '../rooms/workbench-bridge-actions'
import { RoomPopover } from '../rooms/RoomPopover'

type Props = {
  card: ProjectBoardCard
  disabled: boolean
  onMove: (status: ProjectBoardStatus) => void
  onEdit: () => void
  onArchive: (archived: boolean) => void
  onDelete: () => void
  onOpenThread: () => void
  onOpenPlan: () => void
}

export function ProjectBoardCardMenu(props: Props): ReactElement {
  const { t } = useTranslation('common')
  const isDispatch = props.card.kind === 'agent_dispatch'
  return (
    <RoomPopover label={t('projectBoardCardActions')} align="end" width={208}
      className="shrink-0 rounded-md p-1.5 text-ds-muted hover:bg-ds-main hover:text-ds-ink focus-visible:ring-2 focus-visible:ring-accent"
      trigger={<MoreHorizontal aria-hidden className="h-4 w-4" />}>
      {(close) => <div className="text-[13px] leading-5 text-ds-ink [overflow-wrap:anywhere]"
        onClick={(event) => {
          event.stopPropagation()
          if ((event.target as Element).closest('button:not(:disabled)')) close()
        }}>
        {!isDispatch ? (
          <>
            {(['pending', 'in_progress', 'completed'] as ProjectBoardStatus[]).map((status) => (
              <MenuButton key={status} disabled={props.disabled || props.card.status === status} onClick={() => props.onMove(status)}>
                {t(status === 'pending' ? 'projectBoardMovePending' : status === 'in_progress' ? 'projectBoardMoveInProgress' : 'projectBoardMoveCompleted')}
              </MenuButton>
            ))}
            <div className="my-1 h-px bg-ds-border-muted" />
            <MenuButton disabled={props.disabled} onClick={props.onEdit} icon={<Pencil className="h-3.5 w-3.5" />}>
              {t('projectBoardEdit')}
            </MenuButton>
          </>
        ) : null}
        <MenuButton onClick={() => void sendBoardCardToBot(props.card)} icon={<Bot className="h-3.5 w-3.5" />}>
          {t('roomsWorkbenchBoardToBot')}
        </MenuButton>
        {(props.card.kind === 'thread_todo' || isDispatch) && props.card.source.threadId ? (
          <MenuButton onClick={props.onOpenThread} icon={<ExternalLink className="h-3.5 w-3.5" />}>
            {t('projectBoardOpenThread')}
          </MenuButton>
        ) : null}
        {props.card.kind === 'thread_todo' ? (
          <MenuButton onClick={props.onOpenPlan} icon={<FileText className="h-3.5 w-3.5" />}>
            {t('projectBoardOpenPlan')}
          </MenuButton>
        ) : null}
        <MenuButton
          disabled={props.disabled}
          onClick={() => props.onArchive(!props.card.archived)}
          icon={props.card.archived ? <RotateCcw className="h-3.5 w-3.5" /> : <Archive className="h-3.5 w-3.5" />}
        >
          {t(props.card.archived ? 'projectBoardRestore' : 'projectBoardArchive')}
        </MenuButton>
        {props.card.kind === 'manual' ? (
          <MenuButton disabled={props.disabled} onClick={props.onDelete} icon={<Trash2 className="h-3.5 w-3.5" />} danger>
            {t('projectBoardDelete')}
          </MenuButton>
        ) : null}
      </div>}
    </RoomPopover>
  )
}

function MenuButton(props: {
  children: string
  onClick: () => void
  icon?: ReactElement
  disabled?: boolean
  danger?: boolean
}): ReactElement {
  return (
    <button
      type="button"
      disabled={props.disabled}
      onClick={props.onClick}
      className={`flex w-full items-center gap-2 rounded-lg px-2 py-1.5 text-left disabled:opacity-40 [&>svg]:shrink-0 ${
        props.danger ? 'text-red-600 hover:bg-red-500/10' : 'hover:bg-ds-main'
      }`}
    >
      {props.icon ?? <span aria-hidden className="w-3.5 shrink-0" />}{props.children}
    </button>
  )
}
