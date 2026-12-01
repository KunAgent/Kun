/**
 * Production wiring for the approved desktop Daily Notes shell and the approved
 * compact toolbar. Import this from the notebook view; it owns organization,
 * task batch, window mode and cloud feeding, not the note editor.
 */
export { DesktopNoteSurface, type DesktopHostProps, type DesktopNotebookOperations } from './desktop-host'
export { CompactNoteChrome, type CompactChromeModel } from './compact-chrome'
export type { DesktopSlots } from './contract'
export {
  INITIAL_WINDOW_MODE_STATUS,
  NARROW_NOTE_HEIGHT,
  NARROW_NOTE_WIDTH,
  NOTE_MEDIUM_MIN_WIDTH,
  NOTE_WIDE_MIN_WIDTH,
  collapseToQuickNoteAction,
  compactChromeActions,
  expandWindowAction,
  findWindowModeBridge,
  resolveNoteLayout,
  shellLayout,
  windowModeStatusAfter,
  windowModeSupported,
  type CompactChromeActions,
  type NoteLayout,
  type NoteSurface,
  type NoteWindowMode,
  type NoteWindowModeResult,
  type WindowModeBridge,
  type WindowModeStatus
} from './capabilities'
export {
  cloudActionHandler,
  cloudActivity,
  cloudCapabilities,
  compactCloudInput,
  localSaveStatus,
  notebookStatusLabels,
  organizationScope,
  refreshCloudStatus,
  type CloudBridgeLike,
  type CloudStatusLike
} from './cloud-input'
export {
  EMPTY_ORGANIZATION,
  createOrganizationController,
  findOrganizationBridge,
  organizationMutations,
  readMutationOutcome,
  readSnapshotResult,
  type OrganizationBridge,
  type OrganizationController,
  type OrganizationDocument,
  type OrganizationNotice
} from './organization-bridge'
export {
  NOTE_WEEK_HORIZON_DAYS,
  addDays,
  batchDays,
  collectTaskBatch,
  legacyTaskId,
  toBatchTask,
  type NoteBatchTask,
  type ParsedNoteTaskLike,
  type TaskBatchResult
} from './task-batch'
export { dayWriteGuard, writeNoteDayChange, type DayWriteGuard, type DayWriteResult } from './day-write'
export { hostCopy, organizationNoticeText, type HostCopy } from './copy'
