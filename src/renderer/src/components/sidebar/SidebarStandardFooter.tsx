import { useEffect, useState, type ReactElement } from 'react'
import {
  KubaiMoon as Moon,
  KubaiSettings as Settings,
  KubaiSun as Sun
} from '../icons/kubai-main-icons'
import { useTranslation } from 'react-i18next'
import { SidebarCommandRow, SidebarIconButton } from './SidebarPrimitives'
import { SidebarFocusModeControl } from './SidebarFocusModeControl'
import { SidebarFocusModeSwitch, SidebarKunStatus, useSidebarSceneFooter } from './SidebarKunFooter'
import { SidebarGuiUpdate } from './SidebarGuiUpdate'
import { SidebarControlPackageUpdate } from './SidebarControlPackageUpdate'
import { GuidedToursButton } from '../guided-tour/GuidedToursButton'
import { KunAccountControl, kunAccountAvailable } from '../account/KunAccountControl'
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

/** Code and Work share the dock. Scene themes and the remote client keep their own footers. */
export function SidebarStandardFooter({
  focusModeEnabled,
  onFocusModeChange,
  onOpenSettings,
  onToggleTheme
}: {
  focusModeEnabled: boolean
  onFocusModeChange: (enabled: boolean) => void
  onOpenSettings: () => void
  onToggleTheme?: () => void
}): ReactElement {
  const { t } = useTranslation('common')
  const sceneFooter = useSidebarSceneFooter()
  const isDarkMode = useDocumentDarkMode()
  const account = kunAccountAvailable()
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
  if (account && !sceneFooter) {
    // One persistent control row keeps both the pointer target and keyboard focus during the fold.
    return (
      <div className="kun-account-dock" data-kun-account-dock data-focus={focusModeEnabled || undefined}>
        <div className="ds-sidebar-footer-bar kun-account-updates relative flex items-center gap-1">
          <div className="min-w-0 flex-1" data-footer-settings-slot="spacer" />
          <SidebarGuiUpdate />
          <SidebarControlPackageUpdate />
        </div>
        <div className="kun-account-dock-surface">
          <KunAccountControl variant={focusModeEnabled ? 'mini' : 'card'} onOpenSettings={onOpenSettings} />
          <SidebarFocusModeSwitch dock enabled={focusModeEnabled} onChange={onFocusModeChange} />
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
      {sceneFooter ? (
        <>
          <SidebarFocusModeControl enabled={focusModeEnabled} onChange={onFocusModeChange} />
          {account && !focusModeEnabled ? <KunAccountControl variant="compact" /> : null}
        </>
      ) : !focusModeEnabled && window.kunGui?.isRemoteWeb ? (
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
        {!sceneFooter ? (
          <>
            <SidebarFocusModeSwitch enabled={focusModeEnabled} onChange={onFocusModeChange} />
            <KundiveLauncher />
            {settingsButton}
          </>
        ) : <KundiveLauncher />}
        {tools}
      </div>
    </div>
  )
}
