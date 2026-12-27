import type { ReactElement } from 'react'
import { KubaiBot as Bot } from '../icons/kubai-main-icons'
import { useTranslation } from 'react-i18next'
import { HEADER_ICON_CLASS, HEADER_ICON_STROKE, headerTextButtonClass } from '../workbench/header-action-button'
import type { ThreadWorkbenchOrigin } from '@shared/rooms-api'
import { openAgentConversationRoom } from './agent-chat-navigation'

/** Opens the Code conversation (private or group) that started a Code/Work session. */
export function openWorkbenchOriginChat(origin: ThreadWorkbenchOrigin): void {
  openAgentConversationRoom(origin.roomId)
}

/** "From bot · Name" chip shown on a session a bot Agent started for the user. */
export function WorkbenchOriginChip({ origin }: { origin: ThreadWorkbenchOrigin }): ReactElement {
  const { t } = useTranslation('common')
  const label = t('roomsWorkbenchFrom', { name: origin.agentName || t('roomsLabel') })
  return <button type="button" onClick={() => openWorkbenchOriginChat(origin)} title={`${label} — ${t('roomsWorkbenchOpenChat')}`} aria-label={`${label}. ${t('roomsWorkbenchOpenChat')}`}
    className={`${headerTextButtonClass()} min-w-0 max-w-[180px] shrink`}>
    <Bot className={`${HEADER_ICON_CLASS} text-accent`} strokeWidth={HEADER_ICON_STROKE} aria-hidden="true" />
    <span className="truncate">{label}</span>
  </button>
}
