import type { ReactNode } from 'react'
import { FileImage, LayoutGrid, Loader2 } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import type { DesignExportFormat } from '@shared/design-export'
import type { CanvasExportFormat } from '../../../../design/canvas/canvas-export'
import { ExportMenu, ExportMenuItem, ExportMenuLabel, ExportMenuSeparator } from '../../../export-menu'

type Props = {
  children: ReactNode
  design: boolean
  title?: string
  count: number
  busy: boolean
  error: string | null
  onClose: () => void
  exportDesign?: (format: DesignExportFormat) => Promise<void>
  exportCanvas?: (format: CanvasExportFormat) => Promise<void>
  run: (task: (() => Promise<void>) | null) => void
}

export function CanvasExportMenu({
  children, design, title, count, busy, error, onClose, exportDesign, exportCanvas, run
}: Props) {
  const { t } = useTranslation('common')
  const multi = count > 1
  const scope = t('exportMenuBoardCount', { count })
  const whiteboard = (['svg', 'png'] as const).map(format => (
    <ExportMenuItem key={format} format={format} disabled={busy || !exportCanvas}
      hint={t(format === 'svg' ? 'exportHintVector' : 'exportHintImage')}
      aria-label={t(format === 'svg' ? 'canvasExportSvg' : 'canvasExportPng')}
      onClick={() => run(exportCanvas ? () => exportCanvas(format) : null)}>
      {format.toUpperCase()}
    </ExportMenuItem>
  ))
  return (
    <ExportMenu label={t('canvasMainMenu')} width={264} panelWidth={250}
      placement={design ? 'bottom-end' : 'bottom-start'} onDismiss={onClose}
      groups={design ? [
        {
          id: 'design', label: t('exportMenuDesign'), icon: <LayoutGrid size={16} />, hint: scope,
          disabled: !exportDesign || !count || busy,
          content: <>
            <ExportMenuLabel>{title ? `${title} · ` : ''}{scope}</ExportMenuLabel>
            <ExportMenuItem format="pdf" hint={t(multi ? 'exportHintPerBoard' : 'exportHintStatic')}
              onClick={() => run(exportDesign ? () => exportDesign('pdf') : null)}>
              {multi ? t('designExportMultiPdf') : 'PDF'}
            </ExportMenuItem>
            <ExportMenuItem format={multi ? 'zip' : 'html'} hint={multi ? '.zip' : t('exportHintPrototype')}
              onClick={() => run(exportDesign ? () => exportDesign('html') : null)}>
              {multi ? t('exportMenuArchive') : 'HTML'}
            </ExportMenuItem>
          </>
        },
        {
          id: 'whiteboard', label: t('canvasExport'), icon: <FileImage size={16} />,
          disabled: !exportCanvas || busy,
          content: <>
            <ExportMenuLabel>{t('exportMenuBoardContent')}</ExportMenuLabel>
            {whiteboard}
            <ExportMenuSeparator />
            <ExportMenuLabel>{t('exportMenuNoPreview')}</ExportMenuLabel>
          </>
        }
      ] : undefined}
      afterGroups={error && <div role="alert" className="break-words px-2 py-1 text-[12px] text-ds-danger">{error}</div>}
    >
      {children}
      <ExportMenuSeparator />
      {busy && <Loader2 aria-label={t('writeExporting')} className="mx-auto animate-spin" size={16} />}
      {!design && <><ExportMenuLabel>{t('canvasMenuExport')}</ExportMenuLabel>{whiteboard}</>}
    </ExportMenu>
  )
}
