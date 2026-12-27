import { confirmDialog } from '../../../lib/confirm-dialog'
import { useState, type ReactElement } from 'react'
import { useTranslation } from 'react-i18next'
import { useWriteWorkspaceStore, type WriteDocumentSession } from '../../../write/write-workspace-store'
import { snapshotWorkText } from '../../../write/work-local-history'
import { normalizeWritePath } from '../../../write/write-path-normalization'

// Every choice is tied to the exact pair that was displayed. A new watcher
// event during a confirmation or snapshot invalidates that choice.
export function WorkDiskConflict({ document: doc, root }: {
  document: WriteDocumentSession; root: string
}): ReactElement | null {
  const [expanded, setExpanded] = useState(false)
  const [busy, setBusy] = useState(false)
  const [failed, setFailed] = useState(false)
  const { i18n } = useTranslation()
  const zh = i18n.language?.startsWith('zh')
  const pending = doc.pendingAgentReview
  if (!pending || doc.saveStatus === 'saved') return null
  const resolve = async (local: boolean): Promise<void> => {
    const current = (): boolean => {
      const s = useWriteWorkspaceStore.getState()
      return s.workspaceRoot === root && s.activeFilePath !== null && normalizeWritePath(s.activeFilePath) === normalizeWritePath(doc.path) &&
        s.documentEpoch === doc.documentEpoch && s.pendingAgentReview === pending && s.fileContent === doc.fileContent &&
        s.persistedContent === pending.nextContent && !s.fileTruncated && !s.fileLoading
    }
    const prompt = local ? (zh ? '用当前草稿覆盖已对比的磁盘版本？' : 'Overwrite the reviewed disk version with your draft?')
      : (zh ? '放弃当前草稿，改用磁盘版本？' : 'Discard this draft and use the disk version?')
    if (!pending) return
    const before = pending.nextContent
    const after = doc.fileContent
    const comparison = local && before.length <= 512 && after.length <= 512 ? { before, after } : undefined
    const label = local ? zh ? '覆盖磁盘版本' : 'Overwrite disk version' : zh ? '使用磁盘版本' : 'Use disk version'
    if (!await confirmDialog(prompt, doc.path, label, {
      presentation: local ? 'overwrite' : 'discard', comparison, cancelLabel: zh ? '返回对比' : 'Back to comparison'
    })) return
    setBusy(true)
    setFailed(false)
    try {
      if (!current()) return setFailed(true)
      // Back up the version about to be replaced, not the one being kept.
      try {
        await snapshotWorkText(root, doc.path, local ? pending.nextContent : doc.fileContent, true)
      } catch {
        if (!current()) return setFailed(true)
        const title = local ? zh ? '备份失败，仍要覆盖吗？' : 'Backup failed. Overwrite anyway?'
          : zh ? '备份失败，仍要放弃草稿吗？' : 'Backup failed. Discard draft anyway?'
        if (!await confirmDialog(title, doc.path, local ? zh ? '仍要覆盖' : 'Overwrite anyway'
          : zh ? '放弃草稿' : 'Discard draft', { presentation: 'backup-failed' })) return
      }
      if (!current()) return setFailed(true)
      const s = useWriteWorkspaceStore.getState()
      if (local) {
        if (!await s.flushSave(root, { resolveExternalConflict: 'keep-local' })) setFailed(true)
      } else {
        const disk = await window.kunGui.readWorkspaceFile({ workspaceRoot: root, path: doc.path })
        if (!current() || !disk.ok || disk.truncated || normalizeWritePath(disk.path) !== normalizeWritePath(doc.path) || disk.content !== pending.nextContent) return setFailed(true)
        s.setFileContent(disk.content)
        s.clearPendingAgentReview()
        s.setReviewActive(false)
        s.setFileError(null)
      }
    } catch { setFailed(true) } finally { setBusy(false) }
  }
  return <section className="shrink-0 overflow-auto border-b border-ds-border bg-ds-card px-4 py-2 text-xs" style={{ maxHeight: '55%' }}>
    <div className="flex flex-wrap items-center gap-3">
      <strong role="status">{zh ? '磁盘版本已变更 · 自动保存已暂停' : 'File changed on disk · autosave paused'}</strong>
      <button type="button" aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>{zh ? '对比版本' : 'Compare'}</button>
      {expanded && <>
        <button type="button" disabled={busy} onClick={() => void resolve(false)}>{zh ? '使用磁盘版本' : 'Use disk version'}</button>
        <button type="button" disabled={busy} onClick={() => void resolve(true)}>{zh ? '保留并保存草稿' : 'Save my draft'}</button>
      </>}
    </div>
    {failed && <div role="alert">{zh ? '版本已变化或操作失败，草稿仍保留。请重新核对。' : 'Version changed or action failed. Check both versions again.'}</div>}
    {expanded && <div className="mt-2 grid grid-cols-2 gap-3">
      {[doc.fileContent, pending.nextContent].map((text, i) => <div className="min-w-0" key={i}>
        <b>{i ? (zh ? '磁盘' : 'Disk') : (zh ? '草稿' : 'Draft')}</b>
        <pre className="mt-1 select-text whitespace-pre-wrap break-words leading-5">{text}</pre>
      </div>)}
    </div>}
  </section>
}
