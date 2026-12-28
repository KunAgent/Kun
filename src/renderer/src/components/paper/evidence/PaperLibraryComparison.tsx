import { useEffect, useRef, useState, type ReactElement } from 'react'
import { useTranslation } from 'react-i18next'
import type { PaperEvidence } from '@shared/paper/paper-evidence-types'
import type { PaperSpaceItem } from '../../../paper/paper-space-store'
import { paperPdfFingerprint } from '../../../paper/use-paper-pdf-fingerprint'
import { writeJoinPath } from '../../../write/write-workspace-store-helpers'
import { WritePdfViewer } from '../../write/WritePdfViewer'
import { PaperMatrixWorkspace } from './PaperMatrixWorkspace'

type SourcePage = { filePath: string; dataBase64: string; size: number; mtimeMs: number; page: number; title: string }

/** Check the bytes we actually display as well as the stored evidence binding. */
export async function readMatrixSource(root: string, item: PaperEvidence, changed: string): Promise<SourcePage> {
  const source = await window.kunGui.paperEvidenceSource({ workspaceRoot: root, evidenceId: item.id })
  if (!source.ok || source.status !== 'current') throw new Error(source.message || changed)
  if (item.unitDir !== source.unitDir || !source.pdfFile || source.expectedSha256 !== item.paperVersion.pdfSha256) throw new Error(changed)
  const path = writeJoinPath(writeJoinPath(root, source.unitDir), source.pdfFile)
  const pdf = await window.kunGui.readWorkspacePdf({ workspaceRoot: root, path })
  if (!pdf.ok) throw new Error(pdf.message)
  if (await paperPdfFingerprint(pdf.dataBase64) !== source.expectedSha256) throw new Error(changed)
  return { filePath: pdf.path, size: pdf.size, mtimeMs: pdf.mtimeMs, dataBase64: pdf.dataBase64, title: source.title, page: source.page }
}

/** Keep both the library scroll position and an in-progress cell edit mounted underneath the source. */
export function PaperLibraryComparison({ roots, selected, onClose }: {
  roots: string[]; selected: PaperSpaceItem[]; onClose: () => void
}): ReactElement {
  const { t } = useTranslation('common')
  const [root, setRoot] = useState(selected[0]?.libraryRoot ?? roots[0])
  const [page, setPage] = useState<SourcePage | null>(null)
  const dialog = useRef<HTMLDialogElement>(null)
  const preview = useRef<HTMLDialogElement>(null)
  const request = useRef<symbol | null>(null)
  useEffect(() => {
    const node = dialog.current
    node?.showModal()
    return () => { node?.close(); request.current = null }
  }, [])
  useEffect(() => { if (page) preview.current?.showModal() }, [page])
  const inspect = async (item: PaperEvidence): Promise<void> => {
    const token = Symbol()
    request.current = token
    const source = await readMatrixSource(root, item, t('paperEvidencePdfChanged'))
    if (token === request.current) setPage(source)
  }
  return <dialog ref={dialog} aria-label={t('paperMatrixTitle')} className="papers-matrix-dialog ds-no-drag"
    onCancel={(event) => {
      event.preventDefault()
      if (!dialog.current?.querySelector('[role="dialog"]')) onClose()
    }}>
    {!selected.length && roots.length > 1 && <select className="papers-matrix-source" aria-label={t('workSidebarLibrary')} value={root}
      onChange={(event) => { request.current = null; setRoot(event.target.value) }}>
      {roots.map((path) => <option key={path} value={path}>{path}</option>)}
    </select>}
    <PaperMatrixWorkspace key={root} workspaceRoot={root} selected={selected.map((item) => item.entry)}
      startNew={selected.length > 0} onClose={onClose} onSource={inspect} />
    {page && <dialog className="papers-matrix-dialog ds-no-drag" ref={preview} aria-label={page.title}
      onCancel={(event) => { event.stopPropagation(); event.preventDefault(); setPage(null) }}>
      <header className="papers-batch-bar"><button type="button" className="papers-button" onClick={() => setPage(null)}>{t('back')}</button>
        <span className="min-w-0 flex-1 truncate">{page.title} · {t('paperSpaceSelectionPage', { page: page.page })}</span></header>
      <div className="min-h-0 flex-1"><WritePdfViewer {...page} workspaceRoot={root} fitWidth onSelectionChange={() => undefined}
        syncPoint={{ page: page.page, x: 0, y: 0, token: 1 }} /></div>
    </dialog>}
  </dialog>
}
