import { hasWorkConflict } from '../../write/work-conflicts'
import { WorkDiskConflict } from './project/WorkDiskConflict'
import { WorkAnnotationHost } from './annotations/WorkAnnotationHost'
import { useMemo, useRef, type MutableRefObject, type ReactElement, type RefObject } from 'react'
import type { WriteInlineCompletionSettingsV1 } from '@shared/app-settings'
import type {
  WorkspacePresentationViewReference,
  WorkspacePresentationViewSource
} from '@shared/office-document'
import type { WorkspaceSpreadsheetMutation } from '@shared/workspace-spreadsheet'
import { useTranslation } from 'react-i18next'
import type {
  WriteDocumentSession,
  WorkWhiteboard,
  WritePreviewMode
} from '../../write/write-workspace-store'
import { useWriteWorkspaceStore } from '../../write/write-workspace-store'
import { getWriteRenderSafety } from '../../write/write-render-safety'
import { useMarkdownBookmark } from './use-markdown-bookmark'
import { resolveWriteEditorSurface } from '../../write/write-editor-layout'
import type { WriteRecentEdit } from '../../write/recent-edits'
import type { WriteRichEditorHandle } from '../../write/tiptap/WriteRichEditor'
import type { WriteEditorSelectionState, WriteMarkdownEditorHandle } from './WriteMarkdownEditor'
import { WriteWorkspaceDocumentPane } from './WriteWorkspaceDocumentPane'
import { WorkWhiteboardSurface } from './WorkWhiteboardSurface'
import { WorkWhiteboardUnavailable } from './WorkWhiteboardUnavailable'
import { isMarkdownFile } from './write-workspace-view-utils'
import { boardIdFromWriteTabKey } from '../../write/work-whiteboard'
import { LatexDocumentPane } from './latex/LatexDocumentPane'

type Props = {
  document: WriteDocumentSession | undefined
  whiteboard?: WorkWhiteboard
  requestedPath: string | null
  viewMode: WritePreviewMode
  /** R2.3: 'translated' makes the PDF renderer show the overlay-only mirror. */
  pdfView?: 'translated'
  readOnly?: boolean
  workspaceRoot: string
  workspaceName: string
  workspacePathLabel: string
  workspaceError?: string | null
  inlineCompletion: WriteInlineCompletionSettingsV1
  inlineCompletionApiReady: boolean
  recentEdits: WriteRecentEdit[]
  focused: boolean
  split?: boolean
  focusMode: boolean
  richHandleRef?: MutableRefObject<WriteRichEditorHandle | null>
  markdownHandleRef?: MutableRefObject<WriteMarkdownEditorHandle | null>
  editorPaneRef?: RefObject<HTMLDivElement | null>
  onFocusModeChange: (active: boolean) => void
  onFocus: () => void
  onAskAssistant: (prompt: string) => void
  onOpenWorkspaceFile?: (path: string) => void
  onCreateDraft: () => void
  onCreateWhiteboard?: () => void
  onImportPaper?: () => void
  onPickWorkspace: () => void
  onRefreshWorkspace: () => void
  onContentChange: (content: string) => void
  onDocumentEdit: (edits: WriteRecentEdit[]) => void
  onSelectionChange: (selection: WriteEditorSelectionState) => void
  onSaveShortcut: () => void
  onImagePasteSaved: () => void
  onImagePasteError: (message: string | null) => void
  onPresentationViewChange: (
    view: WorkspacePresentationViewReference | null,
    source: WorkspacePresentationViewSource
  ) => void
  onReviewStateChange: (active: boolean) => void
  onSpreadsheetMutations: (
    path: string,
    mutations: WorkspaceSpreadsheetMutation[],
    unsupportedReason?: string,
    baseFingerprints?: Record<string, string>
  ) => void
  onConvertSpreadsheet: (path: string) => void
  onReloadSpreadsheetConflict: (path: string) => void
  onResolveSpreadsheetConflict: (
    path: string,
    decision: 'keep-local' | 'use-external'
  ) => void
  onboarding?: boolean
  workspaceLoading?: boolean
}

export function WriteEditorGroupContent({
  document,
  whiteboard,
  requestedPath,
  viewMode,
  pdfView,
  readOnly = false,
  workspaceRoot,
  workspaceName,
  workspacePathLabel,
  workspaceError,
  inlineCompletion,
  inlineCompletionApiReady,
  recentEdits,
  focused,
  split = false,
  focusMode,
  richHandleRef,
  markdownHandleRef,
  editorPaneRef,
  onFocusModeChange,
  onFocus,
  onAskAssistant,
  onOpenWorkspaceFile,
  onCreateDraft,
  onCreateWhiteboard,
  onImportPaper,
  onPickWorkspace,
  onRefreshWorkspace,
  onContentChange,
  onDocumentEdit,
  onSelectionChange,
  onSaveShortcut,
  onImagePasteSaved,
  onImagePasteError,
  onPresentationViewChange,
  onReviewStateChange,
  onSpreadsheetMutations,
  onConvertSpreadsheet,
  onReloadSpreadsheetConflict,
  onResolveSpreadsheetConflict,
  onboarding,
  workspaceLoading
}: Props): ReactElement {
  const { t, i18n } = useTranslation('common')
  const annotationPane = useRef<HTMLDivElement | null>(null)
  const localRichRef = useRef<WriteRichEditorHandle | null>(null)
  const localMarkdownRef = useRef<WriteMarkdownEditorHandle | null>(null)
  const localEditorPaneRef = useRef<HTMLDivElement | null>(null)
  const path = document?.path ?? requestedPath
  const kind = document?.kind ?? null
  const content = document?.fileContent ?? ''
  const markdown = kind === 'code'
    ? false
    : path && kind === 'text' ? isMarkdownFile(path) : true
  const renderSafety = getWriteRenderSafety({
    isMarkdown: markdown,
    contentLength: content.length,
    fileSize: document?.fileSize ?? 0,
    truncated: document?.fileTruncated ?? false
  })
  const documentEditorV2 = useWriteWorkspaceStore((s) => s.documentEditorV2)
  const conflict = kind === 'text' && markdown && hasWorkConflict(content)
  const { surface } = resolveWriteEditorSurface({
    path: path ?? '',
    viewMode: conflict ? 'plain' : viewMode,
    contentLength: content.length,
    truncated: document?.fileTruncated ?? false,
    isMarkdown: markdown,
    documentEditorV2
  })
  useMarkdownBookmark(annotationPane, workspaceRoot, kind === 'text' && markdown && path ? path : '', surface)
  const reading = kind === 'text' && markdown && viewMode === 'read'
  const effectiveReadOnly = readOnly || renderSafety.readOnly || reading
  const fileGuardMessage = renderSafety.notice === 'truncated'
    ? t('writeLargeFileTruncated')
    : renderSafety.notice === 'large-file' ? t('writeLargeFileSafeMode') : ''
  const fileGuardDetail = renderSafety.notice === 'large-file' ? t('writeLargeFileSafeModeSub') : ''
  const resolvedEditorPaneRef = editorPaneRef ?? localEditorPaneRef
  const resolvedRichRef = richHandleRef ?? localRichRef
  const resolvedMarkdownRef = markdownHandleRef ?? localMarkdownRef

  const stableRecentEdits = useMemo(() => recentEdits, [recentEdits])

  if (whiteboard) {
    return (
      <div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden" onPointerDown={onFocus}>
        <WorkWhiteboardSurface
          workspaceRoot={whiteboard.workspaceRoot || workspaceRoot}
          boardId={whiteboard.id}
          activeThreadId={whiteboard.threadId}
          writable={focused}
          title={whiteboard.title}
          sourcePath={whiteboard.sourcePath}
          workflowId={whiteboard.workflowId}
          childId={whiteboard.childId}
          phase={whiteboard.phase}
          outputPath={whiteboard.outputPath}
          onActivate={onFocus}
          onRequestAssistant={onAskAssistant}
          onPptProjectionOpenRequested={onFocus}
          onOpenOutput={onOpenWorkspaceFile}
          onError={onImagePasteError}
        />
      </div>
    )
  }

  const unavailableBoardId = boardIdFromWriteTabKey(requestedPath)
  if (unavailableBoardId) {
    return (
      <div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden" onPointerDown={onFocus}>
        <WorkWhiteboardUnavailable boardId={unavailableBoardId} workspaceRoot={workspaceRoot} />
      </div>
    )
  }

  if (kind === 'latex' && path) {
    return <div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden" onPointerDown={onFocus}>
      <LatexDocumentPane workspaceRoot={workspaceRoot} path={path} focused={focused} onSelectionChange={onSelectionChange} onAskAssistant={onAskAssistant} />
    </div>
  }

  const annotationKind = kind === 'text' && markdown ? 'markdown'
    : kind === 'pdf' && !pdfView ? 'pdf'
    : kind === 'office' && document?.officePreview?.viewer === 'word' ? 'word' : null
  return (
    <div ref={annotationPane} data-reading={reading || undefined} data-annotation-split={split || undefined} className={`relative flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden ${annotationKind ? 'work-annotation-pane' : ''}`} onPointerDown={onFocus}>
      {conflict && <div role="status" className="shrink-0 bg-amber-50 px-4 py-2 text-xs text-amber-900 dark:bg-amber-950 dark:text-amber-100">{i18n.language?.startsWith('zh') ? '发现 Git 冲突标记，已切换到源码以保护原文。' : 'Git conflict markers detected. Showing source to preserve the original text.'}</div>}
      {focused && document?.pendingAgentReview && <WorkDiskConflict key={document.path} document={document} root={workspaceRoot} />}
      <WriteWorkspaceDocumentPane
        activeFilePath={path}
        documentEpoch={document?.documentEpoch ?? 0}
        activeFileIsImage={kind === 'image'}
        activeFileIsPdf={kind === 'pdf'}
        activeFileIsOffice={kind === 'office'}
        activeFileIsCode={kind === 'code'}
        activeFileIsText={kind === 'text'}
        pdfView={pdfView}
        fileLoading={Boolean(requestedPath && !document) || document?.fileLoading === true}
        fileContent={content}
        imageDataUrl={document?.imageDataUrl ?? ''}
        imageMimeType={document?.imageMimeType ?? ''}
        pdfDataBase64={document?.pdfDataBase64 ?? ''}
        pdfMimeType={document?.pdfMimeType ?? ''}
        pdfMtimeMs={document?.pdfMtimeMs ?? 0}
        officePreview={document?.officePreview ?? null}
        officeLoading={document?.officeLoading ?? false}
        officeRefreshError={document?.officeRefreshError ?? null}
        officeAgentEditing={document?.officeAgentEditing ?? false}
        spreadsheetMutations={document?.spreadsheetMutations ?? []}
        spreadsheetSourceSha256={document?.spreadsheetSourceSha256 ?? ''}
        spreadsheetCommitRevision={document?.spreadsheetCommitRevision ?? 0}
        spreadsheetUnsupportedReason={document?.spreadsheetUnsupportedReason ?? null}
        spreadsheetSaveError={
          document?.saveStatus === 'error' && !document.spreadsheetConflictPreview
            ? document.fileError
            : null
        }
        spreadsheetConflict={Boolean(document?.spreadsheetConflictPreview)}
        spreadsheetConflictTargets={document?.spreadsheetConflictTargets ?? []}
        fileSize={document?.fileSize ?? 0}
        workspaceRoot={workspaceRoot}
        workspaceName={workspaceName}
        workspacePathLabel={workspacePathLabel}
        workspaceError={workspaceError}
        renderSafety={renderSafety}
        fileGuardMessage={fileGuardMessage}
        fileGuardDetail={fileGuardDetail}
        editorSurface={surface}
        readOnly={effectiveReadOnly}
        richHandleRef={resolvedRichRef}
        markdownHandleRef={resolvedMarkdownRef}
        onMarkdownReviewStateChange={onReviewStateChange}
        focusMode={focused && focusMode}
        onFocusModeChange={onFocusModeChange}
        onboarding={onboarding}
        workspaceLoading={workspaceLoading}
        inlineCompletion={inlineCompletion}
        inlineCompletionApiReady={inlineCompletionApiReady}
        recentEdits={stableRecentEdits}
        focused={focused}
        editorPaneRef={resolvedEditorPaneRef}
        onAskAssistant={onAskAssistant}
        onCreateDraft={onCreateDraft}
        onCreateWhiteboard={onCreateWhiteboard}
        onImportPaper={onImportPaper}
        onPickWorkspace={onPickWorkspace}
        onRefreshWorkspace={onRefreshWorkspace}
        onContentChange={onContentChange}
        onDocumentEdit={onDocumentEdit}
        onSelectionChange={onSelectionChange}
        onSaveShortcut={onSaveShortcut}
        onImagePasteSaved={onImagePasteSaved}
        onImagePasteError={onImagePasteError}
        onPresentationViewChange={onPresentationViewChange}
        onSpreadsheetMutations={path
          ? (mutations, unsupportedReason, baseFingerprints) => onSpreadsheetMutations(
              path, mutations, unsupportedReason, baseFingerprints
            )
          : undefined}
        onConvertSpreadsheet={path ? () => onConvertSpreadsheet(path) : undefined}
        onReloadSpreadsheetConflict={path ? () => onReloadSpreadsheetConflict(path) : undefined}
        onResolveSpreadsheetConflict={path
          ? (decision) => onResolveSpreadsheetConflict(path, decision)
          : undefined}
      />
      {focused && document && path && annotationKind && !document.fileLoading && (
        <WorkAnnotationHost key={JSON.stringify([workspaceRoot, path, surface, document.documentEpoch])}
          workspaceRoot={workspaceRoot} filePath={path} kind={annotationKind}
          markdown={content} sourceVersion={document.officePreview?.sourceSha256 ?? ''}
          pdfData={document.pdfDataBase64} pane={annotationPane} rich={resolvedRichRef} plain={resolvedMarkdownRef}
          readOnly={effectiveReadOnly || annotationKind !== 'markdown'} />
      )}
    </div>
  )
}
