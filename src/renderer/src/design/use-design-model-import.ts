import { useLayoutEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { canImportDesignModel, importDesignModel } from './design-model-import'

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

  const run = async (
    target: { workspaceRoot: string; documentId: string | null; isCurrent?: () => boolean },
    onReady: (documentId: string, isCurrent: () => boolean) => Promise<void> | void,
    onError?: (message: string | null) => void
  ): Promise<void> => {
    if (pending.current) return
    pending.current = true
    const token = generation.current
    const isCurrent = (): boolean => token === generation.current && (target.isCurrent?.() ?? true)
    setBusy(true)
    setError('')
    onError?.(null)
    try {
      const imported = await importDesignModel({ ...target, isCurrent })
      if (imported && isCurrent()) await onReady(imported, isCurrent)
    } catch (reason) {
      if (!isCurrent()) return
      const message = t('designModelImportFailed', { defaultValue: 'Could not import the 3D model.' })
      const detail = reason instanceof Error ? reason.message : ''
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
  return { available, label, busy, error, run }
}
