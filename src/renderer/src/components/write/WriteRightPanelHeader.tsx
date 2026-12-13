import { createContext, useContext, type ReactElement, type ReactNode } from 'react'
import { ArrowUpRight, PanelRightClose } from 'lucide-react'
import { triggerDailyNotesEntry } from '../../daily-notes/dock-state'
import { useToastStore } from '../../toast/toast-store'
import { useTranslation } from 'react-i18next'
import type { WriteRightPanelId } from '../../write/write-right-panel-state'
import { WriteRightPanelIcon, writeRightPanelLabelKey } from './write-right-panel-meta'

/** Standalone and mobile tools still need their own header. */
export const WritePanelTabbed = createContext(false)

export function DailyNotesAction(): ReactElement | null {
  const { t } = useTranslation('common')
  if (typeof window === 'undefined' || window.kunGui?.isRemoteWeb || typeof window.kunGui?.openDailyNotes !== 'function') return null
  return (
    <button type="button" className="ds-right-tabs__icon-button" aria-label={t('dailyNotes.title')}
      title={t('dailyNotes.title')}
      onClick={() => void triggerDailyNotesEntry().catch(() => useToastStore.getState().publish({
        id: 'daily-notes-open', tone: 'error', title: t('dailyNotes.openFailed')
      }))}>
      <ArrowUpRight size={16} aria-hidden />
    </button>
  )
}

export function WriteRightPanelHeader({
  id,
  actions,
  onCollapse
}: {
  id: WriteRightPanelId
  actions?: ReactNode
  onCollapse: () => void
}): ReactElement | null {
  const { t } = useTranslation('common')
  if (useContext(WritePanelTabbed)) {
    return actions ? <div className="ds-no-drag flex shrink-0 justify-end px-3 pt-2">{actions}</div> : null
  }
  return (
    <div className="write-right-panel-header ds-sidebar-surface-chrome flex h-[52px] shrink-0 items-center gap-1 border-b border-ds-border-muted pl-4 pr-2.5">
      <span className={`flex shrink-0 items-center ${id === 'assistant' ? 'write-ai-tint' : 'text-ds-muted'}`}>
        <WriteRightPanelIcon id={id} />
      </span>
      <h2 className="ml-2 min-w-0 flex-1 truncate text-[14px] font-semibold tracking-[-0.01em] text-ds-ink">
        {t(writeRightPanelLabelKey(id))}
      </h2>
      {actions}
      {(id === 'todos' || id === 'notes') && <DailyNotesAction />}
      <button
        type="button"
        onClick={onCollapse}
        className="write-panel-icon-button"
        aria-label={t('rightPanelCollapse')}
        title={t('rightPanelCollapse')}
      >
        <PanelRightClose className="h-4 w-4" strokeWidth={1.75} />
      </button>
    </div>
  )
}

export function WriteRightPanelEmpty({ children }: { children: ReactNode }): ReactElement {
  return (
    <div className="flex flex-1 items-start justify-center px-6 pt-10 text-center text-[12.5px] leading-6 text-ds-muted">
      <p className="max-w-[260px]">{children}</p>
    </div>
  )
}
