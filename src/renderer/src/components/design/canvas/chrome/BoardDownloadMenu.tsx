import { useCallback, useRef, useState, type ReactElement } from 'react'
import { Download, Loader2 } from 'lucide-react'
import { ExportMenu, ExportMenuItem, ExportMenuLabel } from '../../../export-menu'
import { useTranslation } from 'react-i18next'
import type { DesignExportFormat } from '@shared/design-export'
import type { DesignArtifact } from '../../../../design/design-types'
import { useDesignWorkspaceStore } from '../../../../design/design-workspace-store'
import { exportDesignPrototypeArtifact } from '../canvas-viewport/canvas-viewport-export'
import { useCanvasChromeDismiss } from './canvas-chrome-primitives'

/** Download one board's HTML (or a PDF render of it) through the design export flow. */
export function BoardDownloadMenu({
  artifact,
  workspaceRoot,
  buttonClassName,
  iconClassName = 'h-3.5 w-3.5',
  align = 'right'
}: {
  artifact: DesignArtifact
  workspaceRoot: string
  buttonClassName: string
  iconClassName?: string
  align?: 'left' | 'right'
}): ReactElement {
  const { t } = useTranslation('common')
  const rootRef = useRef<HTMLDivElement | null>(null)
  const [open, setOpen] = useState(false)
  const [busy, setBusy] = useState(false)
  const close = useCallback(() => setOpen(false), [])
  useCanvasChromeDismiss(open, rootRef, close)

  const download = (format: DesignExportFormat): void => {
    if (busy) return
    setBusy(true)
    setOpen(false)
    const setFileError = useDesignWorkspaceStore.getState().setFileError
    setFileError(null)
    void exportDesignPrototypeArtifact({
      artifacts: [artifact],
      preferredArtifactId: artifact.id,
      workspaceRoot,
      format,
      unavailableMessage: t('designPrototypePlayUnavailable'),
      failedMessage: t('designExportFailed'),
      modelPdfMessage: t('designModelPdfUnsupported')
    })
      .catch((error: unknown) => setFileError(error instanceof Error ? error.message : String(error)))
      .finally(() => setBusy(false))
  }

  const label = t('canvasBoardDownload')
  return (
    <div ref={rootRef} className="relative">
      <button
        type="button"
        className={buttonClassName}
        onPointerDown={(event) => event.stopPropagation()}
        onClick={(event) => {
          event.stopPropagation()
          setOpen((current) => !current)
        }}
        disabled={busy}
        title={label}
        aria-label={label}
        aria-expanded={open}
        aria-haspopup="menu"
        data-canvas-board-download="true"
      >
        {busy
          ? <Loader2 className={`${iconClassName} animate-spin`} strokeWidth={1.9} />
          : <Download className={iconClassName} strokeWidth={1.9} />}
      </button>
      {open ? (
        <ExportMenu label={label} placement={align === 'right' ? 'bottom-end' : 'bottom-start'} onDismiss={close}>
          <ExportMenuLabel>{t('exportMenuCurrentBoard')} · {artifact.title}</ExportMenuLabel>
          <ExportMenuItem format="html" aria-label={t('designExportHtml')} hint={t('exportHintPrototype')}
            onClick={() => download('html')}>HTML</ExportMenuItem>
          <ExportMenuItem format="pdf" aria-label={t('designExportPdf')} hint={t('exportHintStatic')}
            onClick={() => download('pdf')}>PDF</ExportMenuItem>
        </ExportMenu>
      ) : null}
    </div>
  )
}
