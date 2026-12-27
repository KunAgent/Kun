import { confirmDialog } from '../../lib/confirm-dialog'
import type { ReactElement } from 'react'
import { useTranslation } from 'react-i18next'
import { WORKSPACE_TEXT_ENCODINGS } from '@shared/workspace-file'
import { useWriteWorkspaceStore, type WriteSaveStatus } from '../../write/write-workspace-store'
import { PreviewMenuButton } from '../WorkspaceFilePreviewMenus'
import { workspaceEncodingLabel } from '../WorkspaceFilePreviewStatusBar'

type Props = {
  documentStatsLabel: string | null
  saveLabel: string
  saveStatus: WriteSaveStatus
  readOnly: boolean
  reviewActive: boolean
  onSave: () => void
}

function statusTone(props: Props): string {
  if (props.reviewActive) return 'is-review'
  if (props.readOnly) return 'is-readonly'
  if (props.saveStatus === 'error') return 'is-error'
  if (props.saveStatus === 'dirty') return 'is-dirty'
  if (props.saveStatus === 'saving') return 'is-saving'
  return 'is-saved'
}

function DocumentEncoding({ readOnly, reviewActive, saveStatus }: Props): ReactElement | null {
  const { t, i18n } = useTranslation('common')
  const zh = i18n.language?.startsWith('zh')
  const encoding = useWriteWorkspaceStore((state) => state.fileEncoding)
  const path = useWriteWorkspaceStore((state) => state.activeFilePath)
  const root = useWriteWorkspaceStore((state) => state.workspaceRoot)
  const dirty = useWriteWorkspaceStore((state) => state.fileContent !== state.persistedContent)
  if (!path || !encoding) return null
  const label = workspaceEncodingLabel(encoding)
  if (readOnly || reviewActive || saveStatus === 'saving') return <span>{label}</span>
  const store = useWriteWorkspaceStore.getState
  const convert = zh ? '转换为 UTF-8 并保存' : 'Convert and save as UTF-8'
  return <PreviewMenuButton className="write-status-bar-save" placement="above"
    label={t('filePreviewEncodingMenu', { encoding: label })} items={[
      ...WORKSPACE_TEXT_ENCODINGS.map((value) => ({
        kind: 'item' as const,
        label: zh ? `以 ${workspaceEncodingLabel(value)} 重开` : `Reopen as ${workspaceEncodingLabel(value)}`,
        disabled: dirty || value === encoding,
        onSelect: () => { void store().reopenDocumentWithEncoding(root, path, value) }
      })),
      { kind: 'separator' },
      { kind: 'item', label: convert, disabled: encoding === 'utf-8', onSelect: async () => {
        const before = store()
        if (!await confirmDialog(convert, path, convert)) return
        const current = store()
        if (current.workspaceRoot === root && current.activeFilePath === path && current.documentEpoch === before.documentEpoch &&
          current.fileContent === before.fileContent) void current.saveDocument(root, path, { convertToUtf8: true })
      } }
    ]}>{label}</PreviewMenuButton>
}

/**
 * Slim footer under the document (Agentero-style): save state on the left
 * of the word count, both muted so the page stays the focus. Clicking the
 * save state flushes a dirty/errored document immediately.
 */
export function WriteDocumentStatusBar(props: Props): ReactElement {
  const { t } = useTranslation('common')
  const { documentStatsLabel, saveLabel, saveStatus, readOnly, reviewActive, onSave } = props
  const canSave = !readOnly && !reviewActive && (saveStatus === 'dirty' || saveStatus === 'error')
  const label = reviewActive ? t('writeReviewPending') : saveLabel
  return (
    <footer className="write-status-bar">
      <button
        type="button"
        className={`write-status-bar-save ${statusTone(props)}`}
        disabled={!canSave}
        onClick={onSave}
        title={canSave ? t('writeSaveFile') : label}
      >
        <span className="write-status-bar-dot" aria-hidden="true" />
        {label}
      </button>
      {documentStatsLabel ? (
        <>
          <span className="write-status-bar-divider" aria-hidden="true" />
          <span className="truncate">{documentStatsLabel}</span>
        </>
      ) : null}
      <DocumentEncoding {...props} />
    </footer>
  )
}
