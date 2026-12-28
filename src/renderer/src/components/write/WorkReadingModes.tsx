import { BookOpen, CodeXml, Contrast, Minus, PenLine, Plus, Type } from 'lucide-react'
import { maxReadSize, minReadSize, useWorkReadPreferences } from './work-read-preferences'
import type { ReactElement } from 'react'
import { useTranslation } from 'react-i18next'
import type { WritePreviewMode } from '../../write/write-workspace-store-types'
import './work-reading.css'

export function WorkReadAppearance(): ReactElement {
  const { t } = useTranslation('common')
  const { preferences: { size, font, soft }, update } = useWorkReadPreferences()
  const smaller = t('workReadSmaller', { defaultValue: 'Decrease reading font size' })
  const larger = t('workReadLarger', { defaultValue: 'Increase reading font size' })
  const serif = t('workReadSerif', { defaultValue: 'Serif font' })
  const paper = t('workReadSoft', { defaultValue: 'Soft background' })
  return (
    <div className="work-read-appearance" role="group" aria-label={t('workReadAppearance', { defaultValue: 'Reading appearance' })}>
      <button type="button" title={smaller} aria-label={smaller} disabled={size <= minReadSize}
        onClick={() => update({ size: size - 1 })}><Minus aria-hidden size={14} /></button>
      <output>{size}</output>
      <button type="button" title={larger} aria-label={larger} disabled={size >= maxReadSize}
        onClick={() => update({ size: size + 1 })}><Plus aria-hidden size={14} /></button>
      <button type="button" title={serif} aria-label={serif} aria-pressed={font === 'serif'}
        onClick={() => update({ font: font === 'sans' ? 'serif' : 'sans' })}><Type aria-hidden size={15} /></button>
      <button type="button" title={paper} aria-label={paper} aria-pressed={soft}
        onClick={() => update({ soft: !soft })}><Contrast aria-hidden size={15} /></button>
    </div>
  )
}

const modes = [
  ['read', BookOpen, 'workReadMode'],
  ['rich', PenLine, 'workEditMode'],
  ['plain', CodeXml, 'workSourceMode']
] as const

export function WorkReadingModes({ mode, disabled, canRender, onChange }: {
  mode: WritePreviewMode
  disabled: boolean
  canRender: boolean
  onChange: (mode: WritePreviewMode) => void
}): ReactElement {
  const { t } = useTranslation('common')
  return (
    <div role="group" aria-label={t('workDocumentMode')} className="work-reading-modes">
      {modes.map(([value, Icon, label]) => (
        <button type="button" key={value} title={t(label)} aria-label={t(label)} aria-pressed={mode === value}
          disabled={disabled || (!canRender && value === 'rich')}
          onClick={() => { if (value !== mode) onChange(value) }}>
          <Icon aria-hidden="true" size={15} strokeWidth={1.8} />
          <span>{t(label)}</span>
        </button>
      ))}
    </div>
  )
}
