import { useLayoutEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { ModelError } from './model-3d/model-guards'
import { canImportDesignModel, importDesignModel, type ModelImportTarget } from './design-model-import'

export function useDesignModelImport(scope: string) {
  const { t } = useTranslation('common')
  const generation = useRef(0)
  const pending = useRef(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  useLayoutEffect(() => {
    setError('')
    const token = generation.current
    return () => { generation.current = token + 1 }
  }, [scope])

  // Brief-only prints skip import, but must expire on the same scope changes.
  const captureScope = () => {
    const token = generation.current
    return () => token === generation.current
  }

  const run = async (
    target: Omit<ModelImportTarget, 'isCurrent'> & { isCurrent?: () => boolean },
    onReady: (documentId: string, isCurrent: () => boolean) => Promise<void> | void,
    onError?: (message: string | null) => void
  ): Promise<void> => {
    if (pending.current) return
    pending.current = true
    const inScope = captureScope()
    const isCurrent = (): boolean => inScope() && (target.isCurrent?.() ?? true)
    setBusy(true)
    setError('')
    onError?.(null)
    try {
      const imported = await importDesignModel({ ...target, isCurrent })
      if (imported && isCurrent()) await onReady(imported, isCurrent)
    } catch (reason) {
      if (!isCurrent()) return
      const message = target.presentation ? t('blenderCreateError') : target.starterTitle
        ? t('scultaCreateError') : t('designModelImportFailed', { defaultValue: 'Could not import the 3D model.' })
      const detail = reason instanceof ModelError ? {
        invalid: t('designModelViewerInvalid'),
        external: t('designModelViewerExternal'),
        complex: t('designModelViewerComplex')
      }[reason.code] : reason instanceof Error ? reason.message : ''
      const text = detail ? `${message} ${detail}` : message
      setError(text)
      onError?.(text)
    } finally {
      pending.current = false
      setBusy(false)
    }
  }
  const available = canImportDesignModel()
  const label = busy
    ? t('designModelImportBusy', { defaultValue: 'Importing 3D model…' })
    : t('designModelImport', { defaultValue: 'Import 3D model…' })
  const starterTitle = available && window.kunGui.previewSculta ? t('scultaStarter') : undefined
  const presentationTitle = available && window.kunGui.previewBlender ? t('blenderStarter') : undefined
  return { available, label, busy, error, run, captureScope, starterTitle, presentationTitle }
}
