import type { ReactElement } from 'react'
import { useTranslation } from 'react-i18next'
import { SettingRow } from './settings-controls'
import { DispatchPreferenceEditor, type DispatchPreferenceEditorProps } from './workers/DispatchPreferenceEditor'

/** Settings → Collaboration row for the same preference. */
export function DispatchPreferenceSettingRows(props: DispatchPreferenceEditorProps): ReactElement {
  const { t } = useTranslation('common')
  return (
    <SettingRow
      title={t('dispatchPreference.title')}
      description={t('dispatchPreference.description')}
      wideControl
      control={<div className="w-full min-w-0" data-dispatch-preference-setting><DispatchPreferenceEditor {...props} /></div>}
    />
  )
}
