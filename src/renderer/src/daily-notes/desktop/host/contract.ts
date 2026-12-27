import type { ReactNode } from 'react'
import type { DailyNotesDesktopProps } from '../contract'
import type { DesktopTaskBatchState } from './use-task-batch'
import type { NoteBatchTask } from './task-batch'

/**
 * Slots the notebook view fills with the components it already renders: the
 * calendar, the focus/detail view, the quadrant view and the existing narrow
 * body. The host never re-implements them.
 */
export type DesktopSlots = {
  renderCalendar: DailyNotesDesktopProps<NoteBatchTask>['renderCalendar']
  renderTaskDetail: (task: NoteBatchTask, close: () => void) => ReactNode
  renderQuadrants?: DailyNotesDesktopProps<NoteBatchTask>['renderQuadrants']
  /** Receives the real compact toolbar so the narrow body keeps one chrome. */
  renderCompact: (chrome: ReactNode, batch: DesktopTaskBatchState) => ReactNode
  nativeWindowControls?: ReactNode
  syncControl?: ReactNode
}
