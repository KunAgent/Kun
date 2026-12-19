import type { ReactNode } from 'react'
import type { Quadrant } from '../tasks'
import type { DesktopOrganizationChange, DesktopOrganizationSnapshot, DesktopScope, DesktopTask } from './model'
import type { DesktopDidaSyncAction } from './navigation'

export type DesktopViewMode = 'list' | 'quadrants' | 'calendar'
export type DesktopLayout = 'wide' | 'medium' | 'compact'
export type DesktopOperationResult = void | boolean | Promise<void | boolean>

export type DesktopQuadrantsContext<T extends DesktopTask> = {
  tasks: readonly T[]
  selectedTaskId: string | null
  onSelectTask: (taskId: string) => void
  onToggleTask: (task: T, done: boolean) => Promise<boolean>
  onChangeQuadrant: (task: T, quadrant: Quadrant | null) => Promise<boolean>
}

export type DailyNotesDesktopProps<T extends DesktopTask = DesktopTask> = {
  locale: string
  today: string
  tasks: readonly T[]
  organization: DesktopOrganizationSnapshot
  /** Change with the account or notebook, before publishing that scope's data/callbacks. Resets all desktop UI state. */
  notebookScopeKey?: string
  /** Publish the committed local snapshot on success; reject or return false on failure.
   * delete-group detaches lists, delete-list sends tasks to Inbox, and delete-tag detaches the tag.
   * move-task should compare expectedListId against the current list before committing, including on Undo.
   * Bind writes to their originating notebook, including writes already in flight during a scope switch.
   */
  onOrganizationChange: (change: DesktopOrganizationChange) => DesktopOperationResult
  /** Create the tag and append it to the task's existing tags in one commit, in the originating notebook.
   * Reject or return false on failure; publish the committed snapshot on success.
   */
  onCreateAndSelectTaskTag?: (input: { taskId: string; name: string }) => DesktopOperationResult
  /** Return 'saved-to-inbox' if the note write succeeded but filing into the requested list did not. */
  onAddTask: (input: { title: string; day: string; listId: string | null }) =>
    void | boolean | 'saved-to-inbox' | Promise<void | boolean | 'saved-to-inbox'>
  onToggleTask: (task: T, done: boolean) => DesktopOperationResult
  /** Only change existing Markdown quadrant metadata; do not move the task/day. */
  onChangeQuadrant: (task: T, quadrant: Quadrant | null) => DesktopOperationResult
  /** Render the existing CalendarView. Selection opens the same desktop inspector. */
  renderCalendar: (onSelectTask: (taskId: string) => void) => ReactNode
  /** Mount FocusTaskView for this task's day/line. Use close to leave detail. */
  renderTaskDetail: (task: T, close: () => void) => ReactNode
  /** The task currently in focus after navigating within the open detail view. */
  focusedTask?: T
  /** Optionally adapt the existing quadrant view to the exact filtered task batch. */
  renderQuadrants?: (context: DesktopQuadrantsContext<T>) => ReactNode
  /** Overrides the standalone desktop shell at compact width, e.g. existing Daily Notes. */
  renderCompact?: () => ReactNode
  layout?: DesktopLayout | 'auto'
  initialScope?: DesktopScope
  initialMode?: DesktopViewMode
  mode?: DesktopViewMode
  /** Prepare the detail, including its day. Stop applying results once the selection is aborted. */
  onSelectTask?: (task: T, signal: AbortSignal) => DesktopOperationResult
  /** Give legacy tasks a durable identity only when the user classifies one. */
  onAdoptTask?: (task: T) => Promise<string | null>
  /** Lets the host flush its active draft and update existing calendar/view state. */
  onViewModeChange?: (mode: DesktopViewMode) => DesktopOperationResult
  /** Space for actual system controls; the desktop shell never draws fake ones. */
  nativeWindowControls?: ReactNode
  reserveNativeWindowControls?: boolean
  /** Changes only the host's window presentation; omitted when the host cannot switch. */
  onCollapseToQuickNote?: () => DesktopOperationResult
  /** Host's real local/cloud status or sync affordance. Does not store classification. */
  syncControl?: ReactNode
  /** Optional third-party Dida365 / TickTick sync entry rendered in the desktop sidebar. */
  didaSyncAction?: DesktopDidaSyncAction
  /** Return whether the operation succeeded, not the resulting pinned value. */
  pin?: { pinned: boolean; onChange: (next: boolean) => DesktopOperationResult }
  /** Organization snapshot hydration/error and read-only periods can disable writes. */
  organizationDisabled?: boolean
  taskActionsDisabled?: boolean
  /** Show loading instead of an empty collection until the real task batch is ready. */
  loading?: boolean
}
