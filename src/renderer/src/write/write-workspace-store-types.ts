import type { WriteRightPanelId, WriteRightPanelState } from './write-right-panel-state'
import type {
  WriteAgentPresetV1,
  WriteInlineCompletionSettingsV1,
  WritePaperModeSettingsV1,
  WritePaperReadingSettingsV1,
  WriteSelectionAssistSettingsV1
} from '@shared/app-settings'
import type { WriteWorkSurface } from './write-surface'
import type { WorkspaceEntry, WorkspaceTextEncoding } from '@shared/workspace-file'
import type {
  WorkspaceOfficePreviewSuccess,
  WorkspacePresentationViewReference
} from '@shared/office-document'
import type { WriteEditorSelectionState } from '../components/write/WriteMarkdownEditor'
import type { WriteQuotedSelection } from './quoted-selection'
import type { WriteRecentEdit } from './recent-edits'
import type { WorkspaceSpreadsheetMutation } from '@shared/workspace-spreadsheet'
import type { CanvasEngine } from '../whiteboard/canvas-engine'

export type WritePreviewMode = 'rich' | 'plain' | 'read'
export type WriteSaveStatus = 'saved' | 'dirty' | 'saving' | 'error'
export type WriteActiveFileKind = 'text' | 'code' | 'image' | 'pdf' | 'office' | 'latex'
export type WriteEditorGroupId = 'primary' | 'secondary'
export type WriteEditorLayoutOrientation = 'single' | 'horizontal' | 'vertical'

export type WriteEditorTab = {
  kind?: 'file'
  path: string
  viewMode: WritePreviewMode
  /**
   * R2.3 side-by-side translation: a same-path tab in the secondary group
   * marked `translated` renders the reader's overlay-only mirror.
   */
  pdfView?: 'translated'
  cursorOffset?: number
  scrollTop?: number
}

export type WriteWhiteboardTab = {
  kind: 'whiteboard'
  boardId: string
  viewMode: 'rich'
}

/**
 * Non-document tabs on the papers surface (plan U4): the paper library plus
 * one discover tab per source. They live in the editor layout like ordinary
 * tabs, persist across restarts, and never own a file.
 */
export type WritePaperResearchState = {
  /** The paper search view shows the Agent research stage instead of direct search. */
  agentTab: boolean
  /** Selected research session (`rs-…`), or null for the "new research" state. */
  sessionId: string | null
}

export type WritePaperViewId =
  | 'library'
  | 'discover:search'
  | 'discover:arxiv'
  | 'discover:feeds'
  | 'discover:venue'

export type WritePaperViewTab = {
  kind: 'paper-view'
  view: WritePaperViewId
  viewMode: 'rich'
}

export type WriteEditorItem = WriteEditorTab | WriteWhiteboardTab | WritePaperViewTab

export type WriteEditorGroup = {
  id: WriteEditorGroupId
  tabs: WriteEditorItem[]
  activePath: string | null
}

export type WorkWhiteboardPhase = 'blank' | 'directions' | 'review' | 'complete'

export type WorkWhiteboard = {
  id: string
  /** The whiteboard's own canonical display title. */
  title: string
  workspaceRoot: string
  threadId: string | null
  /** Ordered Work conversation history; absent on legacy whiteboards. */
  threadIds?: string[]
  sourcePath?: string
  workflowId?: string
  childId?: string
  outputPath?: string
  phase: WorkWhiteboardPhase
  revision: number
  createdAt: string
  updatedAt: string
  /** Renderer for this board. Missing means the legacy Kun canvas. */
  engine?: CanvasEngine
}

export type FindOrCreateExcalidrawWhiteboardResult =
  | { ok: true; board: WorkWhiteboard; created: boolean }
  | {
      ok: false
      code: 'workspace_mismatch' | 'invalid_id' | 'engine_locked' | 'create_failed'
      board?: WorkWhiteboard
    }

export type WriteEditorLayoutV1 = {
  version: 1
  orientation: WriteEditorLayoutOrientation
  ratio: number
  focusedGroupId: WriteEditorGroupId
  groups: WriteEditorGroup[]
}

export type WriteDocumentSession = {
  path: string
  latexTitle?: string
  kind: WriteActiveFileKind
  fileContent: string
  imageDataUrl: string
  imageMimeType: string
  pdfDataBase64: string
  pdfMimeType: string
  pdfMtimeMs: number
  officePreview: WorkspaceOfficePreviewSuccess | null
  officeLoading: boolean
  officeRefreshError: string | null
  officeAgentEditing: boolean
  officeSemanticText: string
  officeSemanticSha256: string
  officeSemanticTruncated: boolean
  spreadsheetMutations: WorkspaceSpreadsheetMutation[]
  spreadsheetMutationBaseFingerprints: Record<string, string>
  spreadsheetUnsupportedReason: string | null
  spreadsheetConflictPreview: WorkspaceOfficePreviewSuccess | null
  spreadsheetConflictTargets: string[]
  spreadsheetConflictBaseFingerprints: Record<string, string>
  spreadsheetCommitRevision: number
  spreadsheetSourceSha256: string
  fileSize: number
  fileTruncated: boolean
  fileError: string | null
  fileLoading: boolean
  saveStatus: WriteSaveStatus
  documentEpoch: number
  contentRevision: number
  persistedContent: string
  fileEncoding?: WorkspaceTextEncoding
  pendingAgentReview: {
    workspaceRoot: string
    filePath: string
    documentEpoch: number
    nextContent: string
  } | null
  reviewActive: boolean
  selection: WriteEditorSelectionState
  quotedSelections: WriteQuotedSelection[]
  recentEdits: WriteRecentEdit[]
}

export type WriteWorkspaceState = {
  defaultWorkspaceRoot: string
  workspaceRoots: string[]
  autoSaveEnabled: boolean
  autoSaveDelayMs: number
  /** S1–S4 gate: unified remark codec + single-view document editor. */
  documentEditorV2: boolean
  inlineCompletion: WriteInlineCompletionSettingsV1
  inlineCompletionApiReady: boolean
  /** Selection toolbar AI assists: quick action prompts + infographic prompt. */
  selectionAssist: WriteSelectionAssistSettingsV1
  /** Named writing-assistant personas for quick switching. */
  agentPresets: WriteAgentPresetV1[]
  /** Paper-reading units: papers dir, interpretation template, preprocessing. */
  paperReading: WritePaperReadingSettingsV1
  /** Paper-mode settings: enabled flag + library list/active library. */
  paperMode: WritePaperModeSettingsV1
  /** Active Work surface: ordinary docs workspace vs the paper workbench. */
  workSurface: WriteWorkSurface
  /** Paper search view: Agent research tab state + the selected research session. */
  paperResearch: WritePaperResearchState
  /** True when the image generation provider is fully configured (enables 生成信息图). */
  imageGenReady: boolean
  /** True when the primary chat provider is configured (enables 生成交互原型). */
  prototypeReady: boolean
  settingsLoading: boolean
  settingsError: string | null
  workspaceRoot: string
  rootDirectory: string
  entriesByDir: Record<string, WorkspaceEntry[]>
  expandedDirs: Set<string>
  loadingDirs: Record<string, boolean>
  treeError: string | null
  documentsByPath: Record<string, WriteDocumentSession>
  whiteboards: Record<string, WorkWhiteboard>
  whiteboardsLoading: boolean
  /** Workspace whose whiteboard index is in memory; null until loaded on demand. */
  whiteboardsLoadedRoot: string | null
  /** Set when the index could not be read, so callers never treat it as empty. */
  whiteboardsLoadError: string | null
  editorLayout: WriteEditorLayoutV1
  presentationViewByGroup: Partial<Record<WriteEditorGroupId, WorkspacePresentationViewReference>>
  activeFilePath: string | null
  activeFileKind: WriteActiveFileKind | null
  activeWhiteboardId: string | null
  fileContent: string
  imageDataUrl: string
  imageMimeType: string
  pdfDataBase64: string
  pdfMimeType: string
  pdfMtimeMs: number
  fileSize: number
  fileTruncated: boolean
  fileError: string | null
  fileLoading: boolean
  saveStatus: WriteSaveStatus
  /** Advances whenever the active document lifecycle changes, including reopening the same path. */
  documentEpoch: number
  /** Advances for each local content mutation within the active document epoch. */
  contentRevision: number
  /** Last content confirmed on disk for the active document epoch. */
  persistedContent: string
  fileEncoding?: WorkspaceTextEncoding
  /** Set when an agent edited the active file and the change awaits red/green review. */
  pendingAgentReview: {
    workspaceRoot: string
    filePath: string
    documentEpoch: number
    nextContent: string
  } | null
  /** True while an inline diff review (agent edit or AI rewrite) is in progress. */
  reviewActive: boolean
  previewMode: WritePreviewMode
  /** Legacy projection: right panel expanded on the assistant tool. */
  assistantOpen: boolean
  writeRightPanel: WriteRightPanelState
  assistantModel: string
  assistantProviderId: string
  /** Active writing-agent persona preset id ('' = none); applied to assistant sends. */
  assistantAgentPresetId: string
  selection: WriteEditorSelectionState
  quotedSelections: WriteQuotedSelection[]
  recentEdits: WriteRecentEdit[]
  loadWriteSettings: (options?: { mobile?: boolean }) => Promise<void>
  setWorkSurface: (surface: WriteWorkSurface) => void
  setPaperResearch: (patch: Partial<WritePaperResearchState>) => void
  selectWriteWorkspace: (workspaceRoot: string) => Promise<void>
  addWriteWorkspace: (workspaceRoot: string) => Promise<void>
  removeWriteWorkspace: (workspaceRoot: string) => Promise<void>
  setInlineCompletionEnabled: (enabled: boolean) => Promise<void>
  initializeWorkspace: (
    workspaceRoot: string,
    options?: { force?: boolean; navigationPrepared?: boolean }
  ) => Promise<void>
  loadDirectory: (workspaceRoot: string, path?: string) => Promise<string | null>
  toggleDirectory: (workspaceRoot: string, path: string) => Promise<void>
  refreshWorkspace: (workspaceRoot: string) => Promise<void>
  openFile: (
    workspaceRoot: string,
    path: string,
    options?: { groupId?: WriteEditorGroupId; viewMode?: WritePreviewMode }
  ) => Promise<void>
  loadWhiteboards: (workspaceRoot: string) => Promise<void>
  /** Reads the whiteboard index once per workspace; false when it cannot be read. */
  ensureWhiteboards: (workspaceRoot: string) => Promise<boolean>
  createWhiteboard: (workspaceRoot: string, options: {
    title: string
    id?: string
    groupId?: WriteEditorGroupId
    sourcePath?: string
    threadId?: string
    workflowId?: string
    childId?: string
    engine?: CanvasEngine
  }) => Promise<WorkWhiteboard | null>
  openWhiteboard: (boardId: string, groupId?: WriteEditorGroupId) => void
  findOrCreatePptWhiteboard: (input: {
    workspaceRoot: string
    threadId: string
    workflowId: string
    title: string
    childId?: string
    sourcePath?: string
  }) => Promise<WorkWhiteboard | null>
  findOrCreateExcalidrawWhiteboard: (input: {
    workspaceRoot: string
    boardId?: string
    title?: string
    threadId?: string
  }) => Promise<FindOrCreateExcalidrawWhiteboardResult>
  renameWhiteboard: (boardId: string, title: string) => Promise<boolean>
  setWhiteboardEngine: (boardId: string, engine: CanvasEngine) => Promise<boolean>
  deleteWhiteboard: (boardId: string) => Promise<boolean>
  bindWhiteboardThread: (boardId: string, threadId: string) => Promise<boolean>
  forgetWhiteboardThread: (threadId: string) => Promise<boolean>
  updateWhiteboardPptState: (boardId: string, patch: {
    phase?: WorkWhiteboardPhase
    outputPath?: string
    childId?: string
    revision?: number
  }) => Promise<boolean>
  openPaperViewTab: (view: WritePaperViewId, groupId?: WriteEditorGroupId) => void
  activateTab: (groupId: WriteEditorGroupId, path: string) => void
  closeTab: (groupId: WriteEditorGroupId, path: string, force?: boolean) => Promise<boolean>
  moveTab: (path: string, fromGroupId: WriteEditorGroupId, toGroupId: WriteEditorGroupId, index?: number) => void
  focusEditorGroup: (groupId: WriteEditorGroupId) => void
  splitEditorGroup: (orientation: Exclude<WriteEditorLayoutOrientation, 'single'>, path?: string) => void
  closeEditorGroup: (groupId: WriteEditorGroupId) => void
  setTabViewMode: (groupId: WriteEditorGroupId, path: string, mode: WritePreviewMode) => void
  /** R2.3: mark/unmark a file tab as the read-only translated mirror. */
  setTabPdfView: (groupId: WriteEditorGroupId, path: string, pdfView?: 'translated') => void
  setSplitOrientation: (orientation: Exclude<WriteEditorLayoutOrientation, 'single'>) => void
  setSplitRatio: (ratio: number) => void
  setPresentationViewForGroup: (
    groupId: WriteEditorGroupId,
    view: WorkspacePresentationViewReference
  ) => void
  clearPresentationViewForGroup: (
    groupId: WriteEditorGroupId,
    source: Pick<WorkspacePresentationViewReference, 'path' | 'sourceSha256'>
  ) => void
  setDocumentContent: (path: string, content: string) => void
  setSpreadsheetMutations: (
    path: string,
    mutations: WorkspaceSpreadsheetMutation[],
    unsupportedReason?: string | null,
    baseFingerprints?: Record<string, string>
  ) => void
  convertSpreadsheet: (workspaceRoot: string, path: string) => Promise<string | null>
  reloadSpreadsheetConflict: (path: string) => void
  resolveSpreadsheetConflict: (
    path: string,
    decision: 'keep-local' | 'use-external'
  ) => void
  reopenDocumentWithEncoding: (workspaceRoot: string, path: string, encoding: WorkspaceTextEncoding) => Promise<boolean>
  saveDocument: (
    workspaceRoot: string,
    path: string,
    options?: { resolveExternalConflict?: 'keep-local'; convertToUtf8?: boolean }
  ) => Promise<boolean>
  saveAllDocuments: (workspaceRoot: string) => Promise<boolean>
  setFileContent: (content: string) => void
  syncActiveFileFromDisk: (
    workspaceRoot: string,
    options?: {
      path?: string
      content?: string
      encoding?: WorkspaceTextEncoding
      size?: number
      truncated?: boolean
      message?: string
      animate?: boolean
      force?: boolean
      /** When true, surface the change as a red/green diff review instead of applying it. */
      reviewAsDiff?: boolean
    }
  ) => Promise<boolean>
  syncActiveImageFromDisk: (workspaceRoot: string, path?: string) => Promise<boolean>
  flushSave: (
    workspaceRoot: string,
    options?: { resolveExternalConflict?: 'keep-local' }
  ) => Promise<boolean>
  createFile: (workspaceRoot: string, path: string, content?: string) => Promise<string | null>
  createDirectory: (workspaceRoot: string, path: string) => Promise<string | null>
  renameEntry: (workspaceRoot: string, path: string, newName: string) => Promise<string | null>
  deleteEntry: (workspaceRoot: string, path: string) => Promise<boolean>
  setFileError: (message: string | null) => void
  setPreviewMode: (mode: WritePreviewMode) => void
  setAssistantOpen: (open: boolean) => void
  openWriteRightPanel: (id: WriteRightPanelId) => void
  toggleWriteRightPanel: (id: WriteRightPanelId) => void
  setWriteRightPanelState: (state: WriteRightPanelState) => void
  setAssistantModel: (model: string, providerId?: string) => void
  setAssistantAgentPresetId: (id: string) => void
  setSelection: (selection: WriteEditorSelectionState) => void
  setReviewActive: (active: boolean) => void
  clearPendingAgentReview: () => void
  recordRecentEdits: (edits: WriteRecentEdit[]) => void
  quoteCurrentSelection: (workspaceRoot: string) => void
  removeQuotedSelection: (id: string) => void
  clearQuotedSelections: () => void
  resetWorkspace: () => void
}

export type WriteWorkspaceSet = (
  partial: Partial<WriteWorkspaceState> | ((state: WriteWorkspaceState) => Partial<WriteWorkspaceState>)
) => void

export type WriteWorkspaceGet = () => WriteWorkspaceState
