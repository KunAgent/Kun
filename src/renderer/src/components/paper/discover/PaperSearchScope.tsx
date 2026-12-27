import type { ReactElement } from 'react'
import { Search, Sparkles } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import { selectTabByKey } from '../../../lib/tab-list-navigation'
import layout from './PaperSearchLayout.module.css'

export function PaperSearchTabs({ tab, onChange }: {
  tab: 'direct' | 'agent'
  onChange: (tab: 'direct' | 'agent') => void
}): ReactElement {
  const { t } = useTranslation('common')
  return (
    <div className={layout.modes}>
      <div role="tablist" onKeyDown={selectTabByKey} aria-label={t('paperSearchModeLabel')}>
        {(['direct', 'agent'] as const).map((value) => (
          <button key={value} type="button" role="tab" aria-selected={tab === value}
            tabIndex={tab === value ? 0 : -1} onClick={() => onChange(value)}
            title={t(value === 'agent' ? 'paperSearchModeHint_agent' : 'paperSearchModeHint_direct')}>
            {value === 'agent' ? <Sparkles size={15} /> : <Search size={15} />}
            {t(value === 'direct' ? 'writePaperSearchTabDirect' : 'writePaperSearchTabAgent')}
          </button>
        ))}
      </div>
      <span>{t(tab === 'agent' ? 'paperSearchModeHint_agent' : 'paperSearchModeHint_direct')}</span>
    </div>
  )
}
