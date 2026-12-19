import type { ReactElement } from 'react'
import { useTranslation } from 'react-i18next'
import './assistant-stream-fade.css'

export function ComposerPredictionPreview({ text, onAccept }: {
  text: string | null | undefined
  onAccept: () => void
}): ReactElement | null {
  const { t } = useTranslation('common')
  if (!text) return null
  return (
    <div className="pointer-events-none flex min-w-0 items-start gap-2 text-ds-muted" data-composer-prediction>
      <p key={text} className="ds-stream-rise-block min-w-0 flex-1 whitespace-pre-wrap break-words" role="status">{text}</p>
      <button
        type="button"
        className="pointer-events-auto inline-flex shrink-0 items-center gap-1.5 rounded-md border border-ds-border-muted px-1.5 py-0.5 text-[11px] leading-4 hover:bg-ds-hover hover:text-ds-ink focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent"
        onClick={onAccept}
      >
        {t('composerPredictionAccept')}
        <kbd aria-hidden="true" className="font-sans opacity-75">Tab</kbd>
      </button>
    </div>
  )
}
