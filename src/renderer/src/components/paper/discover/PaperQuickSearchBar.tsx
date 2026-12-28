import type { ReactElement, ReactNode, Ref } from 'react'
import { ArrowRight, Loader2, Search, X } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import layout from './PaperSearchLayout.module.css'

/** The query and submit button stay in the same DOM positions as results load. */
export function PaperQuickSearchBar({ value, onChange, onSubmit, busy, size, inputRef, scope }: {
  value: string
  onChange: (value: string) => void
  onSubmit: () => void
  busy: boolean
  size: 'hero' | 'compact'
  inputRef?: Ref<HTMLInputElement>
  scope?: ReactNode
}): ReactElement {
  const { t } = useTranslation('common')
  return (
    <div className={layout.searchBox} data-size={size} role="search">
      <div className={layout.query}>
        <Search size={18} strokeWidth={1.8} aria-hidden />
        <input ref={inputRef} value={value} maxLength={300} autoFocus={size === 'hero'}
          onChange={(event) => onChange(event.target.value)}
          onKeyDown={(event) => {
            if (event.nativeEvent.isComposing) return
            if (event.key === 'Enter' && !busy && !event.repeat) onSubmit()
            if (event.key === 'Escape' && value) { event.preventDefault(); onChange('') }
          }}
          placeholder={t('paperSearchInput')} aria-label={t('paperSearchInput')} />
        {value ? <button type="button" aria-label={t('paperClearSearch')} onClick={(event) => {
          event.currentTarget.parentElement?.querySelector('input')?.focus()
          onChange('')
        }}><X size={16} /></button> : null}
      </div>
      {scope ? <div className={layout.scope}>{scope}</div> : null}
      <button type="button" className={layout.submit} onClick={onSubmit} disabled={!value.trim() || busy}
        aria-label={t('writePaperSearchRun')} aria-busy={busy}>
        {t('writePaperSearchRun')}
        {busy ? <Loader2 size={16} className="motion-safe:animate-spin" /> : <ArrowRight size={16} />}
      </button>
    </div>
  )
}
