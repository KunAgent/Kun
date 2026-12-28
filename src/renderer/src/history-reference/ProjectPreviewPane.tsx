import { lazy, Suspense } from 'react'
import { useTranslation } from 'react-i18next'
import { selectProjectPreview, useProjectPreview } from './project-preview-state'

const Reader = lazy(() => import('./CodexReferenceDialog').then(module => ({ default: module.CodexReferenceDialog })))

export function ProjectPreviewPane({ onOpenThread }: { onOpenThread: (id: string) => unknown }) {
  const selection = useProjectPreview()
  const { t } = useTranslation('common')
  if (!selection) return null
  const { row, workspace } = selection
  return <Suspense fallback={<p role="status" className="p-4 text-sm text-ds-muted">{t('agentHistoryLoading')}</p>}>
    <Reader key={row.key} workspaceRoot={workspace} fixedProvider={row.provider} initialRow={row}
      onClose={() => selectProjectPreview()}
      onCreated={id => { selectProjectPreview(); void onOpenThread(id) }} />
  </Suspense>
}
