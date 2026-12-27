import { useCallback, useEffect, useRef, useState } from 'react'
import type { TFunction } from 'i18next'
import { PAPER_TEXT_FILE_NAME } from '@shared/paper/paper-types'
import { useWriteWorkspaceStore, writeJoinPath } from '../../../write/write-workspace-store'
import { usePaperStore } from '../../../write/paper/paper-store'
import type { PaperHighlight } from '@shared/paper/paper-marks-types'
import { getPaperMarksDraft } from '../../../paper/paper-marks-store'
import { translatePaperDocument } from '../../../paper/paper-translate-actions'
import { confirmDialog } from '../../../lib/confirm-dialog'

export type PaperTranslateNotice = {
  message: string
  /** True when the failure was 'config' — the pill gains a configure button. */
  config: boolean
}

/** Document jobs, notices and export. Selection requests live with their own card. */
export function usePaperTranslateCard({
  unitDir,
  workspaceRoot,
  t,
  pdfFile, pdfSha256, onOpenTranslated
}: {
  unitDir: string
  pdfFile?: string
  pdfSha256?: string
  workspaceRoot: string
  t: TFunction
  /** Global reader opens the generated file without touching Work tabs. */
  onOpenTranslated?: (outputPath: string) => void
}): {
  translateNotice: PaperTranslateNotice | null
  settingsOpen: boolean
  openSettings: () => void
  closeSettings: () => void
  onSettingsSaved: () => void
  runDocumentTranslate: () => Promise<void>
  cancelDocumentTranslate: () => void
  exportAnnotations: (excerpt?: PaperHighlight) => Promise<void>
} {
  const [translateNotice, setTranslateNotice] = useState<PaperTranslateNotice | null>(null)
  const [settingsOpen, setSettingsOpen] = useState(false)
  const exportToken = useRef<symbol | null>(null)
  const translateRequestRef = useRef('')
  /** Retried after the settings dialog saves a provider/model. */
  const translateRetryRef = useRef<(() => void) | null>(null)

  useEffect(() => {
    setTranslateNotice(null)
    setSettingsOpen(false)
    translateRetryRef.current = null
    return () => { translateRequestRef.current = ''; exportToken.current = null }
  }, [workspaceRoot, unitDir])

  useEffect(() => {
    if (!translateNotice || translateNotice.config) return
    const timer = window.setTimeout(() => setTranslateNotice(null), 4500)
    return () => window.clearTimeout(timer)
  }, [translateNotice])

  const readPaperTextChars = useCallback(async (): Promise<number> => {
    try {
      const read = await window.kunGui.readWorkspaceFile({
        workspaceRoot,
        path: writeJoinPath(unitDir, PAPER_TEXT_FILE_NAME)
      })
      return read.ok ? read.content.length : 0
    } catch {
      return 0
    }
  }, [workspaceRoot, unitDir])

  const executeDocumentTranslate = useCallback(async (): Promise<void> => {
    const requestId = `translate-doc-${Date.now().toString(36)}`
    translateRequestRef.current = requestId
    usePaperStore.getState().beginJob('translate-document', requestId)
    try {
      const result = await translatePaperDocument({ workspaceRoot, unitDir, requestId })
      if (translateRequestRef.current !== requestId) return
      if (!result.ok) {
        const config = result.code === 'config'
        translateRetryRef.current = config ? () => void executeDocumentTranslate() : null
        setTranslateNotice({
          message: config ? t('writePaperTranslateNoModel') : result.message,
          config
        })
        return
      }
      setTranslateNotice({ message: result.outputPath, config: false })
      // Open the translated markdown in the right editor group.
      if (onOpenTranslated) {
        onOpenTranslated(result.outputPath)
      } else {
        const root = useWriteWorkspaceStore.getState().workspaceRoot
        if (root) {
          await useWriteWorkspaceStore.getState().openFile(
            root,
            writeJoinPath(writeJoinPath(root, unitDir), result.outputPath),
            { groupId: 'secondary', viewMode: 'rich' }
          )
        }
      }
    } finally {
      usePaperStore.getState().endJob(requestId)
    }
  }, [unitDir, workspaceRoot, t, onOpenTranslated])

  const runDocumentTranslate = useCallback(async (): Promise<void> => {
    setTranslateNotice(null)
    let chars = await readPaperTextChars()
    if (!chars) {
      // Whole-document translation reads paper.md — produce it on demand
      // (same auto-preprocess path as interpretPaper) instead of dead-ending.
      const settings = useWriteWorkspaceStore.getState().paperReading
      const allowed = settings.autoPreprocess
        ? true
        : await confirmDialog(t('writePaperReaderTranslateNeedsPreprocess'))
      if (!allowed) {
        setTranslateNotice({ message: t('writePaperReaderTranslateNoText'), config: false })
        return
      }
      const { preprocessPaper } = await import('../../../write/paper/paper-actions')
      if (!(await preprocessPaper({ workspaceRoot, settings, t, unitDir }))) return
      chars = await readPaperTextChars()
      if (!chars) {
        setTranslateNotice({ message: t('writePaperReaderTranslateNoText'), config: false })
        return
      }
    }
    const confirmed = await confirmDialog(
      t('writePaperReaderTranslateConfirm', {
        chars,
        tokens: Math.ceil(chars / 4)
      })
    )
    if (!confirmed) return
    await executeDocumentTranslate()
  }, [readPaperTextChars, t, unitDir, workspaceRoot, executeDocumentTranslate])

  const cancelDocumentTranslate = useCallback((): void => {
    if (translateRequestRef.current) {
      void window.kunGui?.paperCancel?.({ requestId: translateRequestRef.current })
    }
  }, [])

  const exportAnnotations = useCallback(async (excerpt?: PaperHighlight): Promise<void> => {
    const token = Symbol()
    exportToken.current = token
    setTranslateNotice(null)
    const source = getPaperMarksDraft(workspaceRoot, unitDir)
    let message = t('paperNotesExportFailed')
    try {
      if (source) {
        const { appendPaperNotes } = await import('../../../paper/paper-notes-append')
        const items = excerpt ? [excerpt] : source.items.filter((mark) => !mark.pdfSha256 || mark.pdfSha256 === pdfSha256)
        const result = await appendPaperNotes({ workspaceRoot, unitDir, pdfFile, items, cards: excerpt ? {} : source.cards })
        if (result.ok) message = t(result.appended ? 'writePaperReaderNotesExported' : 'paperNotesNoNew')
      }
    } catch { /* The notes panel retains the draft and details of any write failure. */ }
    if (token === exportToken.current) setTranslateNotice({ message, config: false })
  }, [unitDir, workspaceRoot, pdfFile, pdfSha256, t])

  const openSettings = useCallback((): void => setSettingsOpen(true), [])
  const closeSettings = useCallback((): void => setSettingsOpen(false), [])
  const onSettingsSaved = useCallback((): void => {
    const retry = translateRetryRef.current
    translateRetryRef.current = null
    retry?.()
  }, [])

  return {
    translateNotice,
    settingsOpen,
    openSettings,
    closeSettings,
    onSettingsSaved,
    runDocumentTranslate,
    cancelDocumentTranslate,
    exportAnnotations
  }
}
