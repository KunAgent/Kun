import { useMemo, useState, type ReactNode } from 'react'
import { ListChecks, RefreshCw } from 'lucide-react'
import type { DailyNoteSnapshot } from '@shared/daily-notes'
import type { DailyNotesDidaSyncBridge } from '@shared/daily-notes-dida365'
import { DidaSyncDialog } from '../../dida-sync/dida-sync-dialog'
import { useDidaSync } from '../../dida-sync/use-dida-sync'
import type { NoteTask, Quadrant } from '../../tasks'
import { DailyNotesDesktop, type DailyNotesDesktopProps } from '../index'
import { desktopCopy } from '../copy'
import { localSaveLabel, type CloudAction, type CloudCapabilities, type CompactToolbarViewMode } from '../../compact-toolbar'
import { SyncStatusMenu } from '../../compact-toolbar/compact-toolbar'
import { CompactNoteChrome } from './compact-chrome'
import {
  INITIAL_WINDOW_MODE_STATUS,
  collapseToQuickNoteAction,
  expandWindowAction,
  shellLayout,
  type NoteSurface,
  type WindowModeBridge
} from './capabilities'
import { compactCloudInput, localSaveStatus, type CloudStatusLike } from './cloud-input'
import type { DesktopSlots } from './contract'
import { hostCopy } from './copy'
import type { OrganizationBridge } from './organization-bridge'
import type { NoteBatchTask } from './task-batch'
import { useDesktopOrganization } from './use-organization'
import { useDesktopTaskBatch } from './use-task-batch'

export type DesktopNotebookOperations = {
  /** Applies a real note change for that task's day; false when it did not save. */
  toggleTask: (task: NoteBatchTask, done: boolean) => Promise<boolean>
  changeQuadrant: (task: NoteBatchTask, quadrant: Quadrant | null) => Promise<boolean>
  /** Appends to that day's note and returns the task that really landed. */
  addTask: (input: { title: string; day: string; listId: string | null }) => Promise<NoteBatchTask | null>
  changeView: (mode: 'list' | 'quadrants' | 'calendar') => Promise<boolean>
  /** Re-reads that day so the saved text and a new task id become real. */
  reloadDay?: (day: string) => void | Promise<void>
  dockToWorkbench?: () => Promise<boolean>
  togglePin?: () => Promise<boolean>
  beforeResize: () => Promise<boolean>
  onSelectTask?: DailyNotesDesktopProps<NoteBatchTask>['onSelectTask']
  pinned: boolean
  canPin: boolean
  canDock: boolean
}

export type DesktopHostProps = {
  locale: string
  today: string
  selected: string
  focusedTask?: NoteBatchTask
  surface: NoteSurface
  /** Notebook identity from `cloud.status.identity`; null when unknown. */
  identity: string | null
  organizationBridge?: OrganizationBridge | null
  didaSyncBridge?: DailyNotesDidaSyncBridge
  windowModeBridge?: WindowModeBridge
  cloud: { status: CloudStatusLike | null; error?: unknown; capabilities: CloudCapabilities }
  page?: { day: string; markdown: string; status: string } | null
  draftPending?: boolean
  identityMismatch?: boolean
  /** Bumped whenever an external note change must invalidate the read cache. */
  notebookRevision?: number
  days: readonly string[]
  readNote: (day: string) => Promise<DailyNoteSnapshot>
  canWriteDay: (day: string) => boolean
  forceCompact?: boolean
  parseTasks: (markdown: string) => readonly NoteTask[]
  loading: boolean
  viewMode: CompactToolbarViewMode
  dateLabel: string
  datePicker?: ReactNode
  chrome: {
    listLayout?: boolean
    originalOpen?: boolean
    detailOpen?: boolean
    onPreviousDay?: () => void
    onNextDay?: () => void
    onToday?: () => void
    onSelectView?: (mode: CompactToolbarViewMode) => void
    onOpenOriginalNote?: () => void
    onCloudAction?: (action: CloudAction) => void
    dockedControls?: ReactNode
  }
  slots: DesktopSlots
  operations: DesktopNotebookOperations
}

/**
 * Mounts the approved desktop shell and the approved compact toolbar on the
 * real notebook state.
 *
 * The shell owns the wide/medium layout; the docked column and every compact
 * width get the existing narrow body with the real toolbar above it. All
 * organization writes go through the identity-scoped controller, so a result
 * from a previous notebook is dropped instead of landing in the new one.
 */
export function DesktopNoteSurface(props: DesktopHostProps) {
  const copy = hostCopy(props.locale)
  const uiCopy = desktopCopy(props.locale)
  const [windowMode, setWindowMode] = useState(INITIAL_WINDOW_MODE_STATUS)
  const [writeToken, setWriteToken] = useState(0)
  const [didaDialogOpen, setDidaDialogOpen] = useState(false)
  const didaSync = useDidaSync(props.didaSyncBridge, props.identity)
  const didaSyncAction = didaSync.available
    ? {
        label:
          didaSync.status?.phase === 'syncing'
            ? uiCopy.didaSyncSyncing
            : didaSync.status?.phase === 'error' || didaSync.status?.phase === 'reauth_required'
              ? uiCopy.didaSyncError
              : didaSync.status?.connected
                ? uiCopy.didaSyncConnected
                : uiCopy.didaSyncTitle,
        phase: didaSync.status?.phase ?? 'disconnected',
        conflicts: didaSync.status?.conflicts.length ?? 0,
        onOpen: () => setDidaDialogOpen(true)
      }
    : undefined
  const organization = useDesktopOrganization({
    bridge: props.organizationBridge,
    identity: props.identity,
    locale: props.locale,
    pageStatus: props.page?.status,
    pending: Boolean(props.draftPending),
    identityMismatch: props.identityMismatch
  })
  const batch = useDesktopTaskBatch({
    today: props.today,
    days: props.days,
    draftDay: props.page?.day ?? props.selected,
    draftMarkdown: props.page?.markdown ?? '',
    readDay: async day => (await props.readNote(day)).markdown,
    parseTasks: props.parseTasks,
    notebookRevision: props.notebookRevision,
    reloadToken: writeToken
  })
  const expand = useMemo(
    () => expandWindowAction(props.windowModeBridge, windowMode, setWindowMode),
    [props.windowModeBridge, windowMode]
  )
  const collapse = useMemo(
    () => collapseToQuickNoteAction(props.windowModeBridge, windowMode, setWindowMode),
    [props.windowModeBridge, windowMode]
  )
  const windowFailure = windowMode.failure
    ? windowMode.failure === 'unsupported'
      ? copy.windowUnsupported
      : copy.windowUnavailable
    : null
  const notice = organization.noticeText ?? windowFailure
  const writesBlocked = organization.guard !== 'ok'

  async function adoptTask(task: NoteBatchTask): Promise<string | null> {
    if (!props.canWriteDay(task.day)) return null
    if (task.taskId) return task.taskId
    const note = await props.readNote(task.day)
    if (!props.canWriteDay(task.day)) return null
    const adopted = await organization.adopt({ day: task.day, line: task.line, text: task.text, revision: note.revision })
    if (!adopted.ok || !adopted.taskId) return null
    await props.operations.reloadDay?.(task.day)
    setWriteToken(token => token + 1)
    return adopted.taskId
  }

  async function resize(change: () => Promise<boolean>) {
    return await props.operations.beforeResize() && await change()
  }

  const chrome = (
    <CompactNoteChrome
      locale={props.locale}
      surface={props.surface}
      dateLabel={props.dateLabel}
      selectedDay={props.selected}
      today={props.today}
      viewMode={props.viewMode}
      busy={props.loading || Boolean(props.draftPending)}
      page={props.page}
      cloud={props.cloud.status}
      cloudError={props.cloud.error}
      capabilities={props.cloud.capabilities}
      pinned={props.operations.pinned}
      canPin={props.operations.canPin}
      canDock={props.operations.canDock}
      datePicker={props.datePicker}
      notice={notice}
      operations={{
        onDockToWorkbench: props.operations.dockToWorkbench
          ? () => void props.operations.dockToWorkbench!()
          : undefined,
        onOpenDesktop: expand && (!props.forceCompact || (props.chrome.originalOpen && props.chrome.onSelectView))
          ? () => void resize(expand).then(ok => { if (ok && props.chrome.originalOpen) props.chrome.onSelectView?.('page') })
          : undefined,
        onTogglePin: props.operations.togglePin ? () => void props.operations.togglePin!() : undefined
      }}
      {...props.chrome}
      onOpenDidaSync={didaSync.available ? () => setDidaDialogOpen(true) : undefined}
      didaSyncIndicator={didaSyncAction ? {
        phase: didaSyncAction.phase,
        conflicts: didaSyncAction.conflicts,
        label: didaSyncAction.label
      } : undefined}
    />
  )

  return (
    <>
      {notice ? (
        <p className="note-alert" role="alert" data-note-host-notice="true">
          {notice}
        </p>
      ) : null}
      <DailyNotesDesktop<NoteBatchTask>
        locale={props.locale}
        today={props.today}
        tasks={batch.tasks}
        organization={organization.document}
        notebookScopeKey={props.identity ?? 'local'}
        onOrganizationChange={organization.apply}
        onCreateAndSelectTaskTag={organization.createAndSelectTaskTag}
        onAddTask={async input => {
          const created = await props.operations.addTask(input)
          if (!created) return false
          setWriteToken(token => token + 1)
          if (!input.listId) return true
          // Filing is a separate write. A failed filing must not retry the note append.
          try {
            const taskId = await adoptTask(created)
            if (taskId && await organization.apply({ type: 'move-task', taskId, listId: input.listId, expectedListId: null })) return true
          } catch {
            // Resolving a legacy task's ID can fail after the note already saved.
          }
          return 'saved-to-inbox'
        }}
        onToggleTask={async (task, done) => {
          const ok = await props.operations.toggleTask(task, done)
          if (ok) setWriteToken(token => token + 1)
          return ok
        }}
        onChangeQuadrant={async (task, quadrant) => {
          const ok = await props.operations.changeQuadrant(task, quadrant)
          if (ok) setWriteToken(token => token + 1)
          return ok
        }}
        renderCalendar={props.slots.renderCalendar}
        renderTaskDetail={(task, close) => props.slots.renderTaskDetail(task, close)}
        focusedTask={props.focusedTask}
        renderQuadrants={props.slots.renderQuadrants}
        renderCompact={() => props.slots.renderCompact(chrome, batch)}
        layout={props.forceCompact ? 'compact' : shellLayout(props.surface)}
        mode={props.viewMode === 'page' ? 'list' : props.viewMode}
        onSelectTask={props.operations.onSelectTask}
        onAdoptTask={adoptTask}
        onViewModeChange={mode => props.operations.changeView(mode)}
        nativeWindowControls={props.slots.nativeWindowControls}
        reserveNativeWindowControls={props.surface === 'window'}
        onCollapseToQuickNote={collapse ? () => resize(collapse) : undefined}
        syncControl={<>
          {props.chrome.onOpenOriginalNote && <button type="button" className="dnt-button" data-note-original
            disabled={props.loading} onClick={props.chrome.onOpenOriginalNote}>{copy.original}</button>}
          {didaSyncAction && (
            <button
              type="button"
              className="dnt-icon dida-toolbar-btn"
              aria-haspopup="dialog"
              aria-label={didaSyncAction.label}
              title={didaSyncAction.label}
              onClick={didaSyncAction.onOpen}
            >
              {didaSyncAction.phase === 'syncing'
                ? <RefreshCw size={15} className="ct-spin" aria-hidden="true" />
                : <ListChecks size={15} aria-hidden="true" />}
              {didaSyncAction.phase !== 'disconnected' && (
                <span
                  className="dnt-side-dida-dot"
                  data-phase={didaSyncAction.conflicts > 0 ? 'error' : didaSyncAction.phase}
                  aria-hidden="true"
                />
              )}
            </button>
          )}
          <div className="compact-notes-toolbar dnt-sync">
            <span className="ct-local" aria-live="polite">{localSaveLabel(localSaveStatus(props.page), props.locale)}</span>
            <SyncStatusMenu locale={props.locale} cloud={compactCloudInput({ status: props.cloud.status, error: props.cloud.error })}
              cloudCapabilities={props.cloud.capabilities} onAction={props.chrome.onCloudAction} />
          </div>
        </>}
        pin={
          props.operations.canPin && props.operations.togglePin
            ? { pinned: props.operations.pinned, onChange: props.operations.togglePin }
            : undefined
        }
        didaSyncAction={didaSyncAction}
        organizationDisabled={!organization.available || writesBlocked}
        taskActionsDisabled={writesBlocked}
        loading={props.loading}
      />
      {batch.failedDays.length > 0 ? (
        <p className="note-alert" role="alert" data-note-host-notice="batch">
          {copy.batchFailed(batch.failedDays.length)} <button type="button" onClick={batch.retry}>{props.locale.startsWith('zh') ? '重试' : 'Retry'}</button>
        </p>
      ) : null}
      {didaDialogOpen && didaSync.available ? (
        <DidaSyncDialog
          locale={props.locale}
          controller={didaSync}
          onClose={() => setDidaDialogOpen(false)}
        />
      ) : null}
    </>
  )
}
