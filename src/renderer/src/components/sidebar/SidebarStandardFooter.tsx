import { useEffect, useState, type ReactElement } from 'react'
import {
  KubaiListTodo as ListTodo,
  KubaiMoon as Moon,
  KubaiSettings as Settings,
  KubaiSun as Sun
} from '../icons/kubai-main-icons'
import { useTranslation } from 'react-i18next'
import { SidebarCommandRow, SidebarIconButton } from './SidebarPrimitives'
import { SidebarKunStatus, useSidebarSceneFooter } from './SidebarKunFooter'
import { SidebarGuiUpdate } from './SidebarGuiUpdate'
import { SidebarControlPackageUpdate } from './SidebarControlPackageUpdate'
import { GuidedToursButton } from '../guided-tour/GuidedToursButton'
import { KunAccountControl, kunAccountAvailable } from '../account/KunAccountControl'
import { triggerDailyNotesEntry, useDailyNotesDockState } from '../../daily-notes/dock-state'
import { useToastStore } from '../../toast/toast-store'
import { KundiveLauncher } from '../../kundive/KundiveLauncher'
import '../account/kun-account-dock.css'

function useDocumentDarkMode(): boolean {
  const [dark, setDark] = useState(
    () => typeof document !== 'undefined' && document.documentElement.getAttribute('data-theme') === 'dark'
  )
  useEffect(() => {
    const observer = new MutationObserver(() => {
      setDark(document.documentElement.getAttribute('data-theme') === 'dark')
    })
    observer.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] })
    return () => observer.disconnect()
  }, [])
  return dark
}

function SidebarDailyNotesButton({ scene = false }: { scene?: boolean }): ReactElement {
  const { t } = useTranslation('common')
  const { open } = useDailyNotesDockState()
  const label = t('dailyNotes.title')
  const icon = <ListTodo className="h-4 w-4" strokeWidth={1.75} aria-hidden="true" />
  const onClick = () => void triggerDailyNotesEntry(open ? 'toggle' : 'open').catch(() => useToastStore.getState().publish({
    id: 'daily-notes-open', tone: 'error', title: t('dailyNotes.openFailed')
  }))
  if (scene) return <SidebarCommandRow icon={icon} label={label} active={open} onClick={onClick} variant="footer" />
  return (
    <button type="button" className="kun-account-dock-todo" data-cursor-spotlight-target
      aria-label={label} title={open ? t('dailyNotes.closeDocked') : label}
      aria-expanded={open} aria-controls={open ? 'daily-notes-dock' : undefined} onClick={onClick}>
      {icon}
      <span>{label}</span>
    </button>
  )
}

/** Code and Work share the dock. Scene themes and the remote client keep their own footers. */
export function SidebarStandardFooter({
  showDailyNotes = true,
  onOpenSettings,
  onToggleTheme
}: {
  showDailyNotes?: boolean
  onOpenSettings: () => void
  onToggleTheme?: () => void
}): ReactElement {
  const { t } = useTranslation('common')
  const sceneFooter = useSidebarSceneFooter()
  const isDarkMode = useDocumentDarkMode()
  const account = kunAccountAvailable()
  const dailyNotes = showDailyNotes && !window.kunGui?.isRemoteWeb && typeof window.kunGui?.openDailyNotes === 'function'
  const settingsButton = (
    <SidebarIconButton title={t('settings')} ariaLabel={t('settings')} onClick={onOpenSettings}>
      <Settings className="h-4 w-4" strokeWidth={1.75} />
    </SidebarIconButton>
  )
  const tools = (
    <>
      {window.kunGui?.isRemoteWeb ? null : <GuidedToursButton />}
      {onToggleTheme ? (
        <SidebarIconButton
          title={isDarkMode ? t('switchToLight') : t('switchToDark')}
          ariaLabel={t('toggleTheme')}
          onClick={onToggleTheme}
        >
          {isDarkMode ? <Sun className="h-4 w-4" strokeWidth={1.75} /> : <Moon className="h-4 w-4" strokeWidth={1.75} />}
        </SidebarIconButton>
      ) : null}
    </>
  )
  if (!sceneFooter && (account || dailyNotes)) {
    return (
      <div className="kun-account-dock" data-kun-account-dock>
        <div className="ds-sidebar-footer-bar kun-account-updates relative flex items-center gap-1">
          <div className="min-w-0 flex-1" data-footer-settings-slot="spacer" />
          <SidebarGuiUpdate />
          <SidebarControlPackageUpdate />
        </div>
        <div className="kun-account-dock-surface">
          {account && <KunAccountControl variant="mini" onOpenSettings={onOpenSettings} />}
          {dailyNotes && <SidebarDailyNotesButton />}
          <div className="kun-account-dock-tools">
            <KundiveLauncher />
            {tools}
            {settingsButton}
          </div>
        </div>
      </div>
    )
  }
  return (
    <div className="space-y-1">
      {dailyNotes && <SidebarDailyNotesButton scene />}
      {sceneFooter ? (
        account ? <KunAccountControl variant="compact" /> : null
      ) : window.kunGui?.isRemoteWeb ? (
        <div className="border-b border-[var(--ds-sidebar-divider)] pb-1">
          <SidebarKunStatus />
        </div>
      ) : null}
      <div className="ds-sidebar-footer-bar relative flex items-center gap-1">
        {sceneFooter ? (
          <div className="min-w-0 flex-1" data-footer-settings-slot>
            <SidebarCommandRow
              icon={<Settings className="h-4 w-4" strokeWidth={1.75} />}
              label={t('settings')}
              onClick={onOpenSettings}
              variant="footer"
              collapseLabel
            />
          </div>
        ) : <div className="min-w-0 flex-1" data-footer-settings-slot="spacer" />}
        <SidebarGuiUpdate />
        <SidebarControlPackageUpdate />
        <KundiveLauncher />
        {!sceneFooter ? settingsButton : null}
        {tools}
      </div>
    </div>
  )
}
