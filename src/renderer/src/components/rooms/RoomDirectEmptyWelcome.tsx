import type { ReactElement } from 'react'
import { Brain, Radar } from 'lucide-react'
import { KubaiFolderOpen as FolderOpen } from '../icons/kubai-main-icons'
import { useTranslation } from 'react-i18next'
import type { Room } from '@shared/rooms-api'
import { RoomAvatar } from './RoomAvatar'

export function RoomDirectEmptyWelcome({
  room,
  setupPending,
  isExternal,
  memoryCount = 0,
  onSkipSetup,
  onOpenMemory,
  onOpenAutomations,
  onConnectProject,
  onQuickPatrol
}: {
  room: Room
  setupPending: boolean
  isExternal: boolean
  memoryCount?: number
  onSkipSetup: () => void
  onOpenMemory?: () => void
  onOpenAutomations?: () => void
  onConnectProject: () => void
  onQuickPatrol?: () => void
}): ReactElement {
  const { t } = useTranslation('common')
  const member = room.members[0]
  const hasWorkspace = Boolean(room.privateWorkspace)

  return (
    <div className="direct-empty-chat">
      <div className="direct-welcome-avatar">
        <RoomAvatar member={member} label={member.displayName} size={60} />
      </div>
      <h2>{t('directWelcome', { name: member.displayName })}</h2>
      {!setupPending && !isExternal && memoryCount > 0 ? (
        <button type="button" className="direct-welcome-memory-pill" onClick={onOpenMemory}>
          <Brain size={13} aria-hidden="true" />
          <span>{t('directWelcomeMemoryCount', { count: memoryCount })}</span>
        </button>
      ) : null}
      <p>{t(setupPending ? 'directSetupWelcomeHint' : 'directWelcomeHint')}</p>
      {setupPending ? (
        <button type="button" className="direct-welcome-skip" onClick={onSkipSetup}>
          {t('directSkipSetup')}
        </button>
      ) : !isExternal ? (
        <div className="direct-welcome-cards">
          {onOpenMemory ? (
            <button type="button" className="direct-welcome-card" onClick={onOpenMemory}>
              <span className="direct-welcome-card-icon"><Brain size={16} aria-hidden="true" /></span>
              <span className="direct-welcome-card-copy">
                <strong>{t('directWelcomeCardMemoryTitle')}</strong>
                <small>{t('directWelcomeCardMemoryDesc')}</small>
              </span>
            </button>
          ) : null}
          {onOpenAutomations ? (
            <button type="button" className="direct-welcome-card" onClick={onOpenAutomations}>
              <span className="direct-welcome-card-icon"><Radar size={16} aria-hidden="true" /></span>
              <span className="direct-welcome-card-copy">
                <strong>{t('directWelcomeCardRoutineTitle')}</strong>
                <small>{t('directWelcomeCardRoutineDesc')}</small>
              </span>
            </button>
          ) : null}
          <button
            type="button"
            className="direct-welcome-card"
            onClick={hasWorkspace && onQuickPatrol ? onQuickPatrol : onConnectProject}
          >
            <span className="direct-welcome-card-icon"><FolderOpen size={16} aria-hidden="true" /></span>
            <span className="direct-welcome-card-copy">
              <strong>{t(hasWorkspace && onQuickPatrol ? 'directWelcomeCardSweepTitle' : 'directWelcomeCardProjectTitle')}</strong>
              <small>{t(hasWorkspace && onQuickPatrol ? 'directWelcomeCardSweepDesc' : 'directWelcomeCardProjectDesc')}</small>
            </span>
          </button>
        </div>
      ) : null}
    </div>
  )
}
