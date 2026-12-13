// Workbench-preload copy of Daily Notes IPC channel names. Sandboxed preloads
// cannot require shared Rollup chunks, so index.ts must not share a runtime
// import of src/shared/daily-notes.ts with src/preload/daily-notes.ts.
export const DAILY_NOTES_WORKBENCH_IPC = {
  attachmentAdd: 'daily-notes:attachment-add',
  attachmentRead: 'daily-notes:attachment-read',
  attachmentReadFull: 'daily-notes:attachment-read-full',
  attachmentSaveAs: 'daily-notes:attachment-save-as',
  organizationRead: 'daily-notes:org-read',
  organizationMutate: 'daily-notes:org-mutate',
  organizationAdoptTask: 'daily-notes:org-adopt-task',
  organizationChanged: 'daily-notes:org-changed',
  cloudStatus: 'daily-notes:cloud-status',
  configureCloud: 'daily-notes:cloud-configure',
  cloudScope: 'daily-notes:cloud-scope',
  workbenchDirectory: 'daily-notes:wb-directory',
  workbenchToggleWindow: 'daily-notes:wb-toggle-window',
  workbenchCloseWindow: 'daily-notes:wb-close-window',
  workbenchListDays: 'daily-notes:wb-list-days',
  workbenchRead: 'daily-notes:wb-read',
  workbenchSave: 'daily-notes:wb-save',
  workbenchRollover: 'daily-notes:wb-rollover',
  workbenchMoveTask: 'daily-notes:wb-move-task',
  workbenchAppendTask: 'daily-notes:wb-append-task',
  workbenchSetDone: 'daily-notes:wb-set-done',
  workbenchGetTaskStatus: 'daily-notes:wb-task-status',
  workbenchBindDispatch: 'daily-notes:wb-bind-dispatch',
  workbenchPublishSummaries: 'daily-notes:wb-publish-summaries',
  workbenchExternalChange: 'daily-notes:wb-external-change',
  workbenchCommand: 'daily-notes:wb-command',
  workbenchReply: 'daily-notes:wb-reply'
} as const
