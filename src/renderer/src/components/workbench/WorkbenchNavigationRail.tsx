import { useTranslation } from 'react-i18next'
import {
  KubaiMessagesSquare, KubaiPlus, KubaiSearch, KubaiSettings
} from '../icons/kubai-main-icons'
import { NAV_RAIL_WIDTH } from './responsive-layout'

type NavigationActions = {
  onShowThreads: () => void
  onNewChat: () => void
  onSearch: () => void
  onSettings: () => void
}

export function WorkbenchNavigationRail({ onShowThreads, onNewChat, onSearch, onSettings }: NavigationActions) {
  const { t } = useTranslation('common')
  const actions = [
    { icon: KubaiMessagesSquare, label: t('sidebarExpand'), run: onShowThreads },
    { icon: KubaiPlus, label: t('newChat'), run: onNewChat },
    { icon: KubaiSearch, label: t('paletteOpenTooltip'), run: onSearch },
    { icon: KubaiSettings, label: t('settings'), run: onSettings }
  ]
  return (
    <nav className="ds-navigation-rail ds-no-drag" aria-label={t('paletteSectionNavigation')} style={{ width: NAV_RAIL_WIDTH }}>
      {actions.map(({ icon: Icon, label, run }) => (
        <button key={label} type="button" onClick={() => run()} aria-label={label} data-tooltip={label}
          className="grid size-10 place-items-center rounded-xl text-ds-muted hover:bg-ds-hover hover:text-ds-ink last:mt-auto">
          <Icon className="size-[19px]" strokeWidth={1.75} />
        </button>
      ))}
    </nav>
  )
}
