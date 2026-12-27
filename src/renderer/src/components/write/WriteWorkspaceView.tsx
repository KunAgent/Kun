import { hasWorkConflict } from '../../write/work-conflicts'
import { copyTextWithFeedback } from '../../lib/copy-text-with-feedback'
import { useAnnotationReviewOwner } from '../../write/annotations/annotation-review-owner'
import { annotateWorkSelection, annotationDocumentKey } from '../../write/annotations/selection-target'
import { clearAbandonedSelectionReview } from '../../write/selection-review-state'
import { useFrozenSelection } from './selection-menu/use-frozen-selection'
import { useSelectionEdit } from './selection-menu/use-selection-edit'
import { SelectionEditLayer } from './selection-menu/SelectionEditLayer'
import { WriteExportToast } from './WriteExportToast'
import { useCallback, useEffect, useMemo, useRef, useState, type ReactElement } from 'react'
import { useShallow } from 'zustand/react/shallow'
import { saveWorkDocumentExplicitly } from '../../product-analytics/work'
import { useTranslation } from 'react-i18next'
import type { WriteExportFormat } from '@shared/write-export'
import { useChatStore } from '../../store/chat-store'
import {
  useWriteWorkspaceStore,
  writeBasenameFromPath,
  writeRelativeToWorkspace
} from '../../write/write-workspace-store'
import { getWriteRenderSafety } from '../../write/write-render-safety'
import { resolveWriteEditorSurface } from '../../write/write-editor-layout'
import { resolveWriteQuickActions } from '../../write/quick-actions'
import type { WriteRichEditorHandle } from '../../write/tiptap/WriteRichEditor'
import { useWriteWorkspaceLifecycle } from './use-write-workspace-lifecycle'
import { WriteWorkspaceEmptyState } from './WriteWorkspaceEmptyState'
import { WorkReadingModes } from './WorkReadingModes'
import { WriteWorkspaceToolbar } from './WriteWorkspaceToolbar'
import { WriteFormatToolbar } from './WriteFormatToolbar'
import { WriteDocumentStatusBar } from './WriteDocumentStatusBar'
import { WriteInlineAgent } from './WriteInlineAgent'
import { resolveWriteAgentPreset } from '../../write/agent-presets'
import type { WriteMarkdownEditorHandle } from './WriteMarkdownEditor'
import type { WriteDocumentReviewHandle } from './write-document-editor-handle'
import {
  WRITE_RICH_CLIPBOARD_ACTION,
  formatSaveLabel,
  isInlineCompletionToggleShortcut,
  inlineAgentPosition,
  isMarkdownFile,
  computeWriteDocumentStatsCached,
  type WriteDocumentStats,
  type WriteNotice
} from './write-workspace-view-utils'
import { isPresentationMarkdownPath } from '../../write/write-presentation'
import {
  isWriteFocusModeFormControl,
  writeFocusModeFloatingLayerClassName,
  writeFocusModeShellClassName
} from '../../write/write-focus-mode'
import {
  getWriteOnboardingDecision,
  readWriteOnboardingComplete,
  writeWriteOnboardingComplete
} from '../../write/write-onboarding'
import type { WorkEditorSubmit } from '../../write/work-session-actions'
import { createWriteWorkspaceInlineActions } from './write-workspace-inline-actions'
import { createWriteWorkspaceFileActions } from './write-workspace-file-actions'
import { useWriteWorkspaceViewEffects } from './use-write-workspace-view-effects'
import { WriteEditorGroups } from './WriteEditorGroups'
import { useWriteEditorGroupFileWatches } from './use-write-editor-group-file-watches'
import { shouldShowWriteInlineAgent } from './write-inline-agent-visibility'
import { usePaperSurfaceSlots } from './use-paper-surface-slots'

type Props = {
  leftSidebarCollapsed: boolean; onToggleLeftSidebar: () => void
  input: string; setInput: (value: string) => void
  onSubmitPrompt?: WorkEditorSubmit
  onOpenAgentSettings?: () => void
}

export function WriteWorkspaceView({
  leftSidebarCollapsed,
  onToggleLeftSidebar,
  input,
  setInput,
  onSubmitPrompt,
  onOpenAgentSettings
}: Props): ReactElement {
  const { t } = useTranslation('common')
  const busy = useChatStore((s) => s.busy)
  // Field-level subscription: this view must follow fileContent, but it should
  // not re-render for sidebar-only state such as the directory tree or quoted
  // selections.
  const {
    defaultWorkspaceRoot,
    workspaceRoots,
    settingsLoading,
    settingsError,
    workspaceRoot,
    editorLayout,
    activeFilePath,
    activeFileKind,
    autoSaveEnabled,
    autoSaveDelayMs,
    documentEditorV2,
    rootDirectory,
    entriesByDir,
    loadingDirs,
    treeError,
    inlineCompletion,
    inlineCompletionApiReady,
    selectionAssist,
    paperReading,
    imageGenReady,
    contentRevision,
    fileContent,
    fileSize,
    fileTruncated,
    fileError,
    fileLoading,
    saveStatus,
    previewMode,
    selection: liveSelection,
    recentEdits,
    loadWriteSettings,
    setInlineCompletionEnabled,
    addWriteWorkspace,
    setFileContent,
    syncActiveFileFromDisk,
    syncActiveImageFromDisk,
    flushSave,
    createFile,
    refreshWorkspace,
    setFileError,
    setPreviewMode,
    setAssistantOpen,
    setSelection,
    recordRecentEdits,
    quoteCurrentSelection,
    agentPresets,
    assistantAgentPresetId,
    setAssistantAgentPresetId,
    pendingAgentReview,
    clearPendingAgentReview,
    reviewActive,
    setReviewActive,
    saveAllDocuments
  } = useWriteWorkspaceStore(
    useShallow((s) => ({
      defaultWorkspaceRoot: s.defaultWorkspaceRoot,
      workspaceRoots: s.workspaceRoots,
      settingsLoading: s.settingsLoading,
      settingsError: s.settingsError,
      workspaceRoot: s.workspaceRoot,
      editorLayout: s.editorLayout,
      activeFilePath: s.activeFilePath,
      activeFileKind: s.activeFileKind,
      autoSaveEnabled: s.autoSaveEnabled,
      autoSaveDelayMs: s.autoSaveDelayMs,
      documentEditorV2: s.documentEditorV2,
      rootDirectory: s.rootDirectory,
      entriesByDir: s.entriesByDir,
      loadingDirs: s.loadingDirs,
      treeError: s.treeError,
      inlineCompletion: s.inlineCompletion,
      inlineCompletionApiReady: s.inlineCompletionApiReady,
      selectionAssist: s.selectionAssist,
      paperReading: s.paperReading,
      agentPresets: s.agentPresets,
      assistantAgentPresetId: s.assistantAgentPresetId,
      setAssistantAgentPresetId: s.setAssistantAgentPresetId,
      pendingAgentReview: s.pendingAgentReview,
      clearPendingAgentReview: s.clearPendingAgentReview,
      reviewActive: s.reviewActive,
      setReviewActive: s.setReviewActive,
      imageGenReady: s.imageGenReady,
      contentRevision: s.contentRevision,
      fileContent: s.fileContent,
      fileSize: s.fileSize,
      fileTruncated: s.fileTruncated,
      fileError: s.fileError,
      fileLoading: s.fileLoading,
      saveStatus: s.saveStatus,
      previewMode: s.previewMode,
      selection: s.selection,
      recentEdits: s.recentEdits,
      loadWriteSettings: s.loadWriteSettings,
      setInlineCompletionEnabled: s.setInlineCompletionEnabled,
      addWriteWorkspace: s.addWriteWorkspace,
      setFileContent: s.setFileContent,
      syncActiveFileFromDisk: s.syncActiveFileFromDisk,
      syncActiveImageFromDisk: s.syncActiveImageFromDisk,
      flushSave: s.flushSave,
      createFile: s.createFile,
      refreshWorkspace: s.refreshWorkspace,
      setFileError: s.setFileError,
      setPreviewMode: s.setPreviewMode,
      setAssistantOpen: s.setAssistantOpen,
      setSelection: s.setSelection,
      recordRecentEdits: s.recordRecentEdits,
      quoteCurrentSelection: s.quoteCurrentSelection,
      saveAllDocuments: s.saveAllDocuments
    }))
  )
  const saveTimerRef = useRef<number | null>(null)
  const exportMenuRef = useRef<HTMLDivElement | null>(null)
  const editorPaneRef = useRef<HTMLDivElement | null>(null)
  const exportNoticeTimerRef = useRef<number | null>(null)
  const richHandleRef = useRef<WriteRichEditorHandle | null>(null)
  const markdownHandleRef = useRef<WriteMarkdownEditorHandle | null>(null)
  // Unified diff-review surface: whichever editor is mounted answers
  // review calls; only one handle is non-null at a time.
  const documentHandleRef = useRef<WriteDocumentReviewHandle | null>(null)
  Object.defineProperty(documentHandleRef, 'current', {
    configurable: true,
    get: () => richHandleRef.current ?? markdownHandleRef.current,
    set: () => {}
  })
  const [pointerSelecting, setPointerSelecting] = useState(false)
  const resolvedAgentPresets = agentPresets.map((preset) => resolveWriteAgentPreset(preset))
  const [exportMenuOpen, setExportMenuOpen] = useState(false)
  const [documentFocusMode, setDocumentFocusMode] = useState(false)
  const [exportingFormat, setExportingFormat] = useState<WriteExportFormat | typeof WRITE_RICH_CLIPBOARD_ACTION | null>(null)
  const [exportNotice, setExportNotice] = useState<WriteNotice | null>(null)
  const [presentationInFlight, setPresentationInFlight] = useState(false)
  const [xArticleImageCount, setXArticleImageCount] = useState(0)
  const [xArticleImageIndex, setXArticleImageIndex] = useState(0)
  const [onboardingComplete, setOnboardingComplete] = useState(readWriteOnboardingComplete)
  const workspaceReady = workspaceRoot.trim().length > 0
  const activeFileIsImage = activeFileKind === 'image'
  const activeFileIsPdf = activeFileKind === 'pdf'
  const activeFileIsOffice = activeFileKind === 'office'
  const activeFileIsCode = activeFileKind === 'code'
  const activeFileIsText = activeFileKind === 'text'
  const activeOfficeSourceFormat = useWriteWorkspaceStore((state) => (
    state.activeFilePath
      ? state.documentsByPath[state.activeFilePath.replace(/\\/g, '/')]?.officePreview?.sourceFormat ?? null
      : null
  ))
  const activeFileIsEditableSpreadsheet = activeFileIsOffice && activeOfficeSourceFormat === 'xlsx'
  const isMarkdown = activeFileIsCode
    ? false
    : activeFilePath && activeFileIsText ? isMarkdownFile(activeFilePath) : true
  const isPresentationSource = activeFileIsText && isPresentationMarkdownPath(activeFilePath)
  const renderSafety = getWriteRenderSafety({
    isMarkdown,
    contentLength: fileContent.length,
    fileSize,
    truncated: fileTruncated
  })
  // Single-view surface decision: the document editor handles
  // markdown up to the safety cap; everything else renders plain text.
  const conflict = activeFileIsText && isMarkdown && hasWorkConflict(fileContent)
  const { surface: editorSurface } = resolveWriteEditorSurface({
    path: activeFilePath ?? '',
    viewMode: conflict ? 'plain' : previewMode,
    contentLength: fileContent.length,
    truncated: fileTruncated,
    isMarkdown,
    documentEditorV2
  })
  const richModeActive = editorSurface === 'document' && activeFileIsText
  const reading = activeFileIsText && isMarkdown && previewMode === 'read'
  const editorReadOnly = reading || renderSafety.readOnly
  const canRenderMarkdown = !conflict && resolveWriteEditorSurface({
    path: activeFilePath ?? '', viewMode: 'rich', contentLength: fileContent.length,
    truncated: fileTruncated, isMarkdown, documentEditorV2
  }).surface === 'document'
  useEffect(() => { setDocumentFocusMode(false) }, [workspaceRoot, activeFilePath, editorLayout.focusedGroupId])
  const toggleInlineCompletion = useCallback((): void => {
    const writeState = useWriteWorkspaceStore.getState()
    void writeState.setInlineCompletionEnabled(!writeState.inlineCompletion.enabled)
  }, [])

  useEffect(() => {
    setXArticleImageCount(0)
    setXArticleImageIndex(0)
  }, [activeFilePath])

  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent): void => {
      if (
        !activeFileIsText ||
        editorReadOnly ||
        isWriteFocusModeFormControl(event.target) ||
        !isInlineCompletionToggleShortcut(event)
      ) return
      event.preventDefault()
      toggleInlineCompletion()
    }
    window.addEventListener('keydown', handleKeyDown)
    return () => window.removeEventListener('keydown', handleKeyDown)
  }, [activeFileIsText, editorReadOnly, toggleInlineCompletion])
  const saveLabel = activeFileIsImage
    ? t('writeImagePreview')
    : activeFileIsPdf ? t('writePdfPreview')
    : activeFileIsOffice
      ? activeFileIsEditableSpreadsheet ? formatSaveLabel(saveStatus, t) : t('writeOfficePreview')
    : editorReadOnly ? t('writeReadOnly') : formatSaveLabel(saveStatus, t)
  // Only surface the toolbar once the selection gesture settles: while the
  // pointer is down (dragging to select) it stays hidden to avoid flicker.
  const documentEpoch = useWriteWorkspaceStore((state) => state.documentEpoch)
  const documentKey = `${workspaceRoot}:${activeFilePath}:${documentEpoch}:${previewMode}`
  const frozen = useFrozenSelection(liveSelection, documentKey)
  const selection = frozen.selection
  const selectionEdit = useSelectionEdit({ documentKey, filePath: activeFilePath ?? '', workspaceRoot,
    fileContent, selection, readOnly: !activeFileIsText || !isMarkdown || editorReadOnly,
    model: inlineCompletion.model, recentEdits,
    getHandle: () => documentHandleRef.current,
    getEditContent: () => richHandleRef.current?.getProjectionText() ?? useWriteWorkspaceStore.getState().fileContent,
    setSelection, setError: setFileError, recordEdits: recordRecentEdits,
    onReviewInvalidated: () => { if (activeFilePath) clearAbandonedSelectionReview(activeFilePath) },
    toChat: (instruction, snapshot) => submitInlineAgent(instruction, snapshot)
  })
  const selectionAction = !selectionEdit.session && !reviewActive && !frozen.dismissed && shouldShowWriteInlineAgent(selection, pointerSelecting)
    ? inlineAgentPosition(selection)
    : null
  const activeFileLabel = activeFilePath
    ? writeRelativeToWorkspace(workspaceRoot, activeFilePath)
    : t('writeNoFileOpen')
  const activeFileName = activeFilePath ? writeBasenameFromPath(activeFilePath) : t('writeStudio')
  // Word counts must not re-parse the document on every keystroke: while the
  // rich editor is active it answers from its own document, and everything
  // else computes at idle time with a single-entry content cache.
  const [documentStats, setDocumentStats] = useState<WriteDocumentStats | null>(null)
  useEffect(() => {
    if (!activeFileIsText) {
      setDocumentStats(null)
      return
    }
    let cancelled = false
    const compute = (): void => {
      if (cancelled) return
      const fromEditor = richModeActive ? richHandleRef.current?.getDocumentStats() ?? null : null
      setDocumentStats(fromEditor ?? computeWriteDocumentStatsCached(fileContent, isMarkdown))
    }
    if (typeof window.requestIdleCallback === 'function') {
      const id = window.requestIdleCallback(compute, { timeout: 400 })
      return () => {
        cancelled = true
        window.cancelIdleCallback(id)
      }
    }
    const id = window.setTimeout(compute, 0)
    return () => {
      cancelled = true
      window.clearTimeout(id)
    }
  }, [activeFileIsText, fileContent, isMarkdown, richModeActive])
  const documentStatsLabel = documentStats
    ? t('writeDocumentStats', {
        words: documentStats.wordCount,
        characters: documentStats.characterCount,
        minutes: Math.max(1, Math.ceil(documentStats.wordCount / 200))
      })
    : null
  const workspacePathLabel = rootDirectory || workspaceRoot
  const workspaceName = workspacePathLabel ? writeBasenameFromPath(workspacePathLabel) : t('writeWorkspace')
  const onboardingDecision = useMemo(() => getWriteOnboardingDecision({
    persistedComplete: onboardingComplete,
    settingsLoading,
    defaultWorkspaceRoot,
    workspaceRoots,
    workspaceRoot,
    rootDirectory,
    entriesByDir,
    loadingDirs,
    activeFilePath
  }), [
    activeFilePath,
    defaultWorkspaceRoot,
    entriesByDir,
    loadingDirs,
    onboardingComplete,
    rootDirectory,
    settingsLoading,
    workspaceRoot,
    workspaceRoots
  ])
  const exportInFlight = exportingFormat !== null
  const presentationEnabled = Boolean(
    workspaceReady &&
    activeFilePath &&
    isPresentationSource &&
    !fileLoading &&
    !fileTruncated &&
    !editorReadOnly &&
    !reviewActive &&
    !busy
  )

  const annotationReview = useAnnotationReviewOwner((s) => s.key === annotationDocumentKey(workspaceRoot, activeFilePath ?? ''))
  useWriteWorkspaceLifecycle({
    workspaceRoot,
    activeFilePath,
    activeFileIsText,
    activeFileIsImage,
    autoSaveEnabled,
    autoSaveDelayMs,
    fileContent,
    saveStatus,
    workspaceReady,
    // Reading is a view preference, not a reason to cancel an existing draft save.
    readOnly: renderSafety.readOnly,
    reviewActive,
    pendingAgentReview,
    reviewSurfaceKey: previewMode,
    selectionEditActive: Boolean(selectionEdit.session) || annotationReview,
    saveTimerRef,
    documentHandleRef,
    flushSave,
    syncActiveFileFromDisk,
    syncActiveImageFromDisk,
    setFileContent,
    setFileError,
    clearPendingAgentReview,
    setReviewActive
  })
  useWriteEditorGroupFileWatches({ workspaceRoot, editorLayout })

  const { paperBar, inPaperUnit, openPaperImport } = usePaperSurfaceSlots({
    workspaceRoot,
    paperReading,
    activeFilePath,
    input,
    setInput,
    onSubmitPrompt,
    t
  })

  useEffect(() => {
    const handleBeforeUnload = (event: BeforeUnloadEvent): void => {
      const state = useWriteWorkspaceStore.getState()
      const hasDirtyDocuments = Object.values(state.documentsByPath).some(
        (document) => (
          document.kind === 'text' || document.kind === 'latex' ||
          (document.kind === 'office' && document.officePreview?.sourceFormat === 'xlsx')
        ) && document.saveStatus !== 'saved'
      )
      if (!hasDirtyDocuments) return
      if (state.autoSaveEnabled) void saveAllDocuments(workspaceRoot)
      event.preventDefault()
      event.returnValue = ''
    }
    window.addEventListener('beforeunload', handleBeforeUnload)
    return () => window.removeEventListener('beforeunload', handleBeforeUnload)
  }, [saveAllDocuments, workspaceRoot])

  const showExportNotice = (notice: WriteNotice): void => {
    setExportNotice(notice)
  }

  const completeOnboarding = useCallback((): void => {
    writeWriteOnboardingComplete()
    setOnboardingComplete(true)
  }, [])

  const setAssistantPrompt = (prompt: string): void => {
    setAssistantOpen(true)
    setInput(input.trim() ? `${input.trim()}\n\n${prompt}` : prompt)
  }
  const {
    applyBlockType,
    applyInlineFormat,
    generateInfographic,
    quoteSelectionToAssistant,
    runQuickAction,
    submitInlineEdit,
    submitInlineAgent
  } = createWriteWorkspaceInlineActions({
    t,
    startSelectionEdit: selectionEdit.start,
    workspaceReady,
    workspaceRoot,
    activeFilePath,
    documentEpoch,
    contentRevision,
    renderReadOnly: editorReadOnly,
    richModeActive,
    selection,
    input,
    setInput,
    onSubmitPrompt: onSubmitPrompt && ((value, quote) => {
      setDocumentFocusMode(false)
      onSubmitPrompt(value, quote)
    }),
    richHandleRef,
    markdownHandleRef,
    setAssistantOpen,
    setFileContent,
    setFileError,
    setSelection,
    quoteCurrentSelection: (root) => {
      setDocumentFocusMode(false)
      quoteCurrentSelection(root)
    },
    showExportNotice
  })

  const {
    copyCurrentFileAsRichText,
    copyCurrentFileAsXArticle,
    copyCurrentFileAsXArticleImage,
    createDraftFile,
    exportCurrentFile,
    generatePresentation,
    pickWriteWorkspace
  } = createWriteWorkspaceFileActions({
    t,
    workspaceReady,
    workspaceRoot,
    rootDirectory,
    activeFilePath,
    activeFileIsText,
    fileContent,
    presentationEnabled,
    presentationInFlight,
    input,
    setInput,
    onSubmitPrompt,
    saveTimerRef,
    addWriteWorkspace,
    createFile,
    flushSave,
    setAssistantOpen,
    setFileError,
    completeOnboarding,
    showExportNotice,
    setExportMenuOpen,
    setExportingFormat,
    setPresentationInFlight,
    xArticleImageIndex,
    setXArticleImageState: ({ count, index }) => {
      setXArticleImageCount(count)
      setXArticleImageIndex(index)
    }
  })



  useWriteWorkspaceViewEffects({
    loadWriteSettings,
    onboardingComplete,
    onboardingDecision,
    completeOnboarding,
    activeFilePath,
    previewMode,
    editorPaneRef,
    exportMenuRef,
    exportNoticeTimerRef,
    exportMenuOpen,
    exportNotice,
    setExportMenuOpen,
    setPointerSelecting,
    setExportNotice
  })

  if (!workspaceReady) {
    return (
      <WriteWorkspaceEmptyState
        error={settingsError ?? treeError ?? fileError}
        onPickWorkspace={() => void pickWriteWorkspace()}
      />
    )
  }

  // Edit-mode quick actions rewrite the document, so drop them on read-only
  // files; chat-mode actions (which only quote into the sidebar) still apply.
  const inlineQuickActions = resolveWriteQuickActions(selectionAssist.quickActions, t)
    .filter((quickAction) => (
      quickAction.mode !== 'edit' || activeFileIsOffice || (activeFileIsText && isMarkdown && !editorReadOnly)
    ))
    .map((quickAction) => activeFileIsOffice
      ? { ...quickAction, mode: 'chat' as const }
      : quickAction)


  const saveNow = (): void => {
    if (saveTimerRef.current) window.clearTimeout(saveTimerRef.current)
    void saveWorkDocumentExplicitly(() => flushSave(workspaceRoot))
  }
  const focusedStatusBar = activeFileIsText ? (
    <WriteDocumentStatusBar documentStatsLabel={documentStatsLabel} saveLabel={saveLabel} saveStatus={saveStatus}
      readOnly={editorReadOnly} reviewActive={reviewActive} onSave={saveNow} />
  ) : null
  // A paper's PDF owns its chrome: the reader's floating capsules replace the
  // 52px file toolbar; unit actions live in the info drawer.
  const hidePaperReaderChrome = activeFileIsPdf && inPaperUnit
  const focusedToolbar = hidePaperReaderChrome || documentFocusMode ? null : (
    <WriteWorkspaceToolbar
        embedded
        showSidebarToggle={false}
        activeFileIsImage={activeFileIsImage}
        activeFileIsPdf={activeFileIsPdf}
        activeFileIsOffice={activeFileIsOffice}
        activeFileIsEditableSpreadsheet={activeFileIsEditableSpreadsheet}
        activeFileIsCode={activeFileIsCode}
        activeFileIsText={activeFileIsText}
        activeFileLabel={activeFileLabel}
        activeFileName={activeFileName}
        activeFilePath={activeFilePath ?? ''}
        reading={reading}
        onEnterFocus={() => setDocumentFocusMode(true)}
        readingModes={activeFileIsText && isMarkdown && !renderSafety.readOnly ? (
          <WorkReadingModes mode={reading ? 'read' : richModeActive ? 'rich' : 'plain'}
            disabled={Boolean(fileLoading || reviewActive || pendingAgentReview || annotationReview || selectionEdit.session)}
            canRender={canRenderMarkdown} onChange={setPreviewMode} />
        ) : null}
        formatToolbar={richModeActive && !reading
          ? <WriteFormatToolbar richHandleRef={richHandleRef} disabled={editorReadOnly || reviewActive} />
          : null}
        onOpenFind={richModeActive ? () => richHandleRef.current?.openFind() : null}
        inlineCompletionEnabled={inlineCompletion.enabled}
        exportInFlight={exportInFlight}
        exportMenuOpen={exportMenuOpen}
        exportMenuRef={exportMenuRef}
        leftSidebarCollapsed={leftSidebarCollapsed}
        isMarkdown={isMarkdown}
        surfacePlain={editorSurface === 'plain'}
        onToggleSurface={() => setPreviewMode(editorSurface === 'plain' ? 'rich' : 'plain')}
        presentationEnabled={presentationEnabled}
        presentationInFlight={presentationInFlight}
        readOnly={editorReadOnly}
        saveLabel={saveLabel}
        saveStatus={saveStatus}
        setExportMenuOpen={setExportMenuOpen}
        onCopyRichText={() => void copyCurrentFileAsRichText()}
        onCopyMarkdown={
          activeFileIsText && isMarkdown
            ? () => void copyTextWithFeedback(fileContent, t)
            : null
        }
        onCopyXArticle={() => void copyCurrentFileAsXArticle()}
        onCopyXArticleImage={() => void copyCurrentFileAsXArticleImage()}
        xArticleImageCount={xArticleImageCount}
        xArticleImageIndex={xArticleImageIndex}
        onExportFile={(format) => void exportCurrentFile(format)}
        onGeneratePresentation={() => void generatePresentation()}
        onSave={saveNow}
        onToggleInlineCompletion={toggleInlineCompletion}
        onToggleLeftSidebar={onToggleLeftSidebar}
      />
  )

  return (
    <div className={`write-workspace-view ds-no-drag flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden ${documentFocusMode ? 'is-focus-mode' : ''}`}>
      <div className={`min-h-0 min-w-0 flex-1 overflow-hidden ${writeFocusModeShellClassName(documentFocusMode)}`}>
        <WriteEditorGroups
          workspaceName={workspaceName}
          workspacePathLabel={workspacePathLabel}
          workspaceError={settingsError ?? treeError}
          inlineCompletion={inlineCompletion}
          inlineCompletionApiReady={inlineCompletionApiReady}
          leftSidebarCollapsed={leftSidebarCollapsed}
          onToggleLeftSidebar={onToggleLeftSidebar}
          focusMode={documentFocusMode}
          onFocusModeChange={setDocumentFocusMode}
          richHandleRef={richHandleRef}
          markdownHandleRef={markdownHandleRef}
          editorPaneRef={editorPaneRef}
          focusedToolbar={focusedToolbar}
          focusedStatusBar={focusedStatusBar}
          paperBar={paperBar}
          onboardingDecision={onboardingDecision}
          onAskAssistant={setAssistantPrompt}
          onCreateDraft={() => void createDraftFile()}
          onImportPaper={openPaperImport}
          onPickWorkspace={() => void pickWriteWorkspace()}
        />
      </div>
      {selectionAction && activeFilePath && !hidePaperReaderChrome && (activeFileIsText || activeFileIsPdf || activeFileIsOffice) ? (
        <WriteInlineAgent
          action={selectionAction}
          key={documentKey}
          richMode={richModeActive}
          activeFormats={selection.activeFormats}
          editEnabled={activeFileIsText && isMarkdown && !editorReadOnly}
          readOnlyNote={!activeFileIsOffice && inlineQuickActions.length < resolveWriteQuickActions(selectionAssist.quickActions, t).length}
          onAskEdit={(instruction) => { void submitInlineEdit(instruction) }}
          onAskChat={submitInlineAgent}
          onFreezeSelection={frozen.freeze}
          onReleaseSelection={frozen.release}
          onRestoreSelection={() => { if (selection.ranges[0]) documentHandleRef.current?.restoreSelection(selection.ranges[0]) }}
          onDismiss={frozen.dismiss}
          preferAbove={activeFileIsPdf || activeFileIsOffice}
          pdfText={activeFileIsPdf && selection.sourceKind === 'pdf' ? selection.text.trim() : undefined}
          readingText={activeFileIsText && isMarkdown && !selection.selectedImage ? selection.text.trim() : undefined}
          readingActions={reading || activeFileIsPdf}
          onHighlight={((activeFileIsText && isMarkdown) || activeFileIsPdf) && selection.text.trim()
            ? () => {
              if (annotateWorkSelection(workspaceRoot, activeFilePath, selection, 'highlight')) frozen.dismiss()
              else setFileError(t('writeAnnotationSourceChanged'))
            } : undefined}
          formattingEnabled={activeFileIsText && isMarkdown && !editorReadOnly}
          onApplyFormat={applyInlineFormat}
          blockType={selection.blockType}
          onSetBlockType={applyBlockType}
          quickActions={inlineQuickActions}
          onQuickAction={runQuickAction}
          onAnnotate={(activeFileIsText && isMarkdown || activeFileIsPdf || selection.sourceKind === 'word')
            ? () => {
              if (annotateWorkSelection(workspaceRoot, activeFilePath, selection)) frozen.dismiss()
              else setFileError(t('writeAnnotationSourceChanged'))
            } : undefined}
          onQuoteSelection={quoteSelectionToAssistant}
          agentPresets={resolvedAgentPresets}
          activeAgentId={assistantAgentPresetId}
          onSelectAgent={setAssistantAgentPresetId}
          onOpenAgentSettings={onOpenAgentSettings}
          infographicEnabled={activeFileIsText && imageGenReady && isMarkdown && !editorReadOnly}
          onGenerateInfographic={generateInfographic}
          focusMode={documentFocusMode}
        />
      ) : null}

      <SelectionEditLayer controller={selectionEdit} focusMode={documentFocusMode} />
      {fileError && !pendingAgentReview ? (
        <div className={`pointer-events-none fixed bottom-5 left-1/2 -translate-x-1/2 rounded-full border border-red-200/70 bg-red-50/92 px-4 py-2 text-[13px] text-red-700 shadow-[0_14px_32px_rgba(20,47,95,0.12)] dark:border-red-900/60 dark:bg-red-950/84 dark:text-red-200 ${writeFocusModeFloatingLayerClassName(documentFocusMode, 'z-40')}`}>
          {fileError}
        </div>
      ) : null}
      <WriteExportToast notice={exportNotice} onDismiss={() => setExportNotice(null)} />
    </div>
  )
}
