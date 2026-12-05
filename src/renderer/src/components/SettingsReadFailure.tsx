import type { ReactElement } from 'react'
import { useTranslation } from 'react-i18next'
import { settingsButtonClass } from './settings-button'

export function SettingsReadFailure({ message, onRetry, onBack }: {
  message: string
  onRetry: () => void
  onBack?: () => void
}): ReactElement {
  const { t } = useTranslation('common')
  return (
    <div className="ds-no-drag flex max-h-[80vh] w-full max-w-md flex-col gap-4 overflow-auto text-left">
      <p role="alert" className="m-0 whitespace-pre-wrap text-sm leading-6 text-red-700 [overflow-wrap:anywhere] dark:text-red-300">
        {message}
      </p>
      <div className="flex flex-wrap justify-end gap-2">
        {onBack ? <button type="button" className={settingsButtonClass()} onClick={onBack}>{t('back')}</button> : null}
        <button type="button" autoFocus className={settingsButtonClass({ variant: 'primary' })} onClick={onRetry}>
          {t('workbenchRetryLoad')}
        </button>
      </div>
    </div>
  )
}
